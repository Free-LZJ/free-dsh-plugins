/**
 * 执行体台账：谁在工作台里跑起来、跑完了没有、归属于哪张图的哪个节点。
 *
 * 它是 Host 侧的唯一写入点。两个建会话的端口（`open_session` 工具与连接器动作）
 * 与 `llm` 动作都往这里记一行；界面只读。这样「侧边栏要不要藏这个会话」与
 * 「执行体页显示什么」回答的是同一份数据，不会各自算一套。
 *
 * 内存里有两份状态：行（历史，会被淘汰）与隐藏集合（现在的选择，独立落盘）。
 * 读盘时以集合为准校正行上的标记；写盘时先写行、后写集合，崩溃的窗口里宁可
 * 让会话「冒出来」，也不让它变成一个谁也点不到的黑洞。
 *
 * 写盘是合并的：一行刚建好、几毫秒后标题落定，是两次变化但只该写一次磁盘。
 *
 * @module @free-lzj/dsh-workbench/runs/ledger
 */

import { randomUUID } from 'node:crypto'
import {
  emptyHidden,
  hiddenFromRows,
  hiddenWith,
  hiddenWithout,
  mergeHidden,
  readHidden,
  writeHidden,
  type HiddenFile,
} from './hidden.ts'
import { planHiddenCleanup, planRunSettles, type RunLiveness } from './reconcile.ts'
import { readRuns, trimRuns, writeRuns } from './store.ts'
import {
  RUNS_LIMIT,
  type RunPatch,
  type RunRecord,
  type RunStart,
  type RunsFile,
} from './types.ts'

