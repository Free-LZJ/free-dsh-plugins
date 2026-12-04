/**
 * The workbench's Host half: the service every other plugin talks to.
 *
 * One class owns the things a home surface cannot keep in a browser tab — the
 * notices, the channel set, and the two preferences that must survive a reload —
 * because they share a single revision: a list that changed without the notice
 * list knowing is a list that renders twice.
 *
 * Two rules shape the file.
 *
 * 1. **`notify()` is `await`-able and never rejects.** A plugin handing over a
 *    notice cannot fail because a channel is unavailable; the notice is stored
 *    first, then each enabled channel is given its chance, and a channel that
 *    throws only loses its own delivery.
 * 2. **Channels are strategies, not switches.** The dispatcher walks whatever
 *    the registry holds and consults `plan()`; the *set* of channels is an
 *    implementation detail registered at mount time, and the *enabled* subset is
 *    configuration. Adding a fourth way to tell the user touches neither the
 *    dispatcher nor this class.
 *
 * The panel list is deliberately absent: a panel is declared by its own plugin's
 * browser half, so only the browser can render it. What the Host keeps about
 * panels is one id list — pinned — and nothing else.
 *
 * @module @free-lzj/dsh-workbench/workbench-host
 */

import { randomUUID } from 'node:crypto'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { TaskEngine } from '@free-lzj/dsh-decision'
import { PresenceGate } from './builtin-channels.ts'
import { ChannelRegistry, type NoticeDelivery } from './channels.ts'
import type {
  ChannelInfo, WorkbenchLayout, WorkbenchLogEntry, WorkbenchNotice, WorkbenchNoticeRecord, WorkbenchHostState, WorkbenchView,
  NoticeTone, RunningSession,
} from './protocol.ts'
import { emptyPrefs, readPrefs, readRecords, writePrefs, writeRecords, type WorkbenchPrefs, type WorkbenchRecords } from './store.ts'
import type { WorkbenchSessionPort } from './workbench/session-port.ts'
import type { RunLedger } from './runs/ledger.ts'

/** The most notices kept for one browser session. */
export const NOTICE_LIMIT = 50

/**
 * How many automation log entries are kept.
 *
 * Small on purpose: the log answers "what has it been doing lately", and past a hundred
 * lines nobody reads it. It is not an audit trail — that lives in the plugin that did
 * the work (the mail plugin keeps its own run history).
 */
export const LOG_LIMIT = 100

/** The view a profile that never navigated opens on. */
export const DEFAULT_VIEW: WorkbenchView = 'board'

/**
 * What a plugin does when the user picks one of its item's actions.
 *
 * The workbench deliberately knows nothing about what an action means: it hands the
 * item and the action id back to whoever raised it. A handler that throws loses only
 * its own click — the item stays in the queue with the reason attached.
 */
export type NoticeActionHandler = (item: WorkbenchNoticeRecord, actionId: string) => Promise<void> | void

/** The answer to one click or dismissal. */
export interface ItemResult {
  readonly ok: boolean
  readonly message?: string
}

/** One event pushed to every open workbench. */
export type WorkbenchEvent =
  | { readonly type: 'state'; readonly state: WorkbenchHostState }
  | { readonly type: 'notice'; readonly notice: WorkbenchNoticeRecord; readonly delivered: readonly string[] }

/** Everything the service needs from its owner, injected so tests can drive it without files. */
export interface WorkbenchHostOptions {
  /** The harness home directory the preferences document lives below. */
  readonly homeDir: string
  /** Which channel ids the saved configuration switches on. */
  readonly channels: () => readonly string[]
  /** The saved view preference. */
  readonly layout: () => WorkbenchLayout
  /**
   * Read the sessions working right now, or undefined when this deployment has no
   * session service.
   *
   * Optional by design: the workbench is useful without it, and a deployment that
   * cannot answer simply shows no running work rather than failing to open.
   */
  readonly runningSessions?: () => Promise<readonly RunningSession[]>
  /** How often to refresh {@link runningSessions}. Defaults to 5s. */
  readonly runningRefreshMs?: number
  /**
   * The rule engine this workbench holds.
   *
   * Optional only so a spec can build the service without one; the plugin's own
   * mount always passes it. A connector (mail, Jira, …) probes `ctx.workbench.tasks`
   * and registers its vocabulary there, which is what makes the rule state live
   * in exactly one place.
   */
  readonly tasks?: TaskEngine
}

