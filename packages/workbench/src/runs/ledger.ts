/**
 * 执行体台账：谁在工作台里跑起来、跑完了没有、归属于哪张图的哪个节点。
 *
 * 它是 Host 侧的唯一写入点。两个建会话的端口（`open_session` 工具与连接器动作）
 * 与 `llm` 动作都往这里记一行；界面只读。这样「侧边栏要不要藏这个会话」与
 * 「执行体页显示什么」回答的是同一份数据，不会各自算一套。
 *
 * 写盘是合并的：一行刚建好、几毫秒后标题落定，是两次变化但只该写一次磁盘。
 *
 * @module @free-lzj/dsh-workbench/runs/ledger
 */

import { randomUUID } from 'node:crypto'
import { readRuns, trimRuns, writeRuns } from './store.ts'
import { RUNS_LIMIT, type RunKind, type RunOrigin, type RunRecord, type RunState } from './types.ts'

/** 一行刚发起时调用方提供的部分。 */
export interface RunStart {
  readonly kind: RunKind
  readonly title: string
  readonly state?: RunState
  readonly sessionId?: string
  readonly workspace?: string
  readonly cwd?: string
  readonly model?: string
  readonly detail?: string
  readonly hidden?: boolean
  readonly origin: RunOrigin
}

/** 一行落定时要写回的字段。 */
export interface RunPatch {
  readonly state?: RunState
  readonly title?: string
  readonly detail?: string
  readonly failure?: string
  readonly sessionId?: string
  readonly workspace?: string
  readonly hidden?: boolean
}

/** 台账的落盘与合并写策略。 */
export interface RunLedgerOptions {
  /** 宿主的 home 目录（`$DSH_HOME`）。 */
  readonly home: string
  /** 最多保留多少行。 */
  readonly limit?: number
  /** 写盘失败时的告警出口；默认静默（台账坏了不该拖垮工作台）。 */
  readonly warn?: (line: string) => void
  /** 合并写盘的等待窗口（毫秒）。 */
  readonly debounceMs?: number
}

/**
 * 执行体台账。
 *
 * 内存里始终是最新的一份，磁盘只是它的持久化副本；读盘失败等于从空台账开始，
 * 而不是让工作台起不来。
 */
export class RunLedger {
  private runs: readonly RunRecord[] = []
  private readonly loaded: Promise<void>
  private timer: ReturnType<typeof setTimeout> | undefined
  private writing: Promise<void> | undefined
  private readonly listeners = new Set<() => void>()

  /**
   * @param options - 落盘位置与写策略。
   */
  constructor(private readonly options: RunLedgerOptions) {
    this.loaded = this.load()
  }

  /** 等首次读盘完成；测试与首次渲染用。 */
  ready(): Promise<void> {
    return this.loaded
  }

  /** @returns 当前台账，最新在前。 */
  list(): readonly RunRecord[] {
    return this.runs
  }

  /**
   * 订阅台账变化。
   * @param listener - 变化后调用。
   * @returns 退订函数。
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * 记一行。
   * @param start - 发起方的描述。
   * @returns 记下的那一行。
   */
  record(start: RunStart): RunRecord {
    const now = new Date().toISOString()
    const entry: RunRecord = {
      id: randomUUID(),
      kind: start.kind,
      title: start.title,
      state: start.state ?? 'running',
      at: now,
      updatedAt: now,
      ...(start.sessionId === undefined ? {} : { sessionId: start.sessionId }),
      ...(start.workspace === undefined ? {} : { workspace: start.workspace }),
      ...(start.cwd === undefined ? {} : { cwd: start.cwd }),
      ...(start.model === undefined ? {} : { model: start.model }),
      ...(start.detail === undefined ? {} : { detail: start.detail }),
      ...(start.hidden === true ? { hidden: true } : {}),
      origin: start.origin,
    }
    this.runs = trimRuns([entry, ...this.runs.filter((row) => row.id !== entry.id)], this.limit())
    this.changed()
    return entry
  }

  /**
   * 改一行的落定状态。
   * @param id - 行 id。
   * @param patch - 要改的字段。
   * @returns 改后的行；行不存在时为 undefined。
   */
  settle(id: string, patch: RunPatch): RunRecord | undefined {
    const index = this.runs.findIndex((row) => row.id === id)
    if (index < 0) return undefined
    const current = this.runs[index]!
    const next: RunRecord = {
      ...current,
      ...(patch.state === undefined ? {} : { state: patch.state }),
      ...(patch.title === undefined || patch.title === '' ? {} : { title: patch.title }),
      ...(patch.detail === undefined ? {} : { detail: patch.detail }),
      ...(patch.failure === undefined ? {} : { failure: patch.failure }),
      ...(patch.sessionId === undefined ? {} : { sessionId: patch.sessionId }),
      ...(patch.workspace === undefined ? {} : { workspace: patch.workspace }),
      ...(patch.hidden === undefined ? {} : { hidden: patch.hidden }),
      updatedAt: new Date().toISOString(),
    }
    this.runs = [...this.runs.slice(0, index), next, ...this.runs.slice(index + 1)]
    this.changed()
    return next
  }

  /**
   * 按会话 id 找最近一行。
   * @param sessionId - 会话 id。
   * @returns 那一行，或 undefined。
   */
  bySession(sessionId: string): RunRecord | undefined {
    return this.runs.find((row) => row.sessionId === sessionId)
  }

  /** @returns 需要从侧边栏隐藏的会话 id。 */
  hiddenSessionIds(): readonly string[] {
    return this.runs.filter((row) => row.hidden === true && row.sessionId !== undefined).map((row) => row.sessionId!)
  }

  /** @returns 需要从侧边栏隐藏的工作区 id。 */
  hiddenWorkspaceIds(): readonly string[] {
    return this.runs.filter((row) => row.workspace !== undefined && row.hidden === true).map((row) => row.workspace!)
  }

  /**
   * 立刻把待写的改动落盘。
   *
   * 卸载路径用它：定时器被清掉之前，最后一行不能只活在内存里。
   */
  async flush(): Promise<void> {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    await this.writing
    await this.write()
  }

  private limit(): number {
    return this.options.limit ?? RUNS_LIMIT
  }

  private async load(): Promise<void> {
    try {
      const file = await readRuns(this.options.home)
      this.runs = trimRuns(file.runs, this.limit())
    } catch (error) {
      this.options.warn?.(`读取执行体台账失败：${error instanceof Error ? error.message : String(error)}`)
      this.runs = []
    }
    for (const listener of [...this.listeners]) listener()
  }

  private changed(): void {
    for (const listener of [...this.listeners]) listener()
    this.schedule()
  }

  private schedule(): void {
    if (this.timer !== undefined) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.write()
    }, this.options.debounceMs ?? 200)
    ;(this.timer as { unref?: () => void } | undefined)?.unref?.()
  }

  private async write(): Promise<void> {
    if (this.writing !== undefined) await this.writing
    const snapshot = this.runs
    this.writing = writeRuns(this.options.home, { version: 1, runs: snapshot })
      .catch((error: unknown) => {
        this.options.warn?.(`写入执行体台账失败：${error instanceof Error ? error.message : String(error)}`)
      })
      .finally(() => {
        this.writing = undefined
      })
    await this.writing
  }
}
