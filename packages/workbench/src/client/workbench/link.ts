/**
 * The page's link to the board.
 *
 * 两条腿：一条 SSE 信号线（任务引擎一动就重读，页面当场看见走到哪一步），
 * 一条两秒轮询兜底（信号线断了、或部署里没有它，看板照旧会自己前进）。
 * 写操作成功后立刻重读一次，点击永远不等到下一次轮询才变样。
 *
 * @module @free-lzj/dsh-workbench/client/workbench/link
 */

import { MUTATION_HEADER } from '../link.ts'
import { WORKBENCH_ACTION_PATH, WORKBENCH_EVENTS_PATH, WORKBENCH_STATE_PATH } from '../../paths.ts'
import type { WorkbenchState } from '../../protocol.ts'

/** How often the page re-reads the board while it is open. */
const POLL_MS = 2000

/** What the page can do with the board. */
export class WorkbenchLink {
  private snapshot: WorkbenchState | undefined
  private readonly listeners = new Set<() => void>()
  private timer: ReturnType<typeof setInterval> | undefined
  /** 引擎的变化信号；断线由浏览器自己重连，页面不必管。 */
  private stream: EventSource | undefined
  private disposed = false

  /** Last snapshot the Host sent, or undefined before the first answer. */
  getSnapshot(): WorkbenchState | undefined {
    return this.snapshot
  }

  /** @param fn - invalidation callback. @returns the unsubscribe function. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  /** Start the stream and the fallback poll (idempotent). */
  open(): void {
    if (this.timer !== undefined) return
    void this.refresh()
    // 测试环境与极老的浏览器没有 EventSource：轮询还在，页面照样会动。
    if (typeof EventSource !== 'undefined') {
      this.stream = new EventSource(WORKBENCH_EVENTS_PATH)
      this.stream.addEventListener('tasks', () => { void this.refresh() })
    }
    this.timer = setInterval(() => {
      void this.refresh()
    }, POLL_MS)
    this.timer.unref?.()
  }

  /** Stop the stream, the poll, and drop the readers (the plugin's unload). */
  dispose(): void {
    this.disposed = true
    this.stream?.close()
    this.stream = undefined
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    this.listeners.clear()
  }

  /**
   * Read the snapshot once.
   *
   * Asks for a revision-stamped answer: an unchanged board costs a few dozen
   * bytes and does not repaint. A hidden tab does not poll at all — the timer is
   * for a page someone is looking at, and coming back triggers one read.
   */
  async refresh(): Promise<void> {
    if (this.disposed) return
    if (typeof document !== 'undefined' && document.hidden === true) return
    const since = this.snapshot?.revision
    const query = since === undefined ? '' : `?since=${String(since)}`
    try {
      const response = await fetch(`${WORKBENCH_STATE_PATH}${query}`, { cache: 'no-store' })
      if (!response.ok) return
      const answer = await response.json() as WorkbenchState | { unchanged: true; revision: number }
      if ('unchanged' in answer) {
        // Nothing moved: keep the snapshot object, so no reader re-renders.
        return
      }
      this.snapshot = answer
      this.publish()
    } catch {
      // Offline or restarting: the next poll covers it.
    }
  }

  /**
   * Run one board action, then refresh so the click repaints at once.
   * @param body - the action body.
   * @returns whether the Host accepted it.
   */
  async act(body: Record<string, unknown>): Promise<boolean> {
    const answer = await this.post(WORKBENCH_ACTION_PATH, body)
    if (answer.ok === true) void this.refresh()
    return answer.ok === true
  }

  /**
   * Rerun a failed task.
   *
   * Not {@link act}: a refusal here has a reason worth showing (「这条没有失败」),
   * and `act` throws the body away.
   * @param taskId - the task to run again.
   * @returns whether it ran, and why not.
   */
  async retry(taskId: string): Promise<{ readonly ok: boolean; readonly message?: string }> {
    const answer = await this.post(WORKBENCH_ACTION_PATH, { action: 'retry', taskId })
    const ok = answer.ok === true
    if (ok) void this.refresh()
    return typeof answer['message'] === 'string' ? { ok, message: answer['message'] } : { ok }
  }

  /** Post one JSON body with the page-only header. */
  private async post(path: string, body: unknown): Promise<Record<string, unknown>> {
    try {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [MUTATION_HEADER]: '1' },
        body: JSON.stringify(body),
      })
      const parsed = await response.json().catch(() => ({})) as Record<string, unknown>
      return { ...parsed, ok: response.ok && parsed.ok !== false }
    } catch {
      return { ok: false, error: 'board unreachable' }
    }
  }

  /** Notify the readers. */
  private publish(): void {
    for (const listener of [...this.listeners]) listener()
  }
}