/** Normalize a caller-supplied tone, defaulting to `info`. */
function toneOf(value: NoticeTone | undefined): NoticeTone {
  return value === 'success' || value === 'warn' || value === 'error' ? value : 'info'
}

/**
 * Whether two running-session lists are the same picture.
 *
 * Compared field by field so a poll that changed nothing does not bump the revision —
 * the page's poll would otherwise re-render the whole list every five seconds.
 * @param left - the previous list.
 * @param right - the candidate list.
 * @returns true when nothing a reader can see changed.
 */
function sameRunning(left: readonly RunningSession[], right: readonly RunningSession[]): boolean {
  if (left.length !== right.length) return false
  return left.every((row, index) => {
    const other = right[index]
    return other !== undefined && row.sessionId === other.sessionId && row.title === other.title && row.cwd === other.cwd
  })
}

/**
 * The `ctx.workbench` service.
 *
 * Plugins reach it as `ctx.workbench` by declaring it in their `inject` and hand it
 * a notice; the browser half reaches the same service through
 * `workbenchService` from `@free-lzj/dsh-workbench-contract` for the two preferences.
 */
export class WorkbenchHost extends Service {
  private readonly registry = new ChannelRegistry()
  private readonly listeners = new Set<(event: WorkbenchEvent) => void>()
  private readonly notices: WorkbenchNoticeRecord[] = []
  /**
   * Who handles a click, by the kind of item clicked.
   *
   * Kept here rather than on each record: a handler is owned by the plugin that
   * registered it and dies with that plugin's fiber, while the record outlives it in
   * the queue. An item whose kind has no handler is still shown — it just cannot be
   * acted on any more, which is the honest thing to render after a plugin unloads.
   */
  private readonly actionHandlers = new Map<string, NoticeActionHandler>()
  /** Browsers currently streaming events; the channels that need a page consult it. */
  readonly presence = new PresenceGate()
  private prefs: WorkbenchPrefs = emptyPrefs()
  /**
   * Loader 配置行给的布局默认值。
   *
   * 与 {@link layout} 分开：这一份只在用户没点过布局时起作用，配置行改了就跟着变
   * （见 {@link applyConfig}），而用户点过之后以偏好为准。
   */
  private configLayout: WorkbenchLayout
  /** 当前生效的布局：偏好里有就用偏好，没有就用配置行的默认值。 */
  private layout: WorkbenchLayout
  private revision = 0
  /**
   * The session capability connectors may use.
   *
   * Exposed on the service so a connector never implements its own host port:
   * the workbench owns "how this host creates a session", the connector owns the
   * prompt and the workspace.
   */
  private sessionPort: WorkbenchSessionPort | undefined
  /**
   * Settles once the saved preferences were read (or found absent).
   *
   * Published because the read is asynchronous while the first request is not:
   * a caller that cares about showing the user's own pins on the very first
   * paint awaits this, and a spec gets a deterministic moment instead of a race.
   * Every writer awaits it too — a click that landed before the read must merge
   * onto what the file said, not overwrite it with a half-empty document.
   */
  readonly ready: Promise<void>
  /**
   * The sessions last seen working.
   *
   * Cached rather than fetched per read because `state()` is synchronous and the whole
   * page polls it: an async read per poll would make the route's latency depend on the
   * session service, and a slow one would stall the notice list with it.
   */
  private running: readonly RunningSession[] = []
  private runningTimer: NodeJS.Timeout | undefined
  /** 执行体台账；没接上时页面只显示 unning。 */
  private runLedger: RunLedger | undefined
  private runsUnsubscribe: (() => void) | undefined
  /** 下一次「snooze 到点」的唤醒；到点把条目放回队列。 */
  private snoozeTimer: NodeJS.Timeout | undefined
  /** 自动化日志，最新在前，长度封顶 {@link LOG_LIMIT}。 */
  private readonly logEntries: WorkbenchLogEntry[] = []
  /**
   * 串行化的记录写入。
   *
   * 一次只落一个快照，且按发起顺序：两封邮件同时到达时，后一个快照必须覆盖前一个
   * （它包含前一个里的条目），否则重启读回来的是一份缺了几条的旧文档。
   */
  private writing: Promise<void> = Promise.resolve()
  /**
   * 串行化的偏好写入。
   *
   * 每一项都在 `ready` 之后读取最新偏好、写盘、再提交内存状态：并发点击不能各自
   * 基于旧快照覆盖对方，写失败也不能留下「界面说保存了、磁盘没有」的半成品。
   */
  private preferenceWriting: Promise<void> = Promise.resolve()
  /** 已经告警过的未知渠道；页面轮询状态时不必每帧重复喊。 */
  private readonly warnedChannels = new Set<string>()
  /**
   * 规则引擎：事件流、任务链、任务记录与撤销都归它。
   *
   * 连接器（邮件…）通过 `ctx.workbench.tasks` 把自己的词表注册进来；没有连接器
   * 时它仍然在，只是规则页会说「还没有连接器提供规则」。
   */
  readonly tasks: TaskEngine | undefined

