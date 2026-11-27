/**
 * 「失败即停」之后的那一声喊：谁该被通知、喊几次、旧账补不补。
 *
 * 这里驱动的是真 watcher，引擎换成一台只发快照与变化信号的假货——要钉的是**判定
 * 口径**（哪一轮算新的失败、同一轮不重复喊、重启前的失败当基线），投递本身由
 * `notify.spec.ts` 管。
 *
 * @module @free-lzj/dsh-workbench/tests/task-failures
 */

import { describe, expect, it } from 'vitest'
import type { RunPhase, Task, TaskNodeRecord, TaskState } from '@free-lzj/dsh-decision'
import type { WorkbenchNotice } from '../src/protocol.ts'
import { failureNotice, watchTaskFailures } from '../src/task-failures.ts'

/** 一格记录，只写这条用例关心的字段。 */
function step(patch: {
  ok?: boolean
  detail?: string
  kind?: string
  sessionId?: string
  runId?: string
}): TaskNodeRecord {
  return {
    id: `n${String(Math.random()).slice(2, 6)}`,
    kind: patch.kind ?? 'notify',
    at: '2026-11-23T09:00:00.000Z',
    ok: patch.ok ?? true,
    detail: patch.detail ?? '',
    ...(patch.sessionId === undefined ? {} : { sessionId: patch.sessionId }),
    ...(patch.runId === undefined ? {} : { runId: patch.runId }),
  }
}

/** 旧名字到新相位的映射：用例仍在说「这条跑没跑成」，这里翻译成一轮的处境。 */
function phaseOf(status: 'running' | 'failed' | 'done'): RunPhase {
  const startedAt = '2026-11-23T09:00:00.000Z'
  if (status === 'running') return { phase: 'running', startedAt }
  const at = '2026-11-23T09:00:10.000Z'
  if (status === 'failed') {
    return {
      phase: 'settled',
      at,
      outcome: { kind: 'failed', failure: { kind: 'internal', node: 'notify', message: '失败' } },
    }
  }
  return { phase: 'settled', at, outcome: { kind: 'succeeded' } }
}

/** 一条任务。 */
function task(patch: {
  id?: string
  title?: string
  status?: 'running' | 'failed' | 'done'
  runId?: string
  nodes?: readonly TaskNodeRecord[]
}): Task {
  return {
    id: patch.id ?? 't1',
    connector: 'mail',
    triggerId: 'mail:new',
    key: 'k1',
    title: patch.title ?? '一封信',
    at: '2026-11-23T09:00:00.000Z',
    updatedAt: '2026-11-23T09:00:10.000Z',
    phase: phaseOf(patch.status ?? 'running'),
    handling: { kind: 'unseen' },
    nodes: patch.nodes ?? [],
    event: { type: 'mail.received', source: 'mail', payload: {} },
    vars: {},
    ...(patch.runId === undefined ? {} : { activeRunId: patch.runId }),
  }
}

