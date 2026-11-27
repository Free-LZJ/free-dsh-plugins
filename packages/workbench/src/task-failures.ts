/**
 * 任务失败时喊一声。
 *
 * 「失败即停」之后，一条链停在半路就再也不会自己动了：没人点开看板，就没人知道会话
 * 没建起来、通知没发出去、归档没做。这条 watcher 补的就是这一声——引擎每次变化后看
 * 一遍快照，某条任务**这一轮**变成 `failed`，就借宿主的通知渠道投一条错误级通知
 * （通知中心留一条记录，桌面弹窗与提示音按渠道配置）。
 *
 * 两条刻意的克制：
 *
 * 1. **只喊整轮失败**。执行器不再把失败降级成 partial，所以 `failed` 干净地等于「这条
 *    链断了」；中途失败不会在这里再喊一次，也不会同一条链喊两声。
 * 2. **重启不补发旧账**。构建这一刻已经失败的任务全部记成基线——那些事人早就看到了，
 *    每次开 DSH 都弹一遍只会让人把通知关掉。同一轮里重复 bump 也只喊一次；重跑换一
 *    轮（新的 `runId`）再失败，才算新的一笔。
 *
 * @module @free-lzj/dsh-workbench/task-failures
 */

import type { Task, TaskNodeRecord, TaskState } from '@free-lzj/dsh-decision'
import type { WorkbenchNotice } from './protocol.ts'

/** 这条 watcher 要引擎给的三样东西。 */
export interface TaskFailureWatch {
  /**
   * 当前快照。
   *
   * 只在构建时读一次，用来把「重启前就失败了的」记成基线。所以它必须**在引擎
   * `start()` 之后**被调用，否则读到的是一份还没加载的空表，历史失败会被当成
   * 新发生的事补发一遍。
   */
  readonly view: () => TaskState
  /** 引擎每变一次就叫一声。 */
  readonly subscribe: (listener: (state: TaskState) => void) => () => void
  /** 投递一条通知（宿主的 `notify`）。它自己不会 reject，这里也不等它。 */
  readonly notify: (notice: WorkbenchNotice) => Promise<unknown>
}

/** 一条任务「失败过」的身份：重跑是新一轮，该再喊一次。 */
function failureKey(task: Task): string {
  return `${task.id}@${task.activeRunId ?? ''}`
}

/** 这一轮是不是以失败收场。 */
function isFailed(task: Task): boolean {
  return task.phase.phase === 'settled' && task.phase.outcome.kind === 'failed'
}

/** 这一格的记录算不算当前轮：没有 `runId` 的（触发器那一格）一律算。 */
function inRun(node: TaskNodeRecord, runId: string | undefined): boolean {
  return runId === undefined || node.runId === undefined || node.runId === runId
}

/**
 * 这一轮失败在哪一格。
 *
 * 从后往前找最后一个 `!ok` 的节点：失败即停之后，最后那一格就是断点。串行链上前面
 * 的格子也可能有失败（历史轮次留在同一条 `nodes` 里），所以只看当前轮。
 */
function failedNode(task: Task): TaskNodeRecord | undefined {
  for (let index = task.nodes.length - 1; index >= 0; index -= 1) {
    const node = task.nodes[index]
    if (node === undefined || node.ok || !inRun(node, task.activeRunId)) continue
    return node
  }
  return undefined
}

/** 当前轮最后一个会话节点：把通知挂到能点进去的地方。 */
function sessionOf(task: Task): string | undefined {
  for (let index = task.nodes.length - 1; index >= 0; index -= 1) {
    const node = task.nodes[index]
    if (node === undefined || node.sessionId === undefined || !inRun(node, task.activeRunId)) continue
    return node.sessionId
  }
  return undefined
}

/**
 * 把一次失败说成一条人能看懂的通知。
 *
 * 标题带上任务标题（看板上那张卡的名字），正文是断点那一行 `detail`——那是执行器
 * 写给人看的原话，比再翻译一遍准。内嵌会话时顺手挂上 `sessionId`，页面就能点到
 * 会话里去。
 * @param task - 失败的任务。
 * @returns 待投递的通知。
 */
export function failureNotice(task: Task): WorkbenchNotice {
  const detail = failedNode(task)?.detail ?? ''
  const sessionId = sessionOf(task)
  return {
    title: `任务失败：${task.title}`,
    body: detail === ''
      ? '链停在半路，后面的动作没有执行。去任务看板看看哪一步断了。'
      : `${detail}。链停在这一步，后面的动作没有执行。`,
    tone: 'error',
    source: task.connector,
    ...(sessionId === undefined ? {} : { sessionId }),
  }
}

/**
 * 盯住「这一轮失败了」，喊一次。
 *
 * 返回解绑函数（交给 `ctx.effect` 收尾）。同一轮只喊一次：先看基线，再看有没有正在
 * 投递的——引擎走一步 bump 一次，一条链收场前可能连着叫好几声。
 * @param options - 快照、变化信号与投递口。
 * @returns 停止观察。
 */
export function watchTaskFailures(options: TaskFailureWatch): () => void {
  /** 已经处理过的失败：基线里的旧账 + 喊过的。 */
  const seen = new Set<string>()
  /** 正在投递的，挡住同一轮的第二次 bump。 */
  const sending = new Set<string>()
  for (const task of options.view().tasks) {
    if (isFailed(task)) seen.add(failureKey(task))
  }
  const shout = (task: Task): void => {
    const key = failureKey(task)
    if (seen.has(key) || sending.has(key)) return
    sending.add(key)
    void options.notify(failureNotice(task)).then(
      () => {
        sending.delete(key)
        seen.add(key)
      },
      () => {
        // 投递没成：不记 seen，下次变化再试一次——宁可多喊一声，也别让它彻底没声。
        sending.delete(key)
      },
    )
  }
  return options.subscribe(state => {
    for (const task of state.tasks) {
      if (isFailed(task)) shout(task)
    }
  })
}
