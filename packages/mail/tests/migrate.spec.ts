/**
 * Migration closure for the shipped v1 mail rules: rule list → flow → parse.
 *
 * The old list parser is not a runtime API anymore, so this test enters through the
 * one public migration function and verifies the result with the flow parser.
 *
 * @module @free-lzj/dsh-mail/tests/migrate
 */

import { describe, expect, it } from 'vitest'
import { FlowNodeRegistry, createControlNodes, migrateRulesFileToFlows, parseFlowFile } from '@free-lzj/dsh-decision'
import { builtinConditions } from '../src/triage/conditions.ts'
import { MAIL_VOCABULARY } from '../src/triage/config.ts'
import { createMailFlowNodes } from '../src/nodes.ts'
import type { MailConnectorDeps, MailOpsLike } from '../src/connector.ts'

/** DSH connector action names that share the legacy defaults file. */
const DSH_ACTIONS = new Set(['notify', 'session', 'followup', 'script', 'mcp', 'http'])

/** Combined vocabulary: mail first, then the DSH action names. */
const vocabulary = {
  normalizeCondition: MAIL_VOCABULARY.normalizeCondition,
  normalizeAction: (input: unknown) => MAIL_VOCABULARY.normalizeAction(input) ?? normalizeDsh(input),
  ...(MAIL_VOCABULARY.validate === undefined ? {} : { validate: MAIL_VOCABULARY.validate }),
}

/** Minimal narrowing for the DSH action names in the legacy defaults file. */
function normalizeDsh(input: unknown): { kind: string } | undefined {
  if (typeof input !== 'object' || input === null) return undefined
  const kind = (input as Record<string, unknown>)['kind']
  return typeof kind === 'string' && DSH_ACTIONS.has(kind) ? { kind } : undefined
}

/** A mail ops port that never touches a mailbox. */
const ops: MailOpsLike = {
  readMail: async () => ({ state: 'gone', reason: 'deleted' }),
  listMailboxes: async () => [],
  ensureFolder: async (_accountId, path) => ({ ok: true, path }),
  applyAction: async () => ({ ok: true }),
}

/** Enough dependencies to list the mail flow node types. */
const deps: MailConnectorDeps = {
  mail: ops,
  config: () => ({ model: '' }) as never,
  log: () => {},
  warn: () => {},
}

/** Registry used to verify that every emitted action type is known. */
function registry(): FlowNodeRegistry {
  const r = new FlowNodeRegistry()
  r.registerAll('core', createControlNodes())
  r.registerAll('mail', createMailFlowNodes(deps))
  for (const type of ['markRead', 'flag', 'move', 'archive', ...DSH_ACTIONS]) {
    r.register('mail', {
      type,
      label: type,
      group: 'action',
      sideEffect: true,
      async run() { return { ok: true, detail: type } },
    })
  }
  return r
}

/**
 * 一份最小的 v1 规则样本（虚构）。
 *
 * 它取代了以前随包发货的 `defaults/basic.yml`：那份是某个人的真实规则，不该进仓库
 * （见 rules/personal-data.md）。迁移器要面对的只是「旧列表结构」本身，三条规则就够：
 * 一条无条件、一条带 classifier 标签、一条带 header 条件。
 */
const source = [
  '- id: example-rule',
  '  name: 示例规则',
  '  priority: 10',
  '  when:',
  '    - kind: from',
  '      any:',
  '        - news.example',
  '  then:',
  '    - kind: markRead',
  '      delaySeconds: 0',
  '    - kind: move',
  '      folder: 归档/订阅',
  '- id: example-bulk',
  '  name: 群发示例',
  '  priority: 20',
  '  when:',
  '    - kind: header',
  '      name: list-unsubscribe',
  '  then:',
  '    - kind: markRead',
  '      delaySeconds: 0',
  '- id: example-classifier',
  '  name: 其余问模型',
  '  priority: 30',
  '  when:',
  '    - kind: classifier',
  '      labels:',
  '        - security',
  '        - todo',
  '        - dev',
  '        - newsletter',
  '  then:',
  '    - kind: notify',
  '      title: 通知：{subject}',
  '      tone: info',
  '',
].join('\n')
const migrated = migrateRulesFileToFlows(source, {
  vocabulary: vocabulary as never,
  flowId: 'mail-triage',
  flowName: '邮件分诊',
})
if (migrated.status !== 'migrated') throw new Error(`迁移默认规则失败：${migrated.status}`)

const parsed = parseFlowFile(migrated.text, registry(), vocabulary as never)
if (parsed.error !== undefined) throw new Error(`迁移结果读不回来：${parsed.error.message}`)
const flow = parsed.flows[0]
if (flow === undefined) throw new Error('迁移结果没有流程图')

describe('发货默认规则的迁移闭环', () => {
  it('迁移期没有丢弃规则，序列化后再解析也没有丢弃', () => {
    expect(migrated.dropped).toEqual([])
    expect(parsed.dropped).toEqual([])
    expect(parsed.flows).toHaveLength(1)
  })

  it('每个动作 kind 都能在注册表里找到', () => {
    const known = new Set(registry().list().map(node => node.type))
    const actionTypes = flow.nodes
      .map(node => node.type)
      .filter(type => type !== 'trigger' && type !== 'classify' && type !== 'switch' && type !== 'end')
    expect(actionTypes.filter(type => !known.has(type))).toEqual([])
  })

  it('classify 节点带上了全部标签的并集', () => {
    const classify = flow.nodes.find(node => node.type === 'classify')
    const labels = (classify?.config as { labels?: readonly string[] } | undefined)?.labels ?? []
    expect(labels).toEqual(['security', 'todo', 'dev', 'newsletter'])
  })

  it('邮件条件实现齐备（迁移不改条件语义）', () => {
    const kinds = builtinConditions().map(condition => condition.kind)
    for (const kind of ['from', 'to', 'subject', 'body', 'header', 'regex', 'attachment', 'classifier']) {
      expect(kinds).toContain(kind)
    }
  })
})
