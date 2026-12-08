/**
 * 端到端：动作「派发成功但要等回信」→ 挂起 → 唤醒 → 续跑。
 *
 * 这一层要证明的是**挂起不是失败**：看板上它停在「等回信」，进度里有令牌与到期时间，
 * 唤醒后从那一格接着跑，而不是重开一条链。
 *
 * @module @free-lzj/dsh-decision/tests/task-wait
 */

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TaskEngine, defineAction } from '../src/task/index.ts'
import type { ActionNode, ActionSpecLike, TaskConnector, TaskContext } from '../src/task/index.ts'
import type { FlowNode } from '../src/flow/types.ts'
import { phaseName, outcomeKind } from './support/phase.ts'

/** 一个「派发后挂起，醒来才算完」的节点。 */
const holdNode: FlowNode = {
  type: 'hold',
  label: '等回信',
  group: 'action',
  config: { token: { type: 'string', label: '令牌' }, dueAt: { type: 'string', label: '到期' } },
  async run(spec, context) {
    if (context.signal !== undefined) {
      return { ok: true, detail: `拿到 ${String(context.signal['answer'] ?? '(空)')}` }
    }
    const token = spec.config?.['token']
    const dueAt = spec.config?.['dueAt']
    return {
      ok: true,
      suspend: {
        on: 'event',
        ...(typeof token === 'string' ? { token } : {}),
        ...(typeof dueAt === 'string' ? { dueAt } : {}),
        resume: { ticket: 'T1' },
        detail: '等回信',
      },
    }
  },
}

/** 一个「跑完留下产出与会话」的节点：用来验子流程里的记录也带得上这两样。 */
const produceNode: FlowNode = {
  type: 'produce',
  label: '产出',
  group: 'action',
  async run() {
    return { ok: true, detail: '生产完了', sessionId: 'session-x', output: { status: 200 } }
  },
}

/** 假探针的状态：什么时候说「好了」、什么时候还在跑。 */
type FakeState = { ready: boolean; probed: string[]; status?: 'running' | 'idle' }

/** 一个「派发成功但要等回信」的动作：用来验一次动作不在链上记两格。 */
const dispatchAction: ActionNode<ActionSpecLike, TaskContext> = defineAction({
  kind: 'dispatch',
  sideEffect: false,
  async run() {
    return {
      ok: true,
      detail: '已派发',
      sessionId: 'session-1',
      wait: { on: 'event', token: 'probe:1', detail: '等回信' },
    }
  },
})

/** 一台假连接器；`probeWait` 由测试决定什么时候说「好了」。 */
function connector(
  state: FakeState,
  actions: readonly ActionNode<ActionSpecLike, TaskContext>[] = [],
): TaskConnector {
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
    actions,
    nodes: [holdNode, produceNode],
    async probeWait(wait) {
      state.probed.push(wait.token)
      if (!wait.token.startsWith('probe:')) return undefined
      return {
        ready: state.ready,
        ...(state.status === undefined ? {} : { status: state.status }),
        payload: { answer: '探针' },
      }
    },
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

/** 起一台引擎，写好事件流与（可选的）子工作流。 */
async function boot(options: {
  event: string
  workflows?: Record<string, string>
  state?: FakeState
  actions?: readonly ActionNode<ActionSpecLike, TaskContext>[]
}) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-task-wait-'))
  mkdirSync(join(home, 'events'), { recursive: true })
  writeFileSync(join(home, 'events', 'a.yml'), options.event, 'utf8')
  if (options.workflows !== undefined) {
    mkdirSync(join(home, 'workflows'), { recursive: true })
    for (const [name, text] of Object.entries(options.workflows)) writeFileSync(join(home, 'workflows', name), text, 'utf8')
  }
  const state: FakeState = options.state ?? { ready: false, probed: [] }
  const engine = new TaskEngine({ home })
  engine.register(connector(state, options.actions))
  await engine.start()
  return { engine, state }
}

/** 一张只有一个 hold 节点的事件流。 */
function eventFlow(config: string): string {
  return [
    'id: a',
    'trigger: fake:a',
    'connector: fake',
    'nodes:',
    '  - id: h',
    '    type: hold',
    `    config: ${config}`,
    '',
  ].join('\n')
}

