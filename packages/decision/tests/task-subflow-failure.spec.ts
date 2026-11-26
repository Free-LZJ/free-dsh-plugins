/**
 * 端到端：子工作流里失败，父图那一格要说清「为什么」。
 *
 * 真机复现过：子流程里的 `start` 缺入参，父图的 `workflow` 节点只记下
 * 「工作流 github：failed」；失败即停之后没有下一格了，查故障只能去翻子图。
 *
 * @module @free-lzj/dsh-decision/tests/task-subflow-failure
 */

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TaskEngine } from '../src/task/engine.ts'
import type { TaskConnector } from '../src/task/connector.ts'
import type { FlowNode } from '../src/flow/types.ts'
import { outcomeKind } from './support/phase.ts'

/** 一个必定失败的节点：原话就是「为什么」，父图必须把它带上来。 */
const boomNode: FlowNode = {
  type: 'boom',
  label: '炸',
  group: 'action',
  async run() {
    return { ok: false, detail: '炸了：脚本退出码 3', failure: 'transient' } as const
  },
}

function connector(): TaskConnector {
  return {
    id: 'fake',
    label: '假连接器',
    directions: ['in'],
    implemented: true,
    triggers: [{
      kind: 'trigger',
      id: 'fake:a',
      connector: 'fake',
      listensTo: ['fake.a'],
      async run() {
        return { status: 'continue', ok: true, detail: '收到', seed: { key: 'fake:a:one', title: '一件事' } }
      },
    }],
    actions: [],
    nodes: [boomNode],
    judge: {
      conditions: { get: () => undefined } as never,
      plan: () => ({ context: () => ({}), readBody: async () => '' }),
    } as never,
    vocabulary: {
      normalizeCondition: () => undefined,
      normalizeAction: () => undefined,
    } as never,
    defaultRules: '',
    decisionConfig: () => ({
      enabled: true,
      dryRun: false,
      undoWindowSeconds: 0,
      runHistoryLimit: 500,
      runRetentionDays: 30,
    }),
  }
}

/** 事件流调一张会失败的子工作流。 */
async function boot() {
  const home = mkdtempSync(join(tmpdir(), 'dsh-task-subflow-'))
  mkdirSync(join(home, 'events'), { recursive: true })
  mkdirSync(join(home, 'workflows'), { recursive: true })
  writeFileSync(join(home, 'events', 'a.yml'), [
    'id: a',
    'trigger: fake:a',
    'connector: fake',
    'nodes:',
    '  - id: call',
    '    type: workflow',
    '    config: { workflow: sub }',
    '    out: [{ to: end }]',
    '  - id: end',
    '    type: end',
    '',
  ].join('\n'), 'utf8')
  writeFileSync(join(home, 'workflows', 'sub.yml'), [
    'id: sub',
    'connector: fake',
    'nodes:',
    '  - id: sub-boom',
    '    type: boom',
    '',
  ].join('\n'), 'utf8')
  const engine = new TaskEngine({ home })
  engine.register(connector())
  await engine.start()
  return { engine }
}

describe('子工作流失败：父图要带上原话', () => {
  it('父图 workflow 那一格的 detail 不是干巴巴的 failed', async () => {
    const { engine } = await boot()
    await engine.emit({ type: 'fake.a', source: 'fake', payload: {} } as never)
    await engine.flush()
    const task = engine.view().tasks[0]
    expect(outcomeKind(task)).toBe('failed')
    const call = task?.nodes.find(node => node.nodeId === 'call')
    expect(call?.ok).toBe(false)
    // 子图里那一格的原话要顺着爬上来。
    expect(call?.detail).toContain('炸了：脚本退出码 3')
    // 失败即停：父图上 end 那一格不该被执行。
    expect(task?.nodes.some(node => node.nodeId === 'end')).toBe(false)
    engine.stop()
  })
})