/** 一台只发快照与变化信号的假引擎。 */
function engine(initial: readonly Task[]) {
  let tasks = initial
  const listeners = new Set<(state: TaskState) => void>()
  const snapshot = (): TaskState => ({ tasks, connectors: [], revision: 0 })
  return {
    view: snapshot,
    subscribe: (listener: (state: TaskState) => void): (() => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /** 换一批任务，并像引擎那样 bump 一次。 */
    bump: (next: readonly Task[]): void => {
      tasks = next
      const state = snapshot()
      for (const listener of [...listeners]) listener(state)
    },
  }
}

/** 记下被投递了什么。 */
function recorder() {
  const sent: WorkbenchNotice[] = []
  return {
    sent,
    notify: async (notice: WorkbenchNotice): Promise<WorkbenchNotice> => {
      sent.push(notice)
      return notice
    },
  }
}

/** 让 notify 的 promise 落定（watcher 是即发即忘的）。 */
async function flush(): Promise<void> {
  await new Promise<void>(resolve => { setTimeout(resolve, 0) })
}

describe('失败喊一声', () => {
  it('一条任务这一轮失败，就投一条错误级通知，正文是断点那句话', async () => {
    const fake = engine([task({ status: 'running', runId: 'r1' })])
    const sink = recorder()
    watchTaskFailures({ view: fake.view, subscribe: fake.subscribe, notify: sink.notify })

    fake.bump([task({
      status: 'failed',
      runId: 'r1',
      nodes: [step({ ok: true, runId: 'r1' }), step({ ok: false, runId: 'r1', detail: '会话没建起来' })],
    })])
    await flush()

    expect(sink.sent).toHaveLength(1)
    const notice = sink.sent[0]
    expect(notice?.tone).toBe('error')
    expect(notice?.title).toBe('任务失败：一封信')
    expect(notice?.body).toContain('会话没建起来')
    expect(notice?.source).toBe('mail')
  })

  it('同一轮连着变化只喊一次', async () => {
    const fake = engine([task({ status: 'running', runId: 'r1' })])
    const sink = recorder()
    watchTaskFailures({ view: fake.view, subscribe: fake.subscribe, notify: sink.notify })

    const failed = task({ status: 'failed', runId: 'r1', nodes: [step({ ok: false, runId: 'r1', detail: '炸了' })] })
    fake.bump([failed])
    await flush()
    fake.bump([failed])
    fake.bump([failed])
    await flush()

    expect(sink.sent).toHaveLength(1)
  })

  it('重跑换一轮再失败，是新的账，再喊一次', async () => {
    const fake = engine([task({ status: 'running', runId: 'r1' })])
    const sink = recorder()
    watchTaskFailures({ view: fake.view, subscribe: fake.subscribe, notify: sink.notify })

    fake.bump([task({ status: 'failed', runId: 'r1' })])
    await flush()
    fake.bump([task({ status: 'failed', runId: 'r2' })])
    await flush()

    expect(sink.sent).toHaveLength(2)
  })

  it('重启前就失败的任务算旧账，不补发', async () => {
    const old = task({ status: 'failed', runId: 'r0' })
    const fake = engine([old])
    const sink = recorder()
    watchTaskFailures({ view: fake.view, subscribe: fake.subscribe, notify: sink.notify })

    // 加载完成后的第一次变化：还是那笔旧账（人早就看到了）。
    fake.bump([old])
    await flush()

    expect(sink.sent).toHaveLength(0)
  })

  it('跑成功不喊', async () => {
    const fake = engine([task({ status: 'running', runId: 'r1' })])
    const sink = recorder()
    watchTaskFailures({ view: fake.view, subscribe: fake.subscribe, notify: sink.notify })

    fake.bump([task({ status: 'done', runId: 'r1', nodes: [step({ ok: true, runId: 'r1' })] })])
    await flush()

    expect(sink.sent).toHaveLength(0)
  })

  it('解绑之后不再喊', async () => {
    const fake = engine([task({ status: 'running', runId: 'r1' })])
    const sink = recorder()
    const stop = watchTaskFailures({ view: fake.view, subscribe: fake.subscribe, notify: sink.notify })
    stop()

    fake.bump([task({ status: 'failed', runId: 'r1' })])
    await flush()

    expect(sink.sent).toHaveLength(0)
  })
})

describe('通知说什么', () => {
  it('挂上当前轮的会话，页面能点进去', () => {
    const notice = failureNotice(task({
      status: 'failed',
      runId: 'r1',
      nodes: [
        step({ ok: true, runId: 'r1', sessionId: 'sess-1' }),
        step({ ok: false, runId: 'r1', detail: '等会话超时' }),
      ],
    }))
    expect(notice.sessionId).toBe('sess-1')
  })

  it('只看当前轮：上一轮的失败不算这次断点', () => {
    const notice = failureNotice(task({
      status: 'failed',
      runId: 'r2',
      nodes: [
        step({ ok: false, runId: 'r1', detail: '上一轮的事' }),
        step({ ok: false, runId: 'r2' }),
      ],
    }))
    expect(notice.body).not.toContain('上一轮的事')
  })

  it('断点没留下原话时，说一句人能照着做的话', () => {
    const notice = failureNotice(task({ status: 'failed', runId: 'r1', nodes: [step({ ok: false, runId: 'r1' })] }))
    expect(notice.body).toContain('后面的动作没有执行')
  })
})
