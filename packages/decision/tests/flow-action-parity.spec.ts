/**
 * 契约测试：一个动作节点，不管挂在**顶层图**还是**子工作流**里，必须走同一条执行通道。
 *
 * 这条测试守的是两次真实事故的根因：子工作流里的动作曾经拿不到 signal（于是每次唤醒都
 * 重做一遍，生产上表现为「每 10 分钟新建一个会话」），也拿不到引擎时钟、不排撤销窗口。
 * 两个入口两套实现时，能力只加在一边，另一边就静默退化——所以这里逐项对比，而不是只测
 * 「子图能跑通」。
 *
 * @module @free-lzj/dsh-decision/tests/flow-action-parity
 */

import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Flow } from '../src/flow/types.ts'
import { FlowNodeRegistry } from '../src/flow/registry.ts'
import { executeFlow } from '../src/flow/execute.ts'
import { actionToFlowNode } from '../src/flow/adapt.ts'
import type { ActionSpecLike } from '../src/registry.ts'
import type { TaskConnector } from '../src/task/connector.ts'
import type { TaskContext } from '../src/task/context.ts'
import { TaskEngine } from '../src/task/engine.ts'
import { defineAction } from '../src/task/node.ts'
import type { Task } from '../src/task/record.ts'
import { phaseName, outcomeKind } from './support/phase.ts'

/** 引擎时钟；注入它才知道动作读的是哪个钟。 */
const NOW = new Date('2026-05-01T00:00:00.000Z')

/** 动作每跑一次记一条，供断言它看见了什么。 */
interface Tick {
  readonly signal: string | null
  readonly now: string
  readonly ticket?: string
}
let ticks: Tick[] = []

/** 一个「派发后等回信，醒来才算完」的动作：与真实会话动作同构。 */
function holdAction(sideEffect = false) {
  return defineAction<ActionSpecLike, TaskContext>({
    kind: 'hold2',
    sideEffect,
    async run(_spec, context) {
      const answer = context.signal?.['token'] === 'w:hold' ? String(context.signal['answer'] ?? '') : null
      ticks.push({ signal: answer, now: context.now.toISOString(), ...(context.vars['ticket'] === undefined ? {} : { ticket: context.vars['ticket'] }) })
      if (answer === null) {
        return { ok: true, detail: '等回信', wait: { on: 'event', token: 'w:hold', resume: { ticket: 'T1' }, detail: '等回信' } }
      }
      return { ok: true, detail: '拿到 ' + answer }
    },
  })
}

/** 一个改了外部世界、要进撤销窗口的动作。 */
function writeAction() {
  return defineAction<ActionSpecLike, TaskContext>({
    kind: 'write2',
    sideEffect: true,
    async run(_spec, context) {
      ticks.push({ signal: null, now: context.now.toISOString() })
      return { ok: true, detail: '写了一下' }
    },
  })
}

/** 一个只算变量的动作：产出要能顺着链传给后面的节点。 */
function outputAction() {
  return defineAction<ActionSpecLike, TaskContext>({
    kind: 'out2',
    sideEffect: false,
    async run() { return { ok: true, detail: '算出了', output: { plan: 'P-9' } } },
  })
}

/** 假连接器：两个动作 + 一个触发器，够跑通图。 */
function connector(undoWindowSeconds: number, delayHold = false): TaskConnector {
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
    actions: [holdAction(delayHold) as never, writeAction() as never, outputAction() as never],
    nodes: [{
      type: 'ticket', label: 'ticket', group: 'action',
      outputs: [{ key: 'ticket', label: 'ticket' }],
      async run() { return { ok: true, detail: 'ticket created', output: { ticket: 'T-42' } } },
    }, {
      // 读一眼链上的 vars：动作产出的变量有没有真的传下来，靠它验。
      type: 'reader', label: 'reader', group: 'action',
      async run(_spec, context) { return { ok: true, detail: '看到 ' + String(context.vars['plan'] ?? '空') } },
    }],
    judge: {
      conditions: { get: () => undefined } as never,
      plan: () => ({ context: () => ({}), readBody: async () => '' }),
    } as never,
    vocabulary: { normalizeCondition: () => undefined, normalizeAction: () => undefined } as never,
    defaultRules: '',
    decisionConfig: () => ({
      enabled: true,
      dryRun: false,
      undoWindowSeconds,
      runHistoryLimit: 500,
      runRetentionDays: 30,
    }),
  }
}

/** 起一台引擎：事件流 + 可选子工作流。 */
async function boot(options: { event: string; workflows?: Record<string, string>; undo?: number; delayHold?: boolean }) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-action-parity-'))
  mkdirSync(join(home, 'events'), { recursive: true })
  writeFileSync(join(home, 'events', 'a.yml'), options.event, 'utf8')
  if (options.workflows !== undefined) {
    mkdirSync(join(home, 'workflows'), { recursive: true })
    for (const [name, text] of Object.entries(options.workflows)) writeFileSync(join(home, 'workflows', name), text, 'utf8')
  }
  const engine = new TaskEngine({ home, now: () => NOW })
  engine.register(connector(options.undo ?? 0, options.delayHold))
  await engine.start()
  return { engine, home }
}

