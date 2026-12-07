/**
 * 端到端：会话这一格只按**里程碑**收尾。
 *
 * 这一层要证明三件事：
 *
 * 1. 探针报「停止」时，这一格转成人来处理——不判失败、不判完成、不自动超时；
 * 2. 探针报「进度」时只更新看板，等待不动；
 * 3. 会话报里程碑时任务真的往下走，结果交到节点手里。
 *
 * @module @free-lzj/dsh-decision/tests/task-milestone
 */

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TaskEngine } from '../src/task/engine.ts'
import type { TaskConnector, WaitVerdict } from '../src/task/connector.ts'
import type { FlowNode } from '../src/flow/types.ts'
import type { WaitProgress, WaitStop } from '../src/task/record.ts'
import { outcomeKind, phaseName, waitOf, waitOn } from './support/phase.ts'

/** 会话 id：测试里固定，令牌就是 `session:s1`。 */
const SESSION = 's1'

/** 「等会话报里程碑」的节点：醒来时把载荷里的结果写成节点的说明与产出。 */
const waitNode: FlowNode = {
  type: 'hold',
  label: '等会话',
  group: 'action',
  async run(_spec, context) {
    // 只有「会话令牌」那次唤醒才算它报了完成；`human:` 是人点继续，回到等待。
    const token = typeof context.signal?.['token'] === 'string' ? context.signal['token'] : ''
    if (context.signal !== undefined && token.startsWith('session:')) {
      const result = typeof context.signal['result'] === 'string' ? context.signal['result'] : ''
      return {
        ok: true,
        detail: result === '' ? '会话报了完成' : `会话报：${result}`,
        ...(result === '' ? {} : { output: { result } }),
      }
    }
    return {
      ok: true,
      suspend: { on: 'event', token: `session:${SESSION}`, detail: `等会话 ${SESSION} 干完` },
    }
  },
}

/** 假探针的状态。 */
interface FakeState {
  readonly probed: string[]
  ready?: boolean
  stopped?: WaitStop
  progress?: WaitProgress
}