  /**
   * @param ctx - the providing plugin's context (the service unloads with it).
   * @param options - the filesystem location and the live configuration readers.
   */
  constructor(ctx: Context, private readonly options: WorkbenchHostOptions) {
    super(ctx, 'workbench')
    this.configLayout = options.layout()
    this.layout = this.configLayout
    this.tasks = options.tasks
    // 偏好与记录一起读：重启后的第一次 `state()` 就该是完整的那一屏，而不是先
    // 显示空队列、再被异步读回来的条目替换一次。
    this.ready = Promise.all([readPrefs(options.homeDir), readRecords(options.homeDir)]).then(([saved, records]) => {
      this.prefs = saved
      // 布局可能在读盘之前就点过：那时用的还是配置行的默认值，读回来才是用户的。
      this.layout = saved.layout ?? this.configLayout
      this.restore(records)
      this.bump()
    })
    this.watchRunning()
    // 两个定时器都为了「首页数字」而存在，随服务一起卸载，别留在已经死掉的服务上打转。
    // 返回值是还在飞的记录/偏好写：卸载（重启）时等它落地，最后一条改动不该因为退出而丢。
    this.ctx.effect(() => () => {
      if (this.runningTimer !== undefined) clearInterval(this.runningTimer)
      if (this.snoozeTimer !== undefined) clearTimeout(this.snoozeTimer)
      this.runsUnsubscribe?.()
      return Promise.all([this.writing, this.preferenceWriting]).then(() => undefined)
    }, 'workbench: stop the running and snooze timers')
  }

