/**
 * 邮件连接器贡献的两个动作节点。
 *
 * 重点验两件在旧代码里没有的事：**正文不进持久层**、**分类失败不炸**。
 *
 * @module @free-lzj/dsh-mail/tests/nodes
 */

import { describe, expect, it } from 'vitest'
import { executeFlow, FlowNodeRegistry, createControlNodes } from '@free-lzj/dsh-decision'
import type { Flow, FlowContext } from '@free-lzj/dsh-decision'
import { createMailFlowNodes, pickLabel } from '../src/nodes.ts'
import type { LlmLike, MailConnectorDeps, MailEventPayload, MailOpsLike } from '../src/connector.ts'

/** 测试里那封信：身份与座位写死，好比对。 */
const IDENTITY = { accountId: 'acc', kind: 'message-id', value: 'm7' + String.fromCharCode(64) + 'example.test' } as const
const ORIGIN = { folder: 'INBOX', uid: 7, uidValidity: 1 } as const

/** 一份按真实形状写的详情；正文由调用方给。 */
function detailOf(text: string) {
  return {
    ...ORIGIN,
    accountId: 'acc',
    subject: 'Hi',
    from: { address: 'someone' + String.fromCharCode(64) + 'example.org' },
    date: '2026-11-15T00:00:00.000Z',
    seen: false,
    flagged: false,
    hasAttachments: false,
    snippet: '',
    headers: {},
    to: [],
    cc: [],
    text,
    attachments: [],
    truncated: false,
  }
}

/** 一封读得到的邮件。 */
function mailOps(text = '这是一封邮件的正文'): MailOpsLike {
  return {
    readMail: async () => ({ state: 'found', via: 'scan', locator: ORIGIN, detail: detailOf(text) }),
    listMailboxes: async () => [],
    ensureFolder: async (_accountId, path) => ({ ok: true, path }),
    applyAction: async () => ({ ok: true }),
  }
}

/** 一个只说一句话的模型。 */
function llmOf(answer: string): LlmLike {
  return {
    async prepareCall() {
      return {
        config: {},
        async *stream() {
          yield { type: 'text-delta', text: answer }
        },
      }
    },
  }
}

/** 组装依赖。 */
function deps(overrides: Partial<MailConnectorDeps> = {}): MailConnectorDeps {
  return {
    mail: mailOps(),
    config: () => ({ model: 'test/model' }) as never,
    log: () => {},
    warn: () => {},
    ...overrides,
  }
}

/** 事件投影。 */
const event = { accountId: 'acc', folder: 'INBOX', uid: '7', from: 'a@example.com', subject: 'Hi', snippet: '摘要' }


/** 事件载荷：节点读正文时只认它里面的身份。 */
const payload: MailEventPayload = {
  accountName: '工作邮箱',
  identity: { ...IDENTITY },
  origin: { ...ORIGIN },
  from: { address: 'someone' + String.fromCharCode(64) + 'example.org' },
  subject: 'Hi',
  date: '2026-11-15T00:00:00.000Z',
  headers: {},
  snippet: '摘要',
  seen: false,
  flagged: false,
  hasAttachments: false,
}