/** 事件流：直接放一个动作节点（顶层入口）。 */
function directFlow(type: string, config = ''): string {
  const lines = ['id: a', 'trigger: fake:a', 'connector: fake', 'nodes:', '  - id: act', '    type: ' + type]
  if (config !== '') lines.push('    config: ' + config)
  return lines.join('\n') + '\n'
}

/** 事件流：调一个子工作流（嵌套入口）。 */
const NESTED_FLOW = [
  'id: a',
  'trigger: fake:a',
  'connector: fake',
  'nodes:',
  '  - id: call',
  '    type: workflow',
  '    config: { workflow: w1 }',
  '',
].join('\n')

/** 子工作流：里面挂同一个动作。 */
function nestedFlow(type: string, config = ''): string {
  const lines = ['id: w1', 'name: 子流程', 'connector: fake', 'nodes:', '  - id: judge', '    type: ' + type]
  if (config !== '') lines.push('    config: ' + config)
  return lines.join('\n') + '\n'
}

/** 发一次事件，返回这条任务。 */
async function emit(engine: TaskEngine): Promise<Task | undefined> {
  await engine.emit({ type: 'fake.a', source: 'fake', payload: {} } as never)
  await engine.flush()
  return engine.view().tasks[0]
}

describe('动作节点：顶层图与子工作流必须同一条通道', () => {
  it.each([false, true])('delays a predecessor, keeps its wait and resumes downstream once (nested=%s)', async nested => {
    ticks = []
    const chain = [
      'id: ' + (nested ? 'w1' : 'a'),
      ...(nested ? [] : ['trigger: fake:a']), 'connector: fake', 'nodes:',
      '  - id: ticket', '    type: ticket', '    out: [{ to: hold }]',
      '  - id: hold', '    type: hold2', '    out: [{ to: after }]',
      '  - id: after', '    type: write2', '    config: { delaySeconds: 0 }', '',
    ].join('\n')
    const { engine, home } = await boot({
      event: nested ? NESTED_FLOW : chain,
      ...(nested ? { workflows: { 'w1.yml': chain } } : {}), undo: 30, delayHold: true,
    })
    const first = await emit(engine)
    expect(first?.phase).toMatchObject({ phase: 'waiting', wait: { on: 'time' } })
    expect(ticks).toEqual([])
    engine.stop()
    const restarted = new TaskEngine({ home, now: () => NOW })
    restarted.register(connector(30, true))
    try {
      await restarted.start()
      await restarted.runDue(new Date(NOW.getTime() + 31_000))
      expect(ticks).toHaveLength(1)
      expect(ticks[0]?.ticket).toBe('T-42')
      expect(restarted.view().tasks[0]?.phase).toMatchObject({ phase: 'waiting', wait: { token: 'w:hold' } })
      expect((await restarted.resume({ token: 'w:hold', payload: { answer: 'done' } })).ok).toBe(true)
      expect(ticks).toHaveLength(3)
      expect(ticks[1]?.ticket).toBe('T-42')
      expect(outcomeKind(restarted.view().tasks[0])).toBe('succeeded')
      await restarted.runDue(new Date(NOW.getTime() + 60_000))
      expect(ticks).toHaveLength(3)
    } finally { restarted.stop() }
  })

  it('子工作流里的动作拿得到唤醒信号，醒来不会重做一遍', async () => {
    ticks = []
    const { engine } = await boot({ event: NESTED_FLOW, workflows: { 'w1.yml': nestedFlow('hold2') } })
    const first = await emit(engine)
    expect(phaseName(first)).toBe('waiting')
    expect(first?.progress?.pending?.token).toBe('w:hold')

    const result = await engine.resume({ token: 'w:hold', payload: { answer: '好' } })
    expect(result.ok).toBe(true)
    const task = engine.view().tasks[0]
    // 关键：醒来这一轮必须「拿到信号并收尾」。拿不到时动作会再返回 wait，
    // 任务就会二次挂起——生产上正是这条路径每轮新建一个会话。
    expect(outcomeKind(task)).toBe('succeeded')
    expect(ticks.length).toBe(2)
    expect(ticks[0]?.signal).toBeNull()
    expect(ticks[1]?.signal).toBe('好')
    expect(task?.nodes.some(node => node.detail === '拿到 好')).toBe(true)
    engine.stop()
  })

  it('子工作流里的动作读的是引擎时钟，不是真实时钟', async () => {
    ticks = []
    const { engine } = await boot({ event: NESTED_FLOW, workflows: { 'w1.yml': nestedFlow('hold2') } })
    await emit(engine)
    expect(ticks[0]?.now).toBe(NOW.toISOString())
    engine.stop()
  })

  it('子工作流里的动作同样走撤销窗口：delaySeconds 会排队而不是立刻执行', async () => {
    ticks = []
    const { engine, home } = await boot({
      event: NESTED_FLOW,
      workflows: { 'w1.yml': nestedFlow('write2', '{ kind: write2, delaySeconds: 30 }') },
      undo: 30,
    })
    const task = await emit(engine)
    expect(ticks.length).toBe(0)
    expect(task?.undoableUntil).toBeDefined()
    expect(existsSync(join(home, 'deferred.json'))).toBe(true)
    engine.stop()
  })

  it('醒来续跑：挂住的那一格不重排，它之后的新动作照旧进撤销窗口', async () => {
    ticks = []
    const chain = [
      'id: a',
      'trigger: fake:a',
      'connector: fake',
      'nodes:',
      '  - id: hold',
      '    type: hold2',
      '    out: [{ to: after }]',
      '  - id: after',
      '    type: write2',
      '    config: { kind: write2 }',
      '',
    ].join('\n')
    const { engine, home } = await boot({ event: chain, undo: 30 })
    const first = await emit(engine)
    expect(phaseName(first)).toBe('waiting')

    // 唤醒后链条才走到 after 这一格——它此前从没执行过，所以必须和「没有挂起」时一样
    // 先排队。曾经的实现按「这一轮有没有 signal」判断，于是等到会话结束后才归档的动作
    // 永远绕过了撤销窗口（生产上直接改了邮箱，撤不回来）。
    const result = await engine.resume({ token: 'w:hold', payload: { answer: '好' } })
    expect(result.ok).toBe(true)
    const task = engine.view().tasks[0]
    // hold 跑了两趟（首跑挂起、醒来给结果），write 一趟都没跑——它进了队列。
    expect(ticks.length).toBe(2)
    expect(ticks[1]?.signal).toBe('好')
    expect(task?.undoableUntil).toBeDefined()
    expect(existsSync(join(home, 'deferred.json'))).toBe(true)
    expect(task?.nodes.some(node => node.kind === 'write2' && node.detail.includes('已排队'))).toBe(true)
    engine.stop()
  })

  it('动作节点只记一格：记账归执行通道，不让两个入口各记一份', async () => {
    ticks = []
    const direct = await boot({ event: directFlow('write2') })
    const top = await emit(direct.engine)
    expect(top?.nodes.filter(node => node.kind === 'write2').length).toBe(1)
    direct.engine.stop()

    ticks = []
    const nested = await boot({ event: NESTED_FLOW, workflows: { 'w1.yml': nestedFlow('write2') } })
    const sub = await emit(nested.engine)
    expect(sub?.nodes.filter(node => node.kind === 'write2').length).toBe(1)
    nested.engine.stop()
  })
})