  /**
   * 定期刷新「正在跑的会话」。
   *
   * 定时器 `unref` 掉：一个只为了刷首页数字的循环不该把宿主进程按住在那里。
   */
  private watchRunning(): void {
    const read = this.options.runningSessions
    if (read === undefined) return
    const tick = async (): Promise<void> => {
      try {
        const next = await read()
        if (sameRunning(this.running, next)) return
        this.running = next
        this.bump()
      } catch (error: unknown) {
        // 会话服务读不到不是工作台的故障：首页少一块，其他照常。
        this.ctx.logger.warn(`workbench: reading running sessions failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    void tick()
    this.runningTimer = setInterval(() => { void tick() }, this.options.runningRefreshMs ?? 5_000)
    this.runningTimer.unref?.()
  }

  /** The channels this package implements, before configuration. */
  get channels(): ChannelRegistry {
    return this.registry
  }

  /**
   * Register the handler for one kind of item.
   *
   * A kind is a namespace the raiser owns (`mailflow`, `tasks`, …). Registering twice
   * replaces: a plugin that reloads must not end up with two handlers racing.
   * @param kind - the kind this handler answers.
   * @param handler - what to do when the user picks an action.
   * @returns the disposer that removes it.
   */
  onAction(kind: string, handler: NoticeActionHandler): () => void {
    this.actionHandlers.set(kind, handler)
    return () => {
      if (this.actionHandlers.get(kind) === handler) this.actionHandlers.delete(kind)
    }
  }

  /**
   * Hand a notice to the workbench.
   *
   * Stores it, then offers it to every enabled channel in registration order.
   * Never rejects: a channel's failure is logged and reported as "not delivered
   * by that channel", and the notice stays in the centre regardless.
   * @param notice - what to tell the user.
   * @returns the stored record.
   */
  async notify(notice: WorkbenchNotice): Promise<WorkbenchNoticeRecord> {
    return await this.raise(notice)
  }

  /**
   * Hand an **item** to the workbench: a notice that may carry actions.
   *
   * This is `notify` plus the two things a work desk needs — an identity to act on
   * later, and a state to track. A bare notice is the same call with no `actions`,
   * which is why the two share one store and one event.
   * @param notice - what to tell the user, and what they can do about it.
   * @returns the stored record.
   */
  async raise(notice: WorkbenchNotice): Promise<WorkbenchNoticeRecord> {
    const title = typeof notice?.title === 'string' ? notice.title.trim() : ''
    if (title === '') throw new TypeError('workbench.notify: a notice needs a non-empty title')
    const envelope: NoticeDelivery = {
      id: randomUUID(),
      title,
      ...(notice.body === undefined ? {} : { body: notice.body }),
      tone: toneOf(notice.tone),
      ...(notice.source === undefined ? {} : { source: notice.source }),
      createdAt: Date.now(),
    }
    const delivered: string[] = []
    for (const id of this.selectedChannels()) {
      const channel = this.registry.get(id)
      if (channel === undefined || !channel.plan(envelope)) continue
      try {
        if (await channel.deliver(envelope)) delivered.push(id)
      } catch (error: unknown) {
        this.ctx.logger.warn(`workbench: channel "${id}" failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const actions = Array.isArray(notice.actions) && notice.actions.length > 0
      ? notice.actions.filter(action => typeof action.id === 'string' && action.id !== '' && typeof action.label === 'string')
      : undefined
    // 没显式给根就按会话找：通知是它所属链路的一步，而不是并列的第二个东西。
    const rootId = typeof notice.rootId === 'string' && notice.rootId !== ''
      ? notice.rootId
      : notice.sessionId === undefined ? undefined : this.rootOfSession(notice.sessionId)
    // 两端都齐了才算一条可跳转的来源：缺一半的 `task` 比没有更容易骗人。
    const task = notice.task !== undefined
      && typeof notice.task.connector === 'string' && notice.task.connector !== ''
      && typeof notice.task.key === 'string' && notice.task.key !== ''
      ? { connector: notice.task.connector, key: notice.task.key }
      : undefined
    const detail = typeof notice.detail === 'string' && notice.detail.trim() !== '' ? notice.detail : undefined
    const record: WorkbenchNoticeRecord = {
      ...envelope,
      delivered,
      state: 'new',
      ...(notice.kind === undefined ? {} : { kind: notice.kind }),
      ...(typeof notice.link === 'string' && notice.link !== '' ? { link: notice.link } : {}),
      ...(actions === undefined ? {} : { actions }),
      ...(notice.sessionId === undefined ? {} : { sessionId: notice.sessionId }),
      ...(rootId === undefined ? {} : { rootId }),
      ...(detail === undefined ? {} : { detail }),
      ...(task === undefined ? {} : { task }),
    }
    this.notices.unshift(record)
    if (this.notices.length > NOTICE_LIMIT) this.notices.length = NOTICE_LIMIT
    this.bump({ type: 'notice', notice: record, delivered })
    // 先落盘再回答：调用方（分诊）把「已经提醒过」当成事实，重跑一次不该多出一条。
    await this.saveRecords()
    return record
  }

  /**
   * The user picked one of an item's actions.
   *
   * The workbench does no work itself: it finds the raiser by `kind` and hands the
   * click back. The item is marked `resolved` **only if the handler succeeded** — a
   * failed action must stay in the queue, otherwise the user is told a thing was
   * handled when it was not.
   * @param id - the item.
   * @param actionId - which of its actions.
   * @returns ok, or why not.
   */
  async actOn(id: string, actionId: string): Promise<ItemResult> {
    const item = this.notices.find(record => record.id === id)
    if (item === undefined) return { ok: false, message: '这个条目已经不在了' }
    const action = item.actions?.find(candidate => candidate.id === actionId)
    if (action === undefined) return { ok: false, message: '这个条目没有这个动作' }
    const kind = item.kind
    if (kind === undefined) return { ok: false, message: '这个条目没有归属的插件' }
    const handler = this.actionHandlers.get(kind)
    if (handler === undefined) {
      return { ok: false, message: `「${kind}」插件当前没有加载，无法执行` }
    }
    try {
      await handler(item, actionId)
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      this.ctx.logger.warn(`workbench: action "${actionId}" of ${kind} failed: ${message}`)
      return { ok: false, message }
    }
    this.replace(id, { state: 'resolved', resolvedAction: actionId })
    return { ok: true }
  }

  /**
   * The user said "not my problem".
   * @param id - the item.
   * @returns ok, or why not.
   */
  dismiss(id: string): ItemResult {
    if (!this.replace(id, { state: 'dismissed' })) return { ok: false, message: '这个条目已经不在了' }
    return { ok: true }
  }

  /**
   * 用户把这条看过了，但还没决定怎么处理。
   *
   * 与 `snooze` 的区别是这里没有任何后续动作：`seenAt` 只让列表不再标未读，
   * `state` 一动不动 —— 等待中的条目仍然是 `new`，仍然计入 `awaiting`。把「看过」
   * 当成「处理过」会让队列骗人，所以这两件事分开记。
   * @param id - the item.
   * @returns ok, or why not.
   */
  markSeen(id: string): ItemResult {
    const current = this.notices.find(record => record.id === id)
    if (current === undefined) return { ok: false, message: '这个条目已经不在了' }
    // 已经读过就不再写盘：重复点开同一条不该一直产生状态推送。
    if (current.seenAt !== undefined) return { ok: true }
    if (!this.replace(id, { seenAt: Date.now() })) return { ok: false, message: '这个条目已经不在了' }
    return { ok: true }
  }

  /**
   * 把还没读过的全部标记成读过。
   * @returns 改了多少条。
   */
  markAllSeen(): { readonly ok: true; readonly changed: number } {
    const now = Date.now()
    let changed = 0
    for (let index = 0; index < this.notices.length; index += 1) {
      const record = this.notices[index]
      if (record === undefined || record.seenAt !== undefined) continue
      this.notices[index] = { ...record, seenAt: now }
      changed += 1
    }
    if (changed > 0) {
      void this.saveRecords()
      this.bump()
    }
    return { ok: true, changed }
  }

  /**
   * Keep it out of the queue until later.
   * @param id - the item.
   * @param until - epoch ms.
   * @returns ok, or why not.
   */
  snooze(id: string, until: number): ItemResult {
    if (!Number.isFinite(until) || until <= Date.now()) return { ok: false, message: 'snooze 需要一个将来的时间' }
    if (!this.replace(id, { state: 'seen', snoozedUntil: until })) return { ok: false, message: '这个条目已经不在了' }
    this.scheduleWake()
    return { ok: true }
  }

  /**
   * Put every item whose snooze has run out back in the queue.
   *
   * A snooze is a delay, not a verdict: leaving the record in `seen` forever
   * would both hide it from `awaiting` and render it as "dismissed", which is a
   * different decision the user never made.
   * @returns whether any record moved back to `new`.
   */
  private wakeSnoozed(): boolean {
    const now = Date.now()
    let changed = false
    for (let index = 0; index < this.notices.length; index += 1) {
      const record = this.notices[index]
      if (record === undefined || record.state !== 'seen') continue
      if (record.snoozedUntil === undefined || record.snoozedUntil > now) continue
      const { snoozedUntil: _expired, ...rest } = record
      this.notices[index] = { ...rest, state: 'new' }
      changed = true
    }
    // 放回队列也是一次状态变更：不落盘的话，重启读回来的仍是「还在睡」。
    if (changed) void this.saveRecords()
    return changed
  }

  /**
   * Arm one timer for the earliest snooze still in the future.
   *
   * A timer is required rather than "wake on next read": the page listens to
   * pushes and does not poll the workbench state, so without a push at the due
   * moment the item would sit invisible until something else happened.
   */
  private scheduleWake(): void {
    if (this.snoozeTimer !== undefined) clearTimeout(this.snoozeTimer)
    const now = Date.now()
    const due = this.notices
      .filter(record => record.state === 'seen' && record.snoozedUntil !== undefined && record.snoozedUntil > now)
      .map(record => record.snoozedUntil as number)
      .sort((left, right) => left - right)[0]
    if (due === undefined) {
      this.snoozeTimer = undefined
      return
    }
    this.snoozeTimer = setTimeout(() => {
      this.snoozeTimer = undefined
      if (this.wakeSnoozed()) this.bump()
      this.scheduleWake()
    }, due - now)
    this.snoozeTimer.unref?.()
  }

  /**
   * Replace one stored record and tell every open workbench.
   * @param id - the item.
   * @param change - the fields to overwrite.
   * @returns whether the item existed.
   */
  private replace(id: string, change: Partial<WorkbenchNoticeRecord>): boolean {
    const index = this.notices.findIndex(record => record.id === id)
    const current = this.notices[index]
    if (current === undefined) return false
    this.notices[index] = { ...current, ...change }
    void this.saveRecords()
    this.bump()
    return true
  }

  /**
   * Record one thing an automation did on its own.
   *
   * Not an item: it wants no decision, so it never enters the attention queue and never
   * counts towards `awaiting`. A plugin that handles a hundred messages a day calls this
   * a hundred times and nobody is nagged — which is the point of keeping the two apart.
   * @param entry - who did what, and whether it worked.
   */
  log(entry: {
    readonly source: string
    readonly title: string
    readonly detail?: string
    readonly ok?: boolean
  }): void {
    const title = typeof entry?.title === 'string' ? entry.title.trim() : ''
    if (title === '') return
    this.logEntries.unshift({
      id: randomUUID(),
      at: Date.now(),
      source: entry.source,
      title,
      ...(entry.detail === undefined ? {} : { detail: entry.detail }),
      ok: entry.ok !== false,
    })
    if (this.logEntries.length > LOG_LIMIT) this.logEntries.length = LOG_LIMIT
    void this.saveRecords()
    this.bump()
  }

  /** @returns the automation log, newest first. */
  automationLog(): readonly WorkbenchLogEntry[] {
    return this.logEntries
  }


  /**
   * Attach the session port built over the host's session controller.
   * @param port - the port connectors call.
   */
  attachSessions(port: WorkbenchSessionPort): void {
    this.sessionPort = port
  }

  /** @returns the session port, or undefined before mount / in a deployment without one. */
  get sessions(): WorkbenchSessionPort | undefined {
    return this.sessionPort
  }

  /**
   * Attach the execution ledger.
   *
   * The ledger owns its own file and writes on its own schedule; the host only needs
   * to know when a row moved so the page (and the sidebar plugin reading
   * `hiddenSessionIds`) sees the change without polling.
   * @param ledger - the run ledger this workbench writes to.
   */
  attachRuns(ledger: RunLedger): void {
    this.runLedger = ledger
    this.runsUnsubscribe = ledger.subscribe(() => { this.bump() })
  }

  /** @returns the execution ledger, or undefined before mount. */
  get runs(): RunLedger | undefined {
    return this.runLedger
  }

  /**
   * 对一行执行体做一件事。
   *
   * 四个动词对应界面上那一排按钮，它们各自落到哪个宿主服务不一样（停止走会话控制器、
   * 归档走工作区表、隐藏只改台账），所以集中在这里而不是散在路由里：路由只做 HTTP。
   * 「这一行已经不在了」是正常竞态（另一个标签页刚清过），回一句人话而不是 500。
   * @param id - 台账行 id。
   * @param op - 要做的动作。
   * @returns 成功，或一句能显示的拒绝原因。
   */
  async runAction(id: string, op: 'stop' | 'hide' | 'show' | 'archive'): Promise<{ ok: boolean; message?: string }> {
    const ledger = this.runLedger
    if (ledger === undefined) return { ok: false, message: '这个部署没有执行体台账' }
    const row = ledger.list().find((run) => run.id === id)
    if (row === undefined) return { ok: false, message: '这一行已经不在了' }
    // 隐藏只改台账：会话照跑，侧边栏按 hiddenSessionIds 把它略过。
    // 「放回来」要连工作区的隐藏标记一起清：只清 hidden 会让工作台专属目录那一行
    // 仍然挂着 hideWorkspace，侧边栏整块还是不见——用户看到的是按钮点了没用。
    if (op === 'hide' || op === 'show') {
      ledger.settle(id, op === 'hide' ? { hidden: true } : { hidden: false, hideWorkspace: false })
      return { ok: true }
    }
    if (row.sessionId === undefined) {
      if (op === 'stop') {
        ledger.settle(id, { state: 'stopped' })
        return { ok: true }
      }
      return { ok: false, message: '这一行没有会话可归档' }
    }
    if (op === 'stop') {
      const controller = this.ctx.get('sessionController') as
        | { cancel?(request: { readonly sessionId: string }): Promise<unknown> }
        | undefined
      if (controller?.cancel === undefined) return { ok: false, message: '这个部署不能中止会话' }
      try {
        await controller.cancel({ sessionId: row.sessionId })
      } catch (error: unknown) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) }
      }
      ledger.settle(id, { state: 'stopped' })
      return { ok: true }
    }
    const registry = this.ctx.get('workspaceRegistry') as
      | { archiveSession?(sessionId: string, options?: { readonly stopActivity?: boolean }): Promise<unknown> }
      | undefined
    if (registry?.archiveSession === undefined) return { ok: false, message: '这个部署不能归档会话' }
    try {
      await registry.archiveSession(row.sessionId, { stopActivity: true })
    } catch (error: unknown) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    // 归档的会话本来就不在侧边栏；账上标一下，界面才知道它是「已归档」而不是「跑完了」。
    ledger.settle(id, { state: 'stopped', hidden: true })
    return { ok: true }
  }