/** 一个带着这封邮件全量视图的流程上下文。 */
function taskOf(eventPayload: unknown): never {
  // 节点只读 `task.event.payload`；完整的 Task 不是这里要证明的东西。
  return { event: { payload: eventPayload } } as never
}
describe('mail.fetch', () => {
  it('正文进 memory，不进 vars', async () => {
    const nodes = createMailFlowNodes(deps({ mail: mailOps('很长的正文') }))
    const fetchNode = nodes.find(node => node.type === 'mail.fetch')!
    const context = {
      event,
      vars: {},
      memory: {},
      facts: {},
      taskId: 't',
      flowId: 'f',
      runId: 'r',
      task: taskOf(payload),
      record: () => {},
      log: () => {},
    } as FlowContext
    const result = await fetchNode.run({ id: 'n', type: 'mail.fetch' }, context)
    expect(result.ok).toBe(true)
    // 节点只回产出，写进哪一层由执行器按 outputs 声明决定（见 executeFlow）。
    expect('output' in result && result.output?.['body']).toBe('很长的正文')
  })

  it('事件里没有身份时记 config 失败，不去读邮箱', async () => {
    let called = false
    const nodes = createMailFlowNodes(deps({
      mail: { ...mailOps(), readMail: async () => { called = true; return { state: 'gone', reason: 'deleted' } } },
    }))
    const fetchNode = nodes.find(node => node.type === 'mail.fetch')!
    const result = await fetchNode.run({ id: 'n', type: 'mail.fetch' }, {
      event: { accountId: 'acc', folder: 'INBOX' },
      vars: {}, memory: {}, facts: {}, taskId: 't', flowId: 'f', runId: 'r',
      task: taskOf({ subject: 'Hi' }),
      record: () => {}, log: () => {},
    } as FlowContext)
    expect(result.ok).toBe(false)
    expect(called).toBe(false)
    expect('failure' in result && result.failure).toBe('config')
  })

  it('邮件已经不在了记 transient', async () => {
    const nodes = createMailFlowNodes(deps({ mail: { ...mailOps(), readMail: async () => ({ state: 'gone', reason: 'deleted' }) } }))
    const fetchNode = nodes.find(node => node.type === 'mail.fetch')!
    const result = await fetchNode.run({ id: 'n', type: 'mail.fetch' }, {
      event, vars: {}, memory: {}, facts: {}, taskId: 't', flowId: 'f', runId: 'r',
      task: taskOf(payload),
      record: () => {}, log: () => {},
    } as FlowContext)
    expect('failure' in result && result.failure).toBe('transient')
  })
})

describe('mail.extract', () => {
  /** 一条 Jira 通知的真实主题：工单号在括号里。 */
  const JIRA_SUBJECT = 'Jira-System (PROJ-229782) dev，钉钉内嵌，AI说话没声音'
  const ISSUE_PATTERN = '\\((?<issueKey>[A-Z][A-Z0-9]{1,9}-\\d{1,7})\\)'

  /** 抽一次；配置由调用方给。 */
  async function extract(config: Record<string, unknown>, body = ''): Promise<{ ok: boolean; output?: Record<string, unknown>; detail: string; failure?: string }> {
    const nodes = createMailFlowNodes(deps())
    const node = nodes.find(n => n.type === 'mail.extract')!
    const result = await node.run({ id: 'x', type: 'mail.extract', config }, {
      event: { ...event, subject: JIRA_SUBJECT },
      vars: {}, memory: body === '' ? {} : { body }, facts: {}, taskId: 't', flowId: 'f', runId: 'r',
      record: () => {}, log: () => {},
    } as FlowContext)
    return result as never
  }

  it('主题里的工单号与正文里的退回次数各抽一个，组名就是变量名', async () => {
    // 「退回次数:」后面换行再接「4 5」——5 才是新的那一轮。
    const result = await extract({
      fields: { subject: ISSUE_PATTERN, body: '退回次数:\\s*\\d+\\s+(?<round>\\d+)' },
    }, '状态\n已解决,待测 In progress\n退回次数:\n4 5\n解决结果\n完成')
    expect(result.ok).toBe(true)
    expect(result.output).toMatchObject({ issueKey: 'PROJ-229782', round: '5' })
  })

  it('抽不到不是失败：改经办人那封本来就没有退回次数', async () => {
    const result = await extract({
      fields: { subject: ISSUE_PATTERN, body: '退回次数:\\s*\\d+\\s+(?<round>\\d+)' },
    }, '更改者: 姚丽萍\n经办人: 李泽健 张宝根')
    expect(result.ok).toBe(true)
    expect(result.output).toEqual({ issueKey: 'PROJ-229782' })
  })

  it('主题里根本没有工单号时，required 让它失败而不是派个空单', async () => {
    const nodes = createMailFlowNodes(deps())
    const node = nodes.find(n => n.type === 'mail.extract')!
    const result = await node.run(
      { id: 'x', type: 'mail.extract', config: { fields: { subject: ISSUE_PATTERN }, required: ['issueKey'] } },
      {
        event: { ...event, subject: '周报：本周进展' },
        vars: {}, memory: {}, facts: {}, taskId: 't', flowId: 'f', runId: 'r',
        record: () => {}, log: () => {},
      } as FlowContext,
    )
    expect(result.ok).toBe(false)
    expect('failure' in result && result.failure).toBe('input')
  })

  it('正则编译不过记 config 失败', async () => {
    const result = await extract({ fields: { subject: '(?<issueKey>[' } })
    expect(result.ok).toBe(false)
    expect(result.failure).toBe('config')
  })

  it('抽取规则不是对象时记 config 失败', async () => {
    const result = await extract({ fields: 'PROJ-\\d+' })
    expect(result.ok).toBe(false)
    expect(result.failure).toBe('config')
  })

  it('一个来源给一串正则：都试一遍，抽到的合并成同一份产出', async () => {
    // 产线配置就是这个形状：正文里单号与退回次数各在一条正则里。
    const result = await extract(
      {
        fields: {
          subject: ISSUE_PATTERN,
          body: ['(?<issueKey>[A-Z][A-Z0-9]{1,9}-\\d{1,7})', '退回次数:\\s*\\d+\\s+(?<round>\\d+)'],
        },
      },
      'PROJ-229782 登录失败\n状态\n已解决,待测 In progress\n退回次数:\n4 5\n解决结果\n完成',
    )
    expect(result.ok).toBe(true)
    expect(result.output).toMatchObject({ issueKey: 'PROJ-229782', round: '5' })
  })

  it('一串正则里只有一条命中，也照常成功', async () => {
    const result = await extract(
      { fields: { body: ['(?<issueKey>[A-Z][A-Z0-9]{1,9}-\\d{1,7})', '退回次数:\\s*\\d+\\s+(?<round>\\d+)'] } },
      'PROJ-229782 登录失败',
    )
    expect(result.ok).toBe(true)
    expect(result.output).toEqual({ issueKey: 'PROJ-229782' })
  })

  it('同一来源里后抽到的组值覆盖先抽到的：顺序是可依赖的语义', async () => {
    // 产线靠这条让正文里的单号压过主题里的：主题写挂了、正文才是这封信在说的事。
    const result = await extract(
      { fields: { subject: [ISSUE_PATTERN, '(?<issueKey>Jira-System)'] } },
    )
    expect(result.ok).toBe(true)
    expect(result.output).toEqual({ issueKey: 'Jira-System' })
  })

  it('一串正则里混了非字符串，记 config 失败而不是悄悄跳过', async () => {
    const result = await extract({ fields: { subject: [ISSUE_PATTERN, 42] } })
    expect(result.ok).toBe(false)
    expect(result.failure).toBe('config')
  })

  it('给空数组等于这条来源没写规则，记 config 失败', async () => {
    const result = await extract({ fields: { subject: [] } })
    expect(result.ok).toBe(false)
    expect(result.failure).toBe('config')
    expect(result.detail).toContain('subject')
  })
})