describe('动作产出要顺着链传下去', () => {
  it('动作算出的变量，后面的节点读得到', async () => {
    // 动作的 output 曾经只进了节点记录、没进链上的 vars：下一格拿 `{work_dir}` 直接
    // 报「模板缺少值」，看板上的通知也是空括号。
    const flow = [
      'id: a', 'trigger: fake:a', 'connector: fake', 'nodes:',
      '  - id: calc', '    type: out2', '    out: [{ to: read }]',
      '  - id: read', '    type: reader', '',
    ].join('\n') + '\n'
    const { engine } = await boot({ event: flow })
    try {
      const task = await emit(engine)
      const reader = task?.nodes.find(node => node.nodeId === 'read')
      expect(reader?.detail).toBe('看到 P-9')
    } finally { engine.stop() }
  })
})

describe('子工作流的产出也要冒泡', () => {
  it('子工作流里动作算出的变量，进得了任务的 vars', async () => {
    // 子图的执行器拿的是一份 vars 副本，落盘只发生在父图那一侧。不合并的话，
    // 子图里会话报回来的 work_dir/dispatch 永远进不了任务记录。
    const flow = [
      'id: w1', 'connector: fake', 'nodes:',
      '  - id: calc', '    type: out2', '    out: [{ to: after }]',
      '  - id: after', '    type: reader', '',
    ].join('\n') + '\n'
    const { engine } = await boot({ event: NESTED_FLOW, workflows: { 'w1.yml': flow } })
    try {
      const task = await emit(engine)
      expect(task?.vars['plan']).toBe('P-9')
    } finally { engine.stop() }
  })
})

describe('没有动作执行通道时不许静默降级', () => {
  it('executeFlow 拿不到 executeAction 时，动作节点直接判 config 失败', async () => {
    const registry = new FlowNodeRegistry()
    registry.register('fake', actionToFlowNode(writeAction() as never))
    const flow: Flow = {
      id: 'bare',
      name: '没有通道的图',
      connector: 'fake',
      nodes: [{ id: 'act', type: 'write2' }],
    }
    const bareTask = { id: 't1', event: {}, vars: {} } as unknown as Task
    const seen: { ok: boolean; type: string; failure?: string; detail: string }[] = []
    const result = await executeFlow(flow, { taskId: 't1', runId: 'r1', event: {}, task: bareTask }, {
      registry,
      record: entry => {
        seen.push({
          ok: entry.ok,
          type: entry.type,
          ...(entry.failure === undefined ? {} : { failure: entry.failure }),
          detail: entry.detail,
        })
      },
      log: () => {},
    })
    expect(result.status).toBe('failed')
    expect(seen[0]?.ok).toBe(false)
    expect(seen[0]?.failure).toBe('config')
    expect(seen[0]?.detail).toContain('执行通道')
  })
})