  /**
   * 这条会话属于哪条链路。
   *
   * 工具与连接器据此把新会话、通知挂到触发它的那件事上，而不必自己知道根是谁。
   * @param sessionId - 宿主会话 id。
   * @returns 根卡 id；没有看板或不属于任何链时 undefined。
   */
  rootOfSession(sessionId: string): string | undefined {
    return this.tasks?.taskOfSession(sessionId)?.id
  }

  /**
   * 把一条会话登记到某条链路下（会话已建、卡还没建时用）。
   * @param sessionId - 宿主会话 id。
   * @param rootId - 链路根卡 id。
   */
  linkSession(): void {
    // 链由触发器建立（一个事件一个任务），调用方不需要再手动挂。
  }

  /** Forget the notices of this session (the user dismissed the list). */
  clearNotices(): void {
    if (this.notices.length === 0) return
    this.notices.length = 0
    // 「我清过了」也要落盘，否则重启后清掉的那一批又回来了。
    void this.saveRecords()
    this.bump()
  }

  /**
   * Read the whole state.
   * @returns the state the browser's home list and notice centre render from.
   */
  state(): WorkbenchHostState {
    // 读的时候顺手放回已经到点的 snooze：定时器是正常路径，这里兜底。
    this.wakeSnoozed()
    return {
      notices: this.notices,
      awaiting: this.awaiting(),
      availableChannels: this.channelInfos(),
      layout: this.layout,
      currentView: this.prefs.currentView ?? DEFAULT_VIEW,
      pinned: this.prefs.pinned,
      running: this.running,
      runs: this.runLedger?.list() ?? [],
      hiddenSessionIds: this.runLedger?.hiddenSessionIds() ?? [],
      hiddenWorkspaceIds: this.runLedger?.hiddenWorkspaceIds() ?? [],
      log: this.logEntries,
      revision: this.revision,
    }
  }

