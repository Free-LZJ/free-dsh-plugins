/**
 * The rule engine's HTTP surface, driven handler by handler.
 *
 * The guards are the workbench's own (`x-dsh-workbench: 1` plus a JSON content
 * type for a write, same-origin for everything), and the business side is a fake
 * engine: what these tests pin is that the page's eight verbs reach the engine
 * with the right arguments, that a refusal keeps its reason, and that nothing
 * here can be driven from another site.
 *
 * @module @free-dsh-plugins/dsh-workbench/tests/rules
 */

import { Readable, Writable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import type { Task } from '@free-lzj/dsh-decision'
import { registerRulesRoutes, type RulesEngine, type RulesRouteHost } from '../src/rules/index.ts'
import {
  RULES_ACK_PATH, RULES_CONDITION_PATH, RULES_ENABLE_PATH, RULES_FLOW_PATH, RULES_FLOW_SAVE_PATH,
  RULES_FLOW_LAYOUT_PATH, RULES_FLOW_NODE_PATH, RULES_FLOW_PARAMS_PATH, RULES_NODE_TYPES_PATH, RULES_PRIORITY_PATH,
  RULES_EVENTS_PATH,
  RULES_RUNS_PATH,
  RULES_STATE_PATH, RULES_TEST_PATH, RULES_UNDO_PATH,
} from '../src/paths.ts'

type Handler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>

/** A response that records status, headers, and everything written. */
class RecordedResponse extends Writable {
  status = 0
  headers: Record<string, string> = {}
  headersSent = false
  private readonly chunks: Buffer[] = []

  setHeader(name: string, value: unknown): void {
    this.headers[name.toLowerCase()] = String(value)
  }

  writeHead(status: number, headers?: Record<string, unknown>): void {
    this.status = status
    this.headersSent = true
    for (const [name, value] of Object.entries(headers ?? {})) this.headers[name.toLowerCase()] = String(value)
  }

  override _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    callback()
  }

  /** Everything written so far, as text (event streams have no JSON shape). */
  get text(): string {
    return Buffer.concat(this.chunks).toString('utf8')
  }

  /** Everything written so far, parsed as JSON. */
  get json(): unknown {
    return JSON.parse(Buffer.concat(this.chunks).toString('utf8')) as unknown
  }
}

/** A request that streams the given body with the headers a browser would send. */
function request(options: {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
}): IncomingMessage {
  const stream = Readable.from(options.body === undefined ? [] : [Buffer.from(options.body)])
  return Object.assign(stream, {
    method: options.method ?? 'GET',
    url: options.url,
    headers: { host: '127.0.0.1:10928', ...options.headers },
  }) as unknown as IncomingMessage
}

/** What the fake engine was asked to do. */
interface Engaged {
  readonly enabled: { ruleId: string; enabled: boolean }[]
  readonly conditions: { ruleId: string; conditionIndex: number; values: readonly string[] }[]
  readonly priority: { ruleId: string; direction: string }[]
  readonly undo: string[]
  readonly acked: { runId: string; acknowledged: boolean }[]
  readonly flowSaves: { nodeId: string }[]
  readonly flowParams: { flowId: string; params: readonly { name: string }[] }[]
  readonly addedNodes: { type: string; after?: string; flowId?: string }[]
  readonly addedRules: { flowId: string; from: string; name: string; when?: readonly Readonly<Record<string, unknown>>[] }[]
  readonly removedNodes: { nodeId: string; flowId?: string }[]
  readonly relinkedEdges: { from: string; index: number; to?: string; flowId?: string }[]
  readonly tests: { accountId: string; folder: string; uid: number }[]
  readonly since: (string | undefined)[]
}

/** What one bench recorded. */
interface Bench {
  readonly routes: Map<string, Handler>
  readonly written: string[]
  readonly engaged: Engaged
}

/** The rule file the fake engine reports. */
const VIEW = {
  rules: [{ id: 'first', name: '第一条', enabled: true, priority: 10, when: [], then: [{ kind: 'mark' }] }],
  source: 'file' as const,
  path: 'C:/dsh/dsh-workbench/rules/rules.yml',
  raw: '- id: first\n',
  dropped: [],
  unassigned: 0,
  connector: true,
}