/** 台账的落盘与合并写策略。 */
export interface RunLedgerOptions {
  /** 宿主的 home 目录（`$DSH_HOME`）。 */
  readonly home: string
  /** 最多保留多少行（活跃行不计入）。 */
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
  private hidden: HiddenFile = emptyHidden()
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
      ...(start.hideWorkspace === true ? { hideWorkspace: true } : {}),
      origin: start.origin,
    }
    this.runs = trimRuns([entry, ...this.runs.filter((row) => row.id !== entry.id)], this.limit())
    if (entry.hidden === true && entry.sessionId !== undefined) {
      this.hidden = hiddenWith(this.hidden, entry.sessionId, entry.workspace, entry.hideWorkspace === true)
    }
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
      ...(patch.hideWorkspace === undefined ? {} : { hideWorkspace: patch.hideWorkspace }),
      updatedAt: new Date().toISOString(),
    }
    this.runs = [...this.runs.slice(0, index), next, ...this.runs.slice(index + 1)]
    if (patch.hidden !== undefined || patch.hideWorkspace !== undefined) this.hidden = this.reviseHidden(next)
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

  /** @returns 需要从侧边栏隐藏的会话 id（集合即权威，天然去重）。 */
  hiddenSessionIds(): readonly string[] {
    return this.hidden.sessions
  }

  /** @returns 需要从侧边栏整块隐藏的工作区 id。 */
  hiddenWorkspaceIds(): readonly string[] {
    return this.hidden.workspaces
  }

  /**
   * 按宿主现状把行落定，并清掉已经无从操作的隐藏条目。
   *
   * 由宿主侧定时调用（见插件入口），频率不高；一次调用里所有改动复用同一次
   * 合并写盘。
   * @param liveness - 宿主此刻的现状。
   * @param now - 当前时间（毫秒），测试可注入。
   * @returns 改动了几处。
   */
  reconcile(liveness: RunLiveness, now: number = Date.now()): number {
    let changed = 0
    for (const plan of planRunSettles(this.runs, liveness, { now })) {
      if (this.settle(plan.id, plan.patch) !== undefined) changed += 1
    }
    // 清会话时不动工作区条目：台账里已经没有这个会话的行（这正是它被清的前提），
    // 拿行判断「工作区还要不要藏」只会让它冒回侧边栏。工作区条目由 reviseHidden 管。
    for (const sessionId of planHiddenCleanup(this.runs, this.hidden, liveness).sessions) {
      this.hidden = hiddenWithout(this.hidden, sessionId, undefined, true)
      changed += 1
    }
    if (changed > 0) this.changed()
    return changed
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
    let file: RunsFile
    try {
      file = await readRuns(this.options.home)
    } catch (error) {
      this.options.warn?.(`读取执行体台账失败：${messageOf(error)}`)
      file = { version: 1, runs: [] }
    }
    // 读盘期间可能已经有新行进来（插件先建台账、再建会话）：内存里的更新，
    // 不能被读盘结果整体覆盖——那正是「刚拉起的会话重启后不见」的来源。
    this.runs = trimRuns(this.mergeRows(file.runs), this.limit())
    await this.loadHidden()
    // 集合是权威：行上的隐藏标记按它校正，界面与侧边栏才不会各说一套。
    this.runs = this.runs.map((row) => applyHidden(row, this.hidden))
    for (const listener of [...this.listeners]) listener()
  }

  /** 把读盘的行与读盘期间新记的行合起来，内存里的优先。 */
  private mergeRows(stored: readonly RunRecord[]): readonly RunRecord[] {
    if (this.runs.length === 0) return stored
    const ids = new Set(this.runs.map((row) => row.id))
    return [...this.runs, ...stored.filter((row) => !ids.has(row.id))]
  }

  private async loadHidden(): Promise<void> {
    const read = await readHidden(this.options.home)
    if (read.kind === 'ok') {
      this.hidden = mergeHidden(read.file, this.hidden)
      return
    }
    // 旧版本没有这个文件（或文件坏了）：先从行里把能救的救回来，再立刻落盘，
    // 下一次启动就以集合为准。
    this.hidden = mergeHidden(hiddenFromRows(this.runs), this.hidden)
    if (read.kind === 'broken') {
      this.options.warn?.(
        read.backup === undefined
          ? '执行体隐藏集合损坏，已按台账重建；原文件改名失败，下次写盘会覆盖它'
          : `执行体隐藏集合损坏，已按台账重建（原文件备份为 ${read.backup}）`,
      )
    }
    this.schedule()
  }

  /** 行上的显示状态变了：把集合改成行现在说的样子。 */
  private reviseHidden(row: RunRecord): HiddenFile {
    if (row.sessionId === undefined) return this.hidden
    if (row.hidden === true) return hiddenWith(this.hidden, row.sessionId, row.workspace, row.hideWorkspace === true)
    // 放回这个会话时，只有在同一工作区里已经没有任何一行要求整块隐藏它，
    // 才把工作区也放回——否则「放回一个会话」会顺手把整个工作区露出来。
    const stillPinned = this.runs.some(
      (other) => other.id !== row.id && other.workspace !== undefined && other.workspace === row.workspace && other.hidden === true && other.hideWorkspace === true,
    )
    return hiddenWithout(this.hidden, row.sessionId, row.workspace, stillPinned)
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
    const runs = this.runs
    const hidden = this.hidden
    this.writing = (async () => {
      // 先写行、后写集合：崩在两者之间时，会话会「冒出来」而不是变成一个
      // 谁也看不见、也点不到的黑洞。
      await writeRuns(this.options.home, { version: 1, runs })
      await writeHidden(this.options.home, hidden)
    })()
      .catch((error: unknown) => {
        this.options.warn?.(`写入执行体台账失败：${messageOf(error)}`)
      })
      .finally(() => {
        this.writing = undefined
      })
    await this.writing
  }
}

/** 把集合里的事实盖回行上；两边一致时原样返回，免得无谓地重建对象。 */
function applyHidden(row: RunRecord, hidden: HiddenFile): RunRecord {
  if (row.sessionId === undefined) return row
  const wanted = hidden.sessions.includes(row.sessionId)
  const workspaceHidden = wanted && row.workspace !== undefined && hidden.workspaces.includes(row.workspace)
  if (wanted === (row.hidden === true) && workspaceHidden === (row.hideWorkspace === true)) return row
  return { ...row, hidden: wanted, hideWorkspace: workspaceHidden }
}

/** 把未知错误变成一行文案。 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