/** 一台认领 `session:` 令牌的假探针。 */
function connector(state: FakeState): TaskConnector {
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
    nodes: [waitNode],
    async probeWait(wait): Promise<WaitVerdict | undefined> {
      state.probed.push(wait.token)
      if (!wait.token.startsWith('session:')) return undefined
      return {
        ready: state.ready === true,
        ...(state.stopped === undefined ? {} : { stopped: state.stopped }),
        ...(state.progress === undefined ? {} : { progress: state.progress }),
      }
    },
    judge: {
      conditions: { get: () => undefined } as never,
      plan: () => ({ context: () => ({}), readBody: async () => '' }),
    } as never,
    vocabulary: { normalizeCondition: () => undefined, normalizeAction: () => undefined } as never,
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

/** 起一台引擎，跑到「等会话」。 */
async function boot(): Promise<{ engine: TaskEngine; state: FakeState }> {
  const home = mkdtempSync(join(tmpdir(), 'dsh-task-milestone-'))
  mkdirSync(join(home, 'events'), { recursive: true })
  writeFileSync(join(home, 'events', 'a.yml'), [
    'id: a',
    'trigger: fake:a',
    'connector: fake',
    'nodes:',
    '  - id: h',
    '    type: hold',
    '',
  ].join('\n'), 'utf8')
  const state: FakeState = { probed: [] }
  const engine = new TaskEngine({ home })
  engine.register(connector(state))
  await engine.start()
  await engine.emit({ type: 'fake.a', source: 'fake', payload: {} } as never)
  await engine.flush()
  return { engine, state }
}

describe('会话里程碑与停止（引擎层）', () => {
  it('探针说会话被手动停止：停在等待，转人工，不判失败', async () => {
    const { engine, state } = await boot()
    expect(phaseName(engine.view().tasks[0])).toBe('waiting')
    expect(waitOn(engine.view().tasks[0])).toBe('session')

    state.stopped = { reason: 'user', at: new Date(Date.now() + 1000).toISOString() }
    await engine.runDue()

    const task = engine.view().tasks[0]
    // 「停在等待」而不是「结束」：这正是这次要修的那句抱怨。
    expect(phaseName(task)).toBe('waiting')
    expect(waitOn(task)).toBe('human')
    expect(waitOf(task)?.stopped?.reason).toBe('user')
    expect(task?.nodes.some(node => node.detail.includes('被手动停止'))).toBe(true)
    // 停了就等人，不自动判超时：再扫一遍也不该收场。
    await engine.runDue()
    expect(phaseName(engine.view().tasks[0])).toBe('waiting')
    engine.stop()
  })

  it('探针只报进度：更新看板，等待与令牌都不动', async () => {
    const { engine, state } = await boot()
    state.progress = { status: 'working', detail: '已经读完工单', at: new Date().toISOString() }
    await engine.runDue()

    const task = engine.view().tasks[0]
    expect(phaseName(task)).toBe('waiting')
    expect(waitOn(task)).toBe('session')
    expect(waitOf(task)?.progress).toMatchObject({ status: 'working', detail: '已经读完工单' })
    engine.stop()
  })

  it('会话报完成：任务唤醒，结果交到节点手里', async () => {
    const { engine } = await boot()
    const ack = await engine.reportMilestone(SESSION, { status: 'done', result: '修好了', data: { pr: 7 } })
    expect(ack.ok).toBe(true)
    const task = engine.view().tasks[0]
    expect(outcomeKind(task)).toBe('succeeded')
    expect(task?.nodes.some(node => node.detail === '会话报：修好了')).toBe(true)
    // 那一格是「收到信号」在先、节点重跑在后。
    expect(task?.nodes.some(node => node.detail.startsWith('收到信号'))).toBe(true)
    engine.stop()
  })

  it('会话报 working：只记进度，不唤醒', async () => {
    const { engine } = await boot()
    const ack = await engine.reportMilestone(SESSION, { status: 'working', result: '第二轮读代码' })
    expect(ack.ok).toBe(true)
    const task = engine.view().tasks[0]
    expect(phaseName(task)).toBe('waiting')
    expect(waitOf(task)?.progress).toMatchObject({ status: 'working', detail: '第二轮读代码' })
    engine.stop()
  })

  it('会话说卡住了：转人工，不判失败', async () => {
    const { engine } = await boot()
    const ack = await engine.reportMilestone(SESSION, { status: 'blocked', result: '需要确认要不要删表' })
    expect(ack.ok).toBe(true)
    const task = engine.view().tasks[0]
    expect(phaseName(task)).toBe('waiting')
    expect(waitOn(task)).toBe('human')
    expect(task?.nodes.some(node => node.detail.includes('需要确认要不要删表'))).toBe(true)
    engine.stop()
  })

  it('没人等这条会话时如实说没人接，而不是替它造一个任务', async () => {
    const { engine } = await boot()
    const ack = await engine.reportMilestone('别人的会话', { status: 'done', result: '无关' })
    expect(ack.ok).toBe(false)
    expect(ack.message).toContain('没有任务在等')
    engine.stop()
  })

  it('转人工之后人点继续，等待回到会话上', async () => {
    const { engine, state } = await boot()
    state.stopped = { reason: 'user', at: new Date(Date.now() + 1000).toISOString() }
    await engine.runDue()
    const task = engine.view().tasks[0]
    expect(waitOn(task)).toBe('human')
    const token = waitOf(task)?.token ?? ''
    expect(token.startsWith('human:')).toBe(true)

    // 人点「继续」= 用人工等待的令牌放行：节点重跑一轮，再挂回会话等待。
    const roused = await engine.resume({ taskId: task?.id ?? '', token })
    expect(roused.ok).toBe(true)
    const after = engine.view().tasks[0]
    expect(phaseName(after)).toBe('waiting')
    expect(waitOn(after)).toBe('session')
    engine.stop()
  })
})