describe('classify', () => {
  it('把标签与置信度写进产出', async () => {
    const nodes = createMailFlowNodes(deps({ llm: () => llmOf('dev') }))
    const node = nodes.find(n => n.type === 'classify')!
    const result = await node.run(
      { id: 'c', type: 'classify', config: { labels: ['dev', 'todo'], model: 'test/m' } },
      { event, vars: {}, memory: { body: '正文' }, facts: {}, taskId: 't', flowId: 'f', runId: 'r', record: () => {}, log: () => {} } as FlowContext,
    )
    expect(result.ok).toBe(true)
    expect('output' in result && result.output?.['label']).toBe('dev')
  })

  it('模型答了集合外的词时给出 uncertain，而不是失败', async () => {
    const nodes = createMailFlowNodes(deps({ llm: () => llmOf('我也不知道') }))
    const node = nodes.find(n => n.type === 'classify')!
    const result = await node.run(
      { id: 'c', type: 'classify', config: { labels: ['dev', 'todo'], model: 'test/m' } },
      { event, vars: {}, memory: {}, facts: {}, taskId: 't', flowId: 'f', runId: 'r', record: () => {}, log: () => {} } as FlowContext,
    )
    expect(result.ok).toBe(true)
    expect('output' in result && result.output?.['label']).toBe('uncertain')
    expect('output' in result && result.output?.['confidence']).toBe(0)
  })

  it('没挂模型时记 config 失败', async () => {
    const nodes = createMailFlowNodes(deps())
    const node = nodes.find(n => n.type === 'classify')!
    const result = await node.run(
      { id: 'c', type: 'classify', config: { labels: ['dev'], model: 'test/m' } },
      { event, vars: {}, memory: {}, facts: {}, taskId: 't', flowId: 'f', runId: 'r', record: () => {}, log: () => {} } as FlowContext,
    )
    expect('failure' in result && result.failure).toBe('config')
  })

  it('没配 labels 时记 config 失败', async () => {
    const nodes = createMailFlowNodes(deps({ llm: () => llmOf('dev') }))
    const node = nodes.find(n => n.type === 'classify')!
    const result = await node.run(
      { id: 'c', type: 'classify', config: { model: 'test/m' } },
      { event, vars: {}, memory: {}, facts: {}, taskId: 't', flowId: 'f', runId: 'r', record: () => {}, log: () => {} } as FlowContext,
    )
    expect('failure' in result && result.failure).toBe('config')
  })
  it('把 provider/model 拆开交给宿主，而不是整串塞进 model', async () => {
    const routes: unknown[] = []
    const metas: unknown[] = []
    const llm: LlmLike = {
      async prepareCall(route: unknown, _signal: AbortSignal, _controls: unknown, meta?: unknown) {
        routes.push(route)
        metas.push(meta)
        return {
          config: {},
          async *stream() {
            yield { type: 'text-delta', text: 'dev' }
          },
        }
      },
    }
    const nodes = createMailFlowNodes(deps({ llm: () => llm }))
    const node = nodes.find(n => n.type === 'classify')!
    await node.run(
      { id: 'c', type: 'classify', config: { labels: ['dev'], model: 'exe/deepseek-v4.1-flash-1017' } },
      { event, vars: {}, memory: {}, facts: {}, taskId: 't', flowId: 'f', runId: 'r', record: () => {}, log: () => {} } as FlowContext,
    )
    // 宿主要的是 { provider, model }：整串过去会被解析成 provider: undefined。
    expect(routes[0]).toMatchObject({ provider: 'exe', model: 'deepseek-v4.1-flash-1017' })
    expect((routes[0] as Record<string, unknown>)['model']).not.toContain('/')
    // 归属随调用一起给：工作台的模型端口靠它记「哪张图的哪个方块」。
    expect(metas[0]).toMatchObject({ source: 'connector', purpose: 'mail-classify', taskId: 't', flowId: 'f', nodeId: 'c' })
  })

  it('模型名没写 provider 时记 config 失败，不把 undefined 交给宿主', async () => {
    const nodes = createMailFlowNodes(deps({ llm: () => llmOf('dev') }))
    const node = nodes.find(n => n.type === 'classify')!
    const result = await node.run(
      { id: 'c', type: 'classify', config: { labels: ['dev'], model: 'deepseek-v4.1-flash-1017' } },
      { event, vars: {}, memory: {}, facts: {}, taskId: 't', flowId: 'f', runId: 'r', record: () => {}, log: () => {} } as FlowContext,
    )
    expect('failure' in result && result.failure).toBe('config')
    expect('detail' in result && String(result.detail)).toContain('provider/model')
  })
})