  /**
   * How many items still want the user.
   *
   * Counted on the Host so every screen shows the same figure, and so a queue that is
   * snoozed until later is not silently counted as pending.
   * @returns the count of items in state `new` that are not snoozed.
   */
  private awaiting(): number {
    const now = Date.now()
    const live = this.notices.filter(record =>
      record.state === 'new' && (record.snoozedUntil === undefined || record.snoozedUntil <= now))
    // 按会话去重：同一条会话既举了通知又在等回答时，它是**一件事**，不该在状态条上算两次。
    // 没有会话的条目（纯提醒）各自算一件。
    const sessions = new Set(live.flatMap(record => record.sessionId === undefined ? [] : [record.sessionId]))
    const loose = live.filter(record => record.sessionId === undefined).length
    return sessions.size + loose
  }

  /**
   * Pin or unpin one panel.
   * @param id - panel id.
   * @param pinned - wanted pin state.
   */
  async setPinned(id: string, pinned: boolean): Promise<void> {
    await this.transactPreferences(async () => {
      const next = this.prefs.pinned.filter((entry) => entry !== id)
      if (pinned) next.push(id)
      await this.commitPreferences({ ...this.prefs, pinned: next })
    })
  }

  /**
   * Remember the view the user is on, so a reload reopens it.
   * @param view - the view to restore next time.
   */
  async setView(view: WorkbenchView): Promise<void> {
    await this.transactPreferences(async () => {
      if ((this.prefs.currentView ?? DEFAULT_VIEW) === view) return
      await this.commitPreferences({ ...this.prefs, currentView: view })
    })
  }