/** 跑到「等回信」。 */
async function suspendOnce(engine: TaskEngine): Promise<void> {
  await engine.emit({ type: 'fake.a', source: 'fake', payload: {} } as never)
  await engine.flush()
}

describe('挂起与唤醒（引擎层）', () => {
  it('动作要等回信时任务挂起，令牌与到期时间落在进度里', async () => {
    const { engine } = await boot({ event: eventFlow('{ token: w:abc, dueAt: "2026-01-01T00:00:00.000Z" }') })
    await suspendOnce(engine)
    const task = engine.view().tasks[0]
    expect(phaseName(task)).toBe('waiting')
    expect(task?.progress?.pending).toMatchObject({
      nodeId: 'h',
      token: 'w:abc',
      dueAt: '2026-01-01T00:00:00.000Z',
      resume: { ticket: 'T1' },
    })
    expect(task?.nodes.some(node => node.detail === '等回信')).toBe(true)
    engine.stop()
  })

  it('一次派发在链上只记一格：入口、动作、会话都不重复', async () => {
    const event = [
      'id: a',
      'trigger: fake:a',
      'connector: fake',
      'nodes:',
      '  - id: trigger',
      '    type: trigger',
      '    out: [{ to: dispatch }]',
      '  - id: dispatch',
      '    type: dispatch',
      '  - id: end',
      '    type: end',
      '',
    ].join('\n')
    const { engine } = await boot({ event, actions: [dispatchAction] })
    await suspendOnce(engine)
    const nodes = engine.view().tasks[0]?.nodes ?? []
    // 入口那一格只由流程里的 trigger 节点出，fanout 不再补一条「收到：…」。
    expect(nodes.filter(node => node.kind === 'trigger')).toHaveLength(1)
    expect(nodes.filter(node => node.nodeId === 'dispatch')).toHaveLength(1)
    // 动作自己那一格已经带着 sessionId，不再另补一格「会话 xxx」。
    expect(nodes.filter(node => node.kind === 'session')).toHaveLength(0)
    expect(phaseName(engine.view().tasks[0])).toBe('waiting')
    engine.stop()
  })

  it('拿对令牌唤醒后续跑，信号交给动作，任务收尾', async () => {
    const { engine } = await boot({ event: eventFlow('{ token: w:abc }') })
    await suspendOnce(engine)
    const result = await engine.resume({ token: 'w:abc', payload: { answer: '人批了' } })
    expect(result.ok).toBe(true)
    const task = engine.view().tasks[0]
    expect(outcomeKind(task)).toBe('succeeded')
    expect(task?.progress?.pending).toBeUndefined()
    // 信号到了动作手里：它写下的正是载荷里的那句话。
    expect(task?.nodes.some(node => node.detail === '拿到 人批了')).toBe(true)
    // 先记「收到信号」，再记动作自己那格。
    expect(task?.nodes.some(node => node.detail.startsWith('收到信号'))).toBe(true)
    engine.stop()
  })

  it('令牌不对时拒绝唤醒，任务还在等', async () => {
    const { engine } = await boot({ event: eventFlow('{ token: w:abc }') })
    await suspendOnce(engine)
    const result = await engine.resume({ token: 'w:别的' })
    expect(result.ok).toBe(false)
    expect(phaseName(engine.view().tasks[0])).toBe('waiting')
    engine.stop()
  })

  it('到期没人唤醒就判失败，说明在等什么', async () => {
    const { engine } = await boot({ event: eventFlow('{ token: w:old, dueAt: "2020-01-01T00:00:00.000Z" }') })
    await suspendOnce(engine)
    await engine.runDue()
    const task = engine.view().tasks[0]
    expect(outcomeKind(task)).toBe('failed')
    expect(task?.nodes.some(node => node.detail.includes('等超时'))).toBe(true)
    // 失败就得把挂起态一起收掉：留着的话看板会照 suspendedAt 画成「等待中」。
    expect(task?.progress?.suspendedAt).toBeUndefined()
    expect(task?.progress?.pending).toBeUndefined()
    // 超时那条补记要带归属：没有 nodeId/flowId，画布上就没有它，图看着断在半路。
    const timeout = task?.nodes.find(node => node.detail.includes('等超时'))
    expect(timeout?.nodeId).toBe('h')
    expect(timeout?.flowId).toBe('a')
    expect(timeout?.runId).toBe(task?.activeRunId)
    engine.stop()
  })

  it('到点但探针说还在跑：续期继续等，不判失败', async () => {
    const state = { ready: false, probed: [] as string[], status: 'running' as const }
    const { engine } = await boot({
      event: eventFlow('{ token: probe:busy, dueAt: "2020-01-01T00:00:00.000Z" }'),
      state,
    })
    await suspendOnce(engine)
    expect(engine.view().tasks[0]?.progress?.pending?.dueAt).toBe('2020-01-01T00:00:00.000Z')

    await engine.runDue()
    const task = engine.view().tasks[0]
    expect(phaseName(task)).toBe('waiting')
    const renewed = task?.progress?.pending?.dueAt
    expect(renewed).not.toBe('2020-01-01T00:00:00.000Z')
    expect(Date.parse(String(renewed))).toBeGreaterThan(Date.now())
    engine.stop()
  })

  it('续期时子工作流里那一格也一起推，不留下两份到期时间', async () => {
    // 实测里见过：外层已续到「一小时后」，pending.nested 里还是旧的「已到期」。
    // 恢复不读那一层所以功能正常，但看板与排查读的是同一条记录，两处不一致只能靠猜。
    const state = { ready: false, probed: [] as string[], status: 'running' as const }
    const event = [
      'id: a',
      'trigger: fake:a',
      'connector: fake',
      'nodes:',
      '  - id: call',
      '    type: workflow',
      '    config: { workflow: renew }',
      '  - id: end',
      '    type: end',
      '',
    ].join('\n')
    const workflow = [
      'id: renew',
      'connector: fake',
      'nodes:',
      '  - id: sub-hold',
      '    type: hold',
      '    config: { token: probe:busy, dueAt: "2020-01-01T00:00:00.000Z" }',
      '',
    ].join('\n')
    const { engine } = await boot({ event, workflows: { 'renew.yml': workflow }, state })
    await suspendOnce(engine)
    expect(engine.view().tasks[0]?.progress?.pending?.nested?.progress.pending?.dueAt).toBe('2020-01-01T00:00:00.000Z')

    await engine.runDue()
    const task = engine.view().tasks[0]
    expect(phaseName(task)).toBe('waiting')
    const pending = task?.progress?.pending
    expect(pending?.dueAt).not.toBe('2020-01-01T00:00:00.000Z')
    expect(pending?.nested?.progress.pending?.dueAt).toBe(pending?.dueAt)
    engine.stop()
  })

  it('探针说好之前一直等，说好之后自动续跑', async () => {
    const state = { ready: false, probed: [] as string[] }
    const { engine } = await boot({ event: eventFlow('{ token: probe:1 }'), state })
    await suspendOnce(engine)

    await engine.runDue()
    expect(state.probed).toContain('probe:1')
    expect(phaseName(engine.view().tasks[0])).toBe('waiting')

    state.ready = true
    await engine.runDue()
    await engine.flush()
    const task = engine.view().tasks[0]
    expect(outcomeKind(task)).toBe('succeeded')
    expect(task?.nodes.some(node => node.detail === '拿到 探针')).toBe(true)
    engine.stop()
  })

  it('任务由别的连接器触发时，引擎级探针也能把它唤醒', async () => {
    // 这条就是「邮件触发的任务等一个会话」：邮件的连接器不认识 session: 令牌，
    // 引擎把它让给登记在引擎上的 dsh 探针。
    const { engine, state } = await boot({ event: eventFlow('{ token: "session:s1" }') })
    const probed: string[] = []
    engine.registerProbe({
      id: 'dsh',
      prefix: 'session:',
      async probe(wait) {
        probed.push(wait.token)
        if (!wait.token.startsWith('session:')) return undefined
        return { ready: true, payload: { answer: '会话干完了' } }
      },
    })
    await suspendOnce(engine)
    await engine.runDue()
    await engine.flush()
    const task = engine.view().tasks[0]
    expect(outcomeKind(task)).toBe('succeeded')
    // 顺序：先问任务自己的连接器（它把令牌记下来又说不认识），再问引擎级探针。
    expect(state.probed).toContain('session:s1')
    expect(probed).toEqual(['session:s1'])
    expect(task?.nodes.some(node => node.detail === '拿到 会话干完了')).toBe(true)
    engine.stop()
  })

  it('一台探针抛错只记一笔，后面的探针照问，任务照醒', async () => {
    const { engine } = await boot({ event: eventFlow('{ token: "session:s2" }') })
    engine.registerProbe({
      id: 'broken',
      async probe() { throw new Error('探针炸了') },
    })
    engine.registerProbe({
      id: 'dsh',
      async probe() { return { ready: true, payload: { answer: '照常' } } },
    })
    await suspendOnce(engine)
    await engine.runDue()
    await engine.flush()
    expect(outcomeKind(engine.view().tasks[0])).toBe('succeeded')
    engine.stop()
  })

  it('探针重复注册按 id 覆盖，旧卸载函数不会摘掉新实例', async () => {
    const { engine } = await boot({ event: eventFlow('{ token: "session:s3" }') })
    let ready = false
    const offOld = engine.registerProbe({ id: 'dsh', async probe() { return { ready: false } } })
    engine.registerProbe({ id: 'dsh', async probe() { return { ready, payload: { answer: '新的' } } } })
    offOld()
    await suspendOnce(engine)
    await engine.runDue()
    expect(phaseName(engine.view().tasks[0])).toBe('waiting')
    ready = true
    await engine.runDue()
    await engine.flush()
    expect(outcomeKind(engine.view().tasks[0])).toBe('succeeded')
    engine.stop()
  })

  it('子工作流里挂起会提升成整条链挂起，唤醒后子图接着跑完', async () => {
    const event = [
      'id: a',
      'trigger: fake:a',
      'connector: fake',
      'nodes:',
      '  - id: call',
      '    type: workflow',
      '    config: { workflow: w1 }',
      '  - id: end',
      '    type: end',
      '',
    ].join('\n')
    const workflow = [
      'id: w1',
      'name: 子流程',
      'connector: fake',
      'nodes:',
      '  - id: sub-hold',
      '    type: hold',
      '    config: { token: w:sub }',
      '',
    ].join('\n')
    const { engine } = await boot({ event, workflows: { 'w1.yml': workflow } })
    await suspendOnce(engine)
    const paused = engine.view().tasks[0]
    expect(phaseName(paused)).toBe('waiting')
    expect(paused?.progress?.pending?.nested?.flowId).toBe('w1')

    const result = await engine.resume({ token: 'w:sub', payload: { answer: '子图收到' } })
    expect(result.ok).toBe(true)
    const task = engine.view().tasks[0]
    expect(outcomeKind(task)).toBe('succeeded')
    expect(task?.nodes.some(node => node.detail === '拿到 子图收到')).toBe(true)
    engine.stop()
  })

  it('子流程里的那一格也带着产出与会话落盘——摊进同一张图后要能点开', async () => {
    const event = [
      'id: a',
      'trigger: fake:a',
      'connector: fake',
      'nodes:',
      '  - id: call',
      '    type: workflow',
      '    config: { workflow: w2 }',
      '  - id: end',
      '    type: end',
      '',
    ].join('\n')
    const workflow = [
      'id: w2',
      'name: 会产出的子流程',
      'connector: fake',
      'nodes:',
      '  - id: sub-produce',
      '    type: produce',
      '',
    ].join('\n')
    const { engine } = await boot({ event, workflows: { 'w2.yml': workflow } })
    await suspendOnce(engine)
    const task = engine.view().tasks[0]
    expect(outcomeKind(task)).toBe('succeeded')
    const record = task?.nodes.find(node => node.nodeId === 'sub-produce')
    // 属于哪张图：看板靠它把这一格画进子流程那一块
    expect(record?.flowId).toContain('w2')
    // 产出与会话：点开这格时显示的正是这两样
    expect(record?.sessionId).toBe('session-x')
    expect(record?.data).toEqual({ status: 200 })
    engine.stop()
  })
})