describe('pickLabel', () => {
  it('整段就是标签时最可信', () => {
    expect(pickLabel('dev', ['dev', 'todo'])).toEqual({ label: 'dev', confidence: 0.9 })
  })

  it('取最后一行，避免被前面的工具痕迹带偏', () => {
    expect(pickLabel('> OpenViking read: done\n\ndev', ['dev', 'todo']).label).toBe('dev')
  })

  it('只有包含关系时给较低置信度', () => {
    expect(pickLabel('我猜这属于 todo 类', ['dev', 'todo'])).toEqual({ label: 'todo', confidence: 0.8 })
  })
})

describe('两个节点接进图里', () => {
  it('fetch → classify → switch 能跑通，正文只落在 memory', async () => {
    const registry = new FlowNodeRegistry()
    registry.registerAll('core', createControlNodes())
    registry.registerAll('mail', createMailFlowNodes(deps({ llm: () => llmOf('dev') })))

    const flow: Flow = {
      id: 'f',
      name: 'f',
      connector: 'mail',
      nodes: [
        { id: 'fetch', type: 'mail.fetch', out: [{ to: 'cls' }] },
        { id: 'cls', type: 'classify', config: { labels: ['dev'], model: 'test/m' }, out: [{ to: 'sw' }] },
        { id: 'sw', type: 'switch', out: [{ to: 'done' }] },
        { id: 'done', type: 'end' },
      ],
    }
    const records: string[] = []
    const result = await executeFlow(flow, { taskId: 't', runId: 'r', event, task: taskOf(payload), evaluate: async () => true }, {
      registry,
      record: entry => { records.push(`${entry.nodeId}:${entry.detail}`) },
      log: () => {},
    })
    expect(result.status).toBe('done')
    expect(records[0]).toContain('读到')
    expect(records[1]).toContain('判为 dev')
  })
})