  /**
   * Subscribe to state pushes.
   * @param listener - receives every event; called synchronously.
   * @returns the unsubscribe function.
   */
  subscribe(listener: (event: WorkbenchEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Announce that something the browser draws changed without this class knowing why. */
  changed(): void {
    this.bump()
  }

  /**
   * Follow a live configuration change (the Loader row is re-applied).
   *
   * 配置行是**默认值**，不是覆盖：用户手动改 YAML 时应该当场看到效果，所以这一
   * 次把「点过的布局」作废，之后仍以配置行为准（下次点击再写回偏好）。
   * @param layout - the new saved layout.
   */
  async applyConfig(layout: WorkbenchLayout): Promise<void> {
    this.configLayout = layout
    await this.transactPreferences(async () => {
      if (this.prefs.layout === undefined) {
        if (this.layout === this.configLayout) return
        this.layout = this.configLayout
        this.bump()
        return
      }
      const { layout: _dropped, ...rest } = this.prefs
      await this.commitPreferences(rest)
    })
  }

  /**
   * Remember the layout the user picked.
   * @param layout - the chosen layout.
   */
  async setLayout(layout: WorkbenchLayout): Promise<void> {
    await this.transactPreferences(async () => {
      if (this.layout === layout) return
      await this.commitPreferences({ ...this.prefs, layout })
    })
  }

  /**
   * Remember the channels the user switched on.
   * @param channels - the channel ids to deliver through, at least one.
   */
  async setChannels(channels: readonly string[]): Promise<void> {
    if (channels.length === 0) throw new Error('at least one notification channel must stay enabled')
    await this.transactPreferences(async () => {
      const known = channels.filter((id) => {
        if (this.registry.get(id) !== undefined) return true
        this.warnUnknownChannel(id)
        return false
      })
      if (known.length === 0) throw new Error('at least one notification channel must stay enabled')
      await this.commitPreferences({ ...this.prefs, channels: known })
    })
  }

  /**
   * The channel selection in force: the user's choice, else the Loader row's default.
   * @returns the channel ids to deliver through.
   */
  private selectedChannels(): readonly string[] {
    return (this.prefs.channels ?? this.options.channels()).filter((id) => {
      if (this.registry.get(id) !== undefined) return true
      this.warnUnknownChannel(id)
      return false
    })
  }

  /**
   * Say once that a saved/configured channel is not in this deployment.
   * @param id - the unknown channel id.
   */
  private warnUnknownChannel(id: string): void {
    if (this.warnedChannels.has(id)) return
    this.warnedChannels.add(id)
    this.ctx.logger.warn(`workbench: ignoring unknown notification channel "${id}"`)
  }

  /**
   * Channel availability for the settings row and the dispatcher.
   * @returns every registered channel with its configured state.
   */
  private channelInfos(): ChannelInfo[] {
    const enabled = this.selectedChannels()
    return this.registry.list().map((channel) => ({
      id: channel.id,
      enabled: enabled.includes(channel.id),
    }))
  }

  /**
   * 把上次进程留下的条目与日志接回来。
   *
   * 条目原样恢复，包括 `resolved` / `dismissed` 与还没到点的 snooze：队列本来就
   * 按状态决定显示还是折叠，这里不做二次判断。到点的 snooze 当场放回队列并重新
   * 计时，否则它会一直停在 `seen`，直到有人恰好打开页面。
   * @param records - 读回来的文档。
   */
  private restore(records: WorkbenchRecords): void {
    if (records.notices.length > 0) this.notices.push(...records.notices.slice(0, NOTICE_LIMIT))
    if (records.log.length > 0) this.logEntries.push(...records.log.slice(0, LOG_LIMIT))
    this.wakeSnoozed()
    this.scheduleWake()
  }

  /**
   * 把当前的条目与日志落盘，一次一个快照。
   *
   * 写失败只记日志：工作台不能因为写不了文件而停止接收通知。
   * @returns 这个快照写完（或写失败）时 settle 的 promise。
   */
  private saveRecords(): Promise<void> {
    const snapshot: WorkbenchRecords = { notices: [...this.notices], log: [...this.logEntries] }
    this.writing = this.writing
      .then(() => writeRecords(this.options.homeDir, snapshot))
      .catch((error: unknown) => {
        this.ctx.logger.warn(`workbench: saving records failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    return this.writing
  }

  /**
   * Run one preference transaction after the initial read and the previous write.
   * @param action - computes and commits one revision.
   * @returns the transaction's result.
   */
  private transactPreferences<T>(action: () => Promise<T>): Promise<T> {
    const transaction = this.preferenceWriting.then(async () => {
      await this.ready
      return await action()
    })
    // The queue's tail stays usable after a rejected transaction; the caller still
    // receives the original rejection below.
    this.preferenceWriting = transaction.then(() => undefined, () => undefined)
    return transaction
  }

  /**
   * Persist one preference snapshot and only then publish it.
   * @param next - the document to save.
   */
  private async commitPreferences(next: WorkbenchPrefs): Promise<void> {
    try {
      await writePrefs(this.options.homeDir, next)
    } catch (error: unknown) {
      this.ctx.logger.warn(`workbench: saving preferences failed: ${error instanceof Error ? error.message : String(error)}`)
      throw error
    }
    this.prefs = next
    this.layout = next.layout ?? this.configLayout
    this.bump()
  }

  /** Advance the revision and push the new state (or the event that changed it). */
  private bump(event?: WorkbenchEvent): void {
    this.revision += 1
    const payload = event ?? { type: 'state', state: this.state() }
    for (const listener of [...this.listeners]) {
      try {
        listener(payload)
      } catch (error: unknown) {
        this.ctx.logger.warn(`workbench: event listener failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  /** @returns the current preferences, for tests and the routes. */
  preferences(): WorkbenchPrefs {
    return this.prefs
  }
}