/**
 * Stand in for `ctx`, keeping the handlers the plugin registered.
 * @param overrides - engine verbs to replace (a refusal, a throwing read).
 * @returns the routes and what the engine saw.
 */
/** 一条最小的任务：路由把任务折成页面读的形状，这里只关心它有的字段。 */
function taskFixture(): Task {
  const at = '2026-10-27T08:00:00.000Z'
  return {
    id: 'run-1',
    connector: 'mail',
    triggerId: 'mail:new',
    key: 'mail:qq:INBOX:1',
    title: '第一条',
    at,
    updatedAt: at,
    phase: { phase: 'settled', at, outcome: { kind: 'succeeded' } },
    handling: { kind: 'closed', at, by: 'human' },
    nodes: [
      { id: 'n1', kind: 'trigger', at, ok: true, detail: '收到' },
      { id: 'n2', kind: 'rule', at, ok: true, detail: '第一条', data: { ruleId: 'first', ruleName: '第一条' } },
    ],
    event: { type: 'mail.received', source: 'mail', payload: { subject: 'x' } },
    vars: {},
  }
}
function bench(overrides: Partial<RulesEngine> = {}): Bench {
  const routes = new Map<string, Handler>()
  const written: string[] = []
  const engaged: Engaged = { enabled: [], conditions: [], priority: [], undo: [], acked: [], tests: [], since: [], flowSaves: [], flowParams: [], addedNodes: [], addedRules: [], removedNodes: [], relinkedEdges: [] }
  const engine: RulesEngine = {
    rules: () => VIEW,
    setEnabled: (ruleId, enabled) => {
      engaged.enabled.push({ ruleId, enabled })
      return Promise.resolve({ ok: true })
    },
    setConditionValues: (ruleId, conditionIndex, values) => {
      engaged.conditions.push({ ruleId, conditionIndex, values })
      return Promise.resolve({ ok: true })
    },
    movePriority: (ruleId, direction) => {
      engaged.priority.push({ ruleId, direction })
      return Promise.resolve({ ok: true })
    },
    listRuns: (since) => {
      engaged.since.push(since)
      return [taskFixture()]
    },
    close: (runId) => {
      engaged.acked.push({ runId, acknowledged: true })
      return Promise.resolve({ ok: true })
    },
    reopen: (runId) => {
      engaged.acked.push({ runId, acknowledged: false })
      return Promise.resolve({ ok: true })
    },
    cancel: (runId) => {
      engaged.undo.push(runId)
      return Promise.resolve({ ok: true, message: '' })
    },
    test: (ref) => {
      engaged.tests.push(ref)
      return Promise.resolve({ ok: true, result: { ruleId: 'first', ruleName: '第一条', actions: [], reason: '命中第一条。', attempts: [] } })
    },
    flowView: () => ({ flows: [], bands: {} }),
    saveFlowNode: (input) => {
      engaged.flowSaves.push(input)
      return Promise.resolve({ ok: true })
    },
    saveFlowParams: (input) => {
      engaged.flowParams.push(input)
      return Promise.resolve({ ok: true })
    },
    addFlowNode: (input) => { engaged.addedNodes.push(input); return Promise.resolve({ ok: true }) },
    removeFlowNode: (nodeId, flowId) => { engaged.removedNodes.push({ nodeId, ...(flowId === undefined ? {} : { flowId }) }); return Promise.resolve({ ok: true }) },
    relinkFlowEdge: (input) => { engaged.relinkedEdges.push(input); return Promise.resolve({ ok: true }) },
    moveFlowEdge: () => Promise.resolve({ ok: true }),
    addFlowEdge: () => Promise.resolve({ ok: true }),
    saveFlowEdge: () => Promise.resolve({ ok: true }),
    addRule: async (input) => { engaged.addedRules.push(input); return { ok: true } },
    addFlowScaffold: async () => ({ ok: true }),
    scaffoldFlows: async () => ({ ok: true }),
    addWorkflow: async () => ({ ok: true, flowId: 'flow-1' }),
    autoLayout: () => Promise.resolve({ ok: true }),
    nodeTypes: () => [],
    subscribe: () => () => {},
    ...overrides,
  }
  const host: RulesRouteHost = { engine }
  const scoped = {
    webServer: {
      register(route: { path: string; handler: Handler }): () => void {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
    },
    effect(fn: () => unknown): () => void {
      fn()
      return () => {}
    },
  }
  const ctx = {
    logger: { warn: (line: string) => written.push(line) },
    inject(names: readonly string[], fn: (inner: unknown) => void): void {
      expect(names).toContain('webServer')
      fn(scoped)
    },
  }
  registerRulesRoutes(ctx as never, host)
  return { routes, written, engaged }
}

/** Run one registered route. */
async function call(route: Bench, req: IncomingMessage): Promise<RecordedResponse> {
  const handler = route.routes.get(new URL(req.url ?? '/', 'http://x').pathname)
  expect(handler, `route ${req.url} is registered`).toBeTypeOf('function')
  const res = new RecordedResponse()
  await handler!(req, res as unknown as ServerResponse)
  return res
}

/** One write, as the page makes it. */
function write(route: Bench, path: string, body: unknown): Promise<RecordedResponse> {
  return call(route, request({
    url: path,
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-workbench': '1' },
    body: JSON.stringify(body),
  }))
}

describe('the rule engine’s routes', () => {
  it('mounts every path the page speaks to', () => {
    const { routes } = bench()
    expect([...routes.keys()].sort()).toEqual([
      RULES_ACK_PATH, RULES_CONDITION_PATH, RULES_ENABLE_PATH, RULES_EVENTS_PATH, RULES_FLOW_PATH, RULES_FLOW_SAVE_PATH,
      RULES_FLOW_LAYOUT_PATH, RULES_FLOW_NODE_PATH, RULES_FLOW_PARAMS_PATH,
      RULES_NODE_TYPES_PATH, RULES_PRIORITY_PATH, RULES_RUNS_PATH,
      RULES_STATE_PATH, RULES_TEST_PATH, RULES_UNDO_PATH,
    ].sort())
  })

  it('pushes one bare signal per burst of engine movement', async () => {
    // 画布靠这条流知道「有节点动了」：推的是空载荷，读什么由 /runs 决定。
    // 一格跑完会连着 bump 好几次，所以这里数的是被并过的信号。
    const listeners: (() => void)[] = []
    const route = bench({
      subscribe: (listener) => {
        listeners.push(listener as unknown as () => void)
        return () => {}
      },
    })
    const res = await call(route, request({ url: RULES_EVENTS_PATH, headers: { 'sec-fetch-site': 'same-origin' } }))
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('text/event-stream')
    expect(res.text).toContain(': rules stream')
    expect(listeners).toHaveLength(1)

    listeners[0]!()
    listeners[0]!()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(res.text.match(/event: runs/g)).toHaveLength(1)
  })

  it('answers the flow graph', async () => {
    const route = bench()
    const res = await call(route, request({ url: RULES_FLOW_PATH, headers: { 'sec-fetch-site': 'same-origin' } }))
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ flows: [] })
  })

  it('answers the node type catalogue', async () => {
    const route = bench()
    const res = await call(route, request({ url: RULES_NODE_TYPES_PATH, headers: { 'sec-fetch-site': 'same-origin' } }))
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ types: [] })
  })

  it('saves one node and passes only the fields it was given', async () => {
    const route = bench()
    const res = await write(route, RULES_FLOW_SAVE_PATH, {
      nodeId: 'classify',
      config: { labels: ['dev'] },
      pos: { x: 10, y: 20 },
    })
    expect(res.status).toBe(200)
    expect(route.engaged.flowSaves).toEqual([
      { nodeId: 'classify', config: { labels: ['dev'] }, pos: { x: 10, y: 20 } },
    ])
  })

  it('refuses a save without a node id', async () => {
    const route = bench()
    const res = await write(route, RULES_FLOW_SAVE_PATH, { config: {} })
    expect(res.status).toBe(400)
    expect(route.engaged.flowSaves).toEqual([])
  })

  it('passes the flow id along when adding a node', async () => {
    // `trigger` / `route` 这类 id 每张图里都有：路由必须把 flowId 转交给引擎，
    // 否则新节点会落到另一张图（甚至另一份文件）里。
    const route = bench()
    const res = await write(route, RULES_FLOW_NODE_PATH, { action: 'add', type: 'llm', flowId: 'mail-new' })
    expect(res.status).toBe(200)
    expect(route.engaged.addedNodes).toEqual([{ type: 'llm', flowId: 'mail-new' }])
  })

  it('passes the flow id along when deleting a node', async () => {
    // 同上的另一面：`end` / `start` 这类 id 每张图都有，只按 nodeId 删会命中第一张。
    const route = bench()
    const res = await write(route, RULES_FLOW_NODE_PATH, { action: 'remove', nodeId: 'end', flowId: 'mail-new' })
    expect(res.status).toBe(200)
    expect(route.engaged.removedNodes).toEqual([{ nodeId: 'end', flowId: 'mail-new' }])
  })

  it('passes the flow id along when relinking an edge', async () => {
    // 改边目标同样按 from 找图：`route` 在两张图里都叫这个名字。
    const route = bench()
    const res = await write(route, RULES_FLOW_NODE_PATH, { action: 'link', from: 'route', index: 0, to: 'end', flowId: 'mail-new' })
    expect(res.status).toBe(200)
    expect(route.engaged.relinkedEdges).toEqual([{ from: 'route', index: 0, to: 'end', flowId: 'mail-new' }])
  })

  it('carries the conditions when creating a rule', async () => {
    // 条件必须和那条边一起交给引擎：分两步的话，文件里会先出现一条无条件边，
    // 它会把后面所有规则都挡掉。
    const route = bench()
    const when = [{ kind: 'from', any: ['a@example.com'] }]
    const res = await write(route, RULES_FLOW_NODE_PATH, { action: 'rule', flowId: 'mail-new', from: 'route', name: 'promo-2', when })
    expect(res.status).toBe(200)
    expect(route.engaged.addedRules).toEqual([
      { flowId: 'mail-new', from: 'route', name: 'promo-2', when },
    ])
  })

  it('answers the rule file to a same-origin read', async () => {
    const route = bench()
    const res = await call(route, request({ url: RULES_STATE_PATH, headers: { 'sec-fetch-site': 'same-origin' } }))
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ connector: true, path: 'C:/dsh/dsh-workbench/rules/rules.yml' })
  })

  it('refuses a read from another site', async () => {
    const route = bench()
    const res = await call(route, request({ url: RULES_STATE_PATH, headers: { 'sec-fetch-site': 'cross-site' } }))
    expect(res.status).toBe(403)
  })

  it('refuses a write without the page-only header', async () => {
    const route = bench()
    const res = await call(route, request({
      url: RULES_ENABLE_PATH,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ruleId: 'first', enabled: false }),
    }))
    expect(res.status).toBe(403)
    expect(route.engaged.enabled).toEqual([])
  })

  it('refuses a write that is not a POST', async () => {
    const route = bench()
    const res = await call(route, request({ url: RULES_ENABLE_PATH, headers: { 'sec-fetch-site': 'same-origin' } }))
    expect(res.status).toBe(405)
    expect(res.headers.allow).toBe('POST')
  })

  it('passes each write through to the engine with its arguments', async () => {
    const route = bench()
    expect((await write(route, RULES_ENABLE_PATH, { ruleId: 'first', enabled: false })).status).toBe(200)
    expect((await write(route, RULES_CONDITION_PATH, { ruleId: 'first', conditionIndex: 1, values: ['a', 7] })).status).toBe(200)
    expect((await write(route, RULES_PRIORITY_PATH, { ruleId: 'first', direction: 'up' })).status).toBe(200)
    expect((await write(route, RULES_UNDO_PATH, { runId: 'run-1' })).status).toBe(200)
    expect((await write(route, RULES_ACK_PATH, { runId: 'run-1' })).status).toBe(200)

    expect(route.engaged.enabled).toEqual([{ ruleId: 'first', enabled: false }])
    // 非字符串的值被丢掉，而不是让引擎拿到一个它读不懂的列表。
    expect(route.engaged.conditions).toEqual([{ ruleId: 'first', conditionIndex: 1, values: ['a'] }])
    expect(route.engaged.priority).toEqual([{ ruleId: 'first', direction: 'up' }])
    expect(route.engaged.undo).toEqual(['run-1'])
    // 省略 `acknowledged` 就是「标记」：只有显式的 false 才取消标记。
    expect(route.engaged.acked).toEqual([{ runId: 'run-1', acknowledged: true }])
  })

  it('only takes an explicit false as un-acknowledging', async () => {
    const route = bench()
    expect((await write(route, RULES_ACK_PATH, { runId: 'run-1', acknowledged: false })).status).toBe(200)
    // 手抖打成 null / 0 / 'no' 的请求不该把一条人刚收起来的记录弹回待办。
    expect((await write(route, RULES_ACK_PATH, { runId: 'run-2', acknowledged: null })).status).toBe(200)
    expect(route.engaged.acked).toEqual([
      { runId: 'run-1', acknowledged: false },
      { runId: 'run-2', acknowledged: true },
    ])
  })

  it('rejects a write whose body is missing a required field', async () => {
    const route = bench()
    expect((await write(route, RULES_ENABLE_PATH, {})).status).toBe(400)
    expect((await write(route, RULES_CONDITION_PATH, { ruleId: 'first' })).status).toBe(400)
    expect((await write(route, RULES_PRIORITY_PATH, { ruleId: 'first', direction: 'sideways' })).status).toBe(400)
    expect((await write(route, RULES_UNDO_PATH, {})).status).toBe(400)
    expect((await write(route, RULES_ACK_PATH, {})).status).toBe(400)
    expect(route.engaged.enabled).toEqual([])
  })

  it('hands back the engine’s reason when it refuses', async () => {
    const route = bench({ setEnabled: async () => ({ ok: false, message: '规则文件是只读的' }) })
    const res = await write(route, RULES_ENABLE_PATH, { ruleId: 'first', enabled: true })
    expect(res.status).toBe(400)
    expect(res.json).toEqual({ error: '规则文件是只读的' })
  })

  it('answers the hit records, and narrows them with ?since', async () => {
    const route = bench()
    const res = await call(route, request({ url: `${RULES_RUNS_PATH}?since=run-9` }))
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ runs: [{ id: 'run-1' }] })
    expect(route.engaged.since).toEqual(['run-9'])
  })

  it('runs the rules against one event and answers the verdict', async () => {
    const route = bench()
    const res = await write(route, RULES_TEST_PATH, { accountId: 'qq', folder: 'INBOX', uid: 7 })
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ ruleId: 'first' })
    expect(route.engaged.tests).toEqual([{ accountId: 'qq', folder: 'INBOX', uid: 7 }])
  })

  it('refuses a dry run without a mailbox reference, and reports one that cannot be made', async () => {
    const route = bench({ test: async () => ({ ok: false, message: '这封邮件已经不在了' }) })
    expect((await write(route, RULES_TEST_PATH, { accountId: 'qq', folder: 'INBOX' })).status).toBe(400)
    const res = await write(route, RULES_TEST_PATH, { accountId: 'qq', folder: 'INBOX', uid: 7 })
    expect(res.status).toBe(400)
    expect(res.json).toEqual({ error: '这封邮件已经不在了' })
  })

  it('answers a malformed body instead of throwing into the server', async () => {
    const route = bench()
    const res = await call(route, request({
      url: RULES_ENABLE_PATH,
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dsh-workbench': '1' },
      body: '{ not json',
    }))
    expect(res.status).toBe(400)
  })

  it('keeps a throwing read inside the route and logs it', async () => {
    const route = bench({ rules: () => { throw new Error('disk on fire') } })
    const res = await call(route, request({ url: RULES_STATE_PATH }))
    expect(res.status).toBe(500)
    expect(route.written.some(line => line.includes('disk on fire'))).toBe(true)
  })
})

