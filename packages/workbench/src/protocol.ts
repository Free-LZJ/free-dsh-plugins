/**
 * The workbench's own vocabulary: what crosses the wire between its two halves.
 *
 * Imported by both halves — types only — so one declaration keeps the Host and
 * the browser in step. Keep it free of `node:*`, of React, and of anything from
 * either half's runtime.
 *
 * Note what is **not** here: the panel list. Panels are declared by their own
 * plugin's browser half, so the browser is the only side that knows their
 * titles, descriptions and icons — it renders them. The Host owns what the
 * browser cannot: the delivered notices, which channels exist, and the one
 * stored preference. `pinned` is therefore a plain id list here, not panel
 * objects.
 *
 * @module @free-lzj/dsh-workbench/protocol
 */

import type { RunRecord } from './runs/types.ts'

export type { RunRecord }

/** How stern a notice is; channels and the notification centre style it alike. */
export type NoticeTone = 'info' | 'success' | 'warn' | 'error'

/**
 * One thing the user can do about an item.
 *
 * An action carries **no behaviour**: the workbench only knows its id and label, and
 * routes the click back to the plugin that raised the item (see `kind`). That keeps
 * the workbench from knowing what any plugin means by "执行".
 */
export interface NoticeAction {
  /** Stable id the raising plugin recognises. */
  readonly id: string
  /** Already-localized label. */
  readonly label: string
  /** `danger` paints it as the destructive choice. */
  readonly style?: 'primary' | 'danger'
}

/**
 * Where an item is in its life.
 *
 * The three that matter for a work desk: `new` (nobody has looked), `resolved`
 * (the user picked an action and the plugin did it), `dismissed` (the user said
 * "not my problem"). `seen` exists so a queue can be honest about what has been
 * looked at without being handled.
 */
export type NoticeState = 'new' | 'seen' | 'resolved' | 'dismissed'

/**
 * One item a plugin hands to the workbench.
 *
 * A notice and an item are the same object at different strengths: a bare `title`
 * is a notice (nothing to do), while `actions` turns it into something the user can
 * decide on. That is why `notify` and `raise` share one shape and one store.
 */
export interface WorkbenchNotice {
  /** Short headline, already localized by the caller. */
  readonly title: string
  /** Optional supporting sentence. */
  readonly body?: string
  /**
   * 详情正文：详情弹层里读的完整交代（发生了什么、影响谁、该怎么做）。
   *
   * 与 `body` 分开：`body` 是一行摘要，随时都在列表里露脸；`detail` 只在用户
   * 主动点开时才出现，可以写得多，但不要重复 `body` 已经说完的那句。
   */
  readonly detail?: string
  /** Defaults to `info`. */
  readonly tone?: NoticeTone
  /** Panel or plugin id the notice is about; shown as the source line. */
  readonly source?: string
  /**
   * Which plugin raised it, and therefore whose action handler runs when the user
   * clicks. Omitted on a plain notice (it has nothing to act on).
   */
  readonly kind?: string
  /** What the user can do about it. Omitted = there is nothing to do. */
  readonly actions?: readonly NoticeAction[]
  /**
   * 这件事在源头的地址：GitHub 的 run、Jira 的工单、邮件本身。
   *
   * 一个裸 URL 而不是 `NoticeAction`：点它是**跳出去看**，不改变任何状态，所以不必
   * 经过插件的动作路由，点完条目也不该变成 `resolved`。
   */
  readonly link?: string
  /** Session this item is about, so a UI can point at where the work happens. */
  readonly sessionId?: string
  /**
   * 这条通知属于哪条链路（同一件事的根卡 id）。
   *
   * 工作台把一次派生出来的卡片和通知按这个键收成一条链，详情里按顺序展示。
   * 不给时 Host 会按 `sessionId` 自己找；找不到就自成一链。
   */
  readonly rootId?: string
  /**
   * 看板上的一端：这条通知说的是哪条任务（`connector` + 连接器自己的 `key`）。
   *
   * 有了它，通知不必只是「某件事出问题了」——可以点开直接落到那条任务上，和
   * 看板里看到的是同一件事。不给就只当作一条独立通知。
   */
  readonly task?: TaskJump
}

/** One delivered notice, with the identity and instant the workbench gave it. */
export interface WorkbenchNoticeRecord extends WorkbenchNotice {
  readonly id: string
  readonly createdAt: number
  /** Channels that actually delivered it, in enabled order. */
  readonly delivered: readonly string[]
  readonly state: NoticeState
  /** Which action the user picked, once they did. */
  readonly resolvedAction?: string
  /** Epoch ms until which this item stays out of the queue. */
  readonly snoozedUntil?: number
  /**
   * 用户第一次把这条看明白的时刻；缺省 = 还没读过。
   *
   * 与 `state` 并存而不是复用它：`state` 回答「处理到哪一步」，`seenAt` 只回答
   * 「看没看过」。读过不等于处理过，所以看过之后仍然可以是 `new`（等待中），
   * 队列照样把它算在 `awaiting` 里，只是列表上不再标未读。
   */
  readonly seenAt?: number
}

/** One notification channel as the settings row and the Host describe it. */
export interface ChannelInfo {
  readonly id: string
  /** Whether the channel is currently switched on by the saved configuration. */
  readonly enabled: boolean
}

/**
 * One session that is working right now.
 *
 * The point of the workbench showing these is trust: an agent that runs on your behalf
 * while you are not watching has to be visible somewhere, or you cannot leave it alone.
 * Deliberately minimal — an id, a title, where it runs — because anything more is a
 * session browser, which is a different screen.
 */
export interface RunningSession {
  readonly sessionId: string
  readonly title: string
  /** Working directory the session runs in, as the Host reports it. */
  readonly cwd?: string
}

/** Per-user layout preference for the plugin directory. */
export type WorkbenchLayout = 'grid' | 'list' | 'compact'

/** The three layouts, in the order the segmented control shows them. */
export const WORKBENCH_LAYOUTS: readonly WorkbenchLayout[] = ['grid', 'list', 'compact']

/**
 * One of the six views the workbench navigation switches between.
 *
 * Five are pages inside `main:workbench`; `focus` is its own main panel
 * ({@link WORKBENCH_FOCUS_PANEL_ID}), because in DSH's terms a page is one keyed
 * entry in the `main` slot — so reaching it is a `layout.selectPanel` call, not
 * a state flip.
 *
 * `notify` exists because a board that shows what happened and a queue that
 * shows what wants an answer are two different questions. They used to share
 * one page, so the queue crowded the board and the board buried the queue.
 */
export type WorkbenchView = 'board' | 'notify' | 'runs' | 'rules' | 'focus' | 'connectors' | 'apps'

/** The six views, in navigation order. */
export const WORKBENCH_VIEWS: readonly WorkbenchView[] = ['board', 'notify', 'runs', 'rules', 'focus', 'connectors', 'apps']

/**
 * One thing an automation did on its own.
 *
 * Deliberately **not** a queue item: a plugin that files away twenty promotions a day
 * would drown the attention queue in things nobody needs to decide. This is a log —
 * capped, low-key, and read only when someone asks "what has it been doing".
 */
export interface WorkbenchLogEntry {
  readonly id: string
  /** Epoch ms. */
  readonly at: number
  /** Who did it (`mailflow`, `tasks`, …). */
  readonly source: string
  /** One line: what it did. */
  readonly title: string
  /** Optional second line: on what, or why it failed. */
  readonly detail?: string
  /** False when the automation tried and failed — the log must not read as success. */
  readonly ok: boolean
}

/**
 * Everything the browser cannot derive: the items, the channels, and the one
 * stored preference. The panel list is the browser's own to render.
 */
export interface WorkbenchHostState {
  readonly notices: readonly WorkbenchNoticeRecord[]
  /**
   * How many items are still waiting on the user (state `new`, not snoozed).
   *
   * Sent as a number rather than left for the browser to count: it is the one figure
   * a work desk shows on every screen, and it must not depend on the browser having
   * the whole list.
   */
  readonly awaiting: number
  /** Channels the Host implements, in the order the settings row lists them. */
  readonly availableChannels: readonly ChannelInfo[]
  /** The view the user last saved. */
  readonly layout: WorkbenchLayout
  /**
   * The view the workbench was last showing.
   *
   * The layout's own selection is memory-only (`ui-layout` persists nothing), so a
   * reload lands back on the conversation; this is what the workbench reads to
   * reopen the page the user left.
   */
  readonly currentView: WorkbenchView
  /** Panel ids the user pinned, in the order they were pinned. */
  readonly pinned: readonly string[]
  /**
   * Sessions working right now, as of the last refresh.
   *
   * Carried in the state rather than fetched by the page so a workbench opened from a
   * second tab shows the same picture, and so a deployment without a session service
   * simply reports none.
   */
  readonly running: readonly RunningSession[]
  /**
   * Every execution the workbench started, newest first.
   *
   * A run outlives its page view: sessions, one-off model calls and preset-driven
   * agents share this list so the workbench can show what it launched even after a
   * session's transcript scrolls away. Carried in the state for the same reason as
   * `running` — one picture across tabs.
   */
  readonly runs: readonly RunRecord[]
  /** Session ids the sidebar must leave out; consumed by the sidebar plugin. */
  readonly hiddenSessionIds: readonly string[]
  /** Workspace ids the sidebar must leave out. */
  readonly hiddenWorkspaceIds: readonly string[]
  /** What automations did on their own, newest first, capped. */
  readonly log: readonly WorkbenchLogEntry[]
  readonly revision: number
}

/** Names of the channels this package ships; the configuration selects among them. */
export const BUILTIN_CHANNELS = ['desktop', 'inapp', 'sound'] as const

/** Client-service name every adopting plugin injects. */
export const WORKBENCH_SERVICE = 'workbench'

/** Main-panel key (and sidebar entry id) the workbench shell occupies. */
/**
 * 对一行执行体可以做的动作。
 *
 * 放在 protocol 而不是 routes：Host 侧的路由与浏览器半边都要用它，而浏览器半边
 * 不该 import Host 的运行时代码。
 */
export type RunOp = 'stop' | 'hide' | 'show' | 'archive'

/**
 * 一个执行体的三种形态。
 *
 * 与 `runs/types.ts` 里的 `RunKind` 是同一条枚举，这里再声明一次是为了让浏览器
 * 半边只依赖 protocol，不必摸到 Host 的台账模块。
 */
export type RunKindView = 'session' | 'llm' | 'agent'

/** 执行体在界面上的一行状态。 */
export type RunStateView = 'running' | 'waiting' | 'done' | 'failed' | 'stopped'

export const WORKBENCH_PANEL_ID = 'workbench'

/**
 * Main-panel key of the focus page — the workbench's second page.
 *
 * A separate keyed entry rather than a state inside `workbench`, so switching to
 * it is a real page navigation (`ctx.layout.selectPanel`) and the two pages each
 * own their content, exactly as the design brief asked (decision Q1).
 */
export const WORKBENCH_FOCUS_PANEL_ID = 'workbench-focus'

/**
 * 任务与节点：工作台看板读的那份真相。
 *
 * 与 `@free-lzj/dsh-decision` 的 `Task` 逐字段对应，但**故意复制一份**：那个包是
 * Node 库（读文件、跑链），浏览器半边不能 import 它。两份定义靠这一句约定绑住：
 * 改任何一个字段，两边一起改，否则看板会静默少一列。
 *
 * 状态是两条互不覆盖的轴：{@link RunPhase} 是引擎写的「这一轮走到哪」，
 * {@link Handling} 是人写的「我看过了吗」。看板的列由这两条轴推出；`progress`
 * 只是执行器的流程位置（画布点亮、挂起续跑），不参与分列。
 */

/**
 * 一次失败的性质——它决定人**还能做什么**。
 *
 * - `config`：重试没用，必须去改配置（没有挂载的能力、缺的字段、没实现的动作）；
 * - `transient`：外部世界暂时不配合（连接断了、文件被占用），重试有意义；
 * - `input`：这条事件本身的内容不足以继续（认不出来的载荷），要人补或换一条；
 * - `internal`：上面的都不是——执行器自己的意外。**判不准时落这里**。
 */
export type FailureKind = 'config' | 'transient' | 'input' | 'internal'

/** 一次失败的完整证据：哪一格、什么原因、属于哪类。 */
export interface Failure {
  readonly kind: FailureKind
  /** 失败的格子（图上的节点 id，或 `trigger` / `rule` 这类链上位置）。 */
  readonly node: string
  /** 原话；界面直接展示，不再加工。 */
  readonly message: string
}

/** 在等什么。判别字段是 `on`，不是若干可空的平铺字段。 */
export interface WaitBase {
  /** 唤醒令牌。 */
  readonly token: string
  /** 给人看的一句话。 */
  readonly detail: string
  /** 超时时间（ISO）。到点仍没等到 → 这一轮以 `failed.transient` 收场。 */
  readonly deadline?: string
}

/** 等一个会话干完。 */
export interface SessionWait extends WaitBase {
  readonly on: 'session'
  /** 在等的会话；点了能跳过去看它在说什么。 */
  readonly sessionId: string
}

/** 等人回答/确认。**只有这一种等待会让看板把人叫过来。** */
export interface HumanWait extends WaitBase {
  readonly on: 'human'
  /** 停在哪一格；画布靠它点亮方块。 */
  readonly nodeId: string
  /** 要人回答什么。 */
  readonly question: string
}

/** 等时间到（定时唤醒）。到点即继续，不是失败。 */
export interface TimeWait extends WaitBase {
  readonly on: 'time'
  /** 到点时间（ISO）。 */
  readonly dueAt: string
}

/** 等一个不认识的外部信号（工单、CI、第三方系统）。 */
export interface ExternalWait extends WaitBase {
  readonly on: 'external'
}

/** 这一轮在等什么。 */
export type Wait = SessionWait | HumanWait | TimeWait | ExternalWait

/** 这一轮怎么收场的。 */
export interface SucceededOutcome {
  readonly kind: 'succeeded'
}

/** 跳过：这件事没人接、或分诊关着。**不是失败**，红色只留给真错。 */
export interface SkippedOutcome {
  readonly kind: 'skipped'
  readonly reason: string
}

/** 放弃：人取消的，或等到超时。 */
export interface AbandonedOutcome {
  readonly kind: 'abandoned'
  readonly by: 'human' | 'timeout'
  readonly reason: string
  /** 人取消时，已执行动作的回滚窗口截止时间（过了就只能手工收拾）。 */
  readonly undoableUntil?: string
}

/** 失败。 */
export interface FailedOutcome {
  readonly kind: 'failed'
  readonly failure: Failure
}

/** 这一轮的结果。 */
export type Outcome = SucceededOutcome | SkippedOutcome | AbandonedOutcome | FailedOutcome

/** 排队中（刚被事件选中，还没开始跑）。 */
export interface QueuedPhase {
  readonly phase: 'queued'
}

/** 正在跑。 */
export interface RunningPhase {
  readonly phase: 'running'
  readonly startedAt: string
  /** 当前这一格（能取到就填）；画布点亮用。 */
  readonly node?: string
}

/** 停在某处等信号。 */
export interface WaitingPhase {
  readonly phase: 'waiting'
  readonly since: string
  readonly wait: Wait
}

/** 收场了。 */
export interface SettledPhase {
  readonly phase: 'settled'
  readonly at: string
  readonly outcome: Outcome
}

/** 一轮执行走到哪了。**引擎写、其他人只读**。 */
export type RunPhase = QueuedPhase | RunningPhase | WaitingPhase | SettledPhase

/** 还没看一眼。 */
export interface UnseenHandling {
  readonly kind: 'unseen'
}

/** 看过了，但还没收拾。仍占「待一看」那一列。 */
export interface SeenHandling {
  readonly kind: 'seen'
  readonly at: string
}

/** 先放一放，到点自动回到「要我处理 / 待一看」。 */
export interface SnoozedHandling {
  readonly kind: 'snoozed'
  readonly at: string
  readonly until: string
}

/** 收拾完了：从看板出队（仍可在归档里查到）。 */
export interface ClosedHandling {
  readonly kind: 'closed'
  readonly at: string
  readonly by: 'human'
  readonly reason?: string
}

/** 人对一条任务的处理态度。**只有人的操作会改它**——引擎永远不写。 */
export type Handling = UnseenHandling | SeenHandling | SnoozedHandling | ClosedHandling

/** 链上的一格。 */
export interface TaskNodeRecord {
  readonly id: string
  /** `trigger` | `switch` | `classify` | 动作 kind | `session`。 */
  readonly kind: string
  /**
   * 它在**图上的节点 id**（不是类型）。
   *
   * 看板靠这一对把执行记录贴回画布：`flowId` 决定画哪张图（子工作流不一样），
   * `nodeId` 决定点亮哪一个方块。
   */
  readonly nodeId?: string
  /** 这一格是在哪张图里跑的（事件流 / 子工作流）。 */
  readonly flowId?: string
  readonly at: string
  readonly ok: boolean
  readonly detail: string
  readonly failure?: FailureKind
  readonly actionIndex?: number
  /** 只有会话节点（与建了会话的动作）才有。 */
  readonly sessionId?: string
  /**
   * 这一格属于第几轮执行。
   *
   * 同一件事会重跑（重试、追问），记录全留在 `nodes` 里；画布点亮只看本轮，
   * 否则上一轮的失败会一直红着。
   */
  readonly runId?: string
  /** 结构化证据：事件摘要、分类标签、规则 id、动作配置、会话状态。 */
  readonly data?: Readonly<Record<string, unknown>>
}

/** 触发这个任务的事件（可序列化，重放用）。 */
export interface TaskEvent {
  readonly type: string
  readonly source: string
  /** 连接器自己的形状；核心只透传。 */
  readonly payload: unknown
  readonly dedupeKey?: string
}

/** 落盘的「在等什么」——流程位置的一部分，只给画布与续跑用。 */
export interface PendingWait {
  readonly nodeId: string
  readonly on: 'event' | 'human' | 'timer'
  readonly token: string
  readonly dueAt?: string
  readonly resume?: Readonly<Record<string, unknown>>
  readonly detail: string
  /** 子工作流停在里面：恢复时先让它续跑，跑完再回到这一格。 */
  readonly nested?: { readonly flowId: string; readonly progress: TaskProgress }
}

/**
 * 一次执行走到哪了。
 *
 * 节点图执行器的 `FlowProgress` 在页面这一侧的最小投影：页面只需要知道
 * 「哪些已经跑过、正在跑哪一格、下一步是哪一格、卡在哪一格」。
 * **看板不从它推状态**——那是 `phase` 的职责。
 */
export interface TaskProgress {
  readonly done: readonly string[]
  readonly satisfied: readonly string[]
  /** 下一次要跑的节点 id。 */
  readonly ready: readonly string[]
  /** 已经交给节点、还没返回的那几个。 */
  readonly running?: readonly string[]
  /** 挂在这个节点上等外部结果。 */
  readonly suspendedAt?: string
  /** 在等什么；与 `suspendedAt` 同生同灭。 */
  readonly pending?: PendingWait
  /** 这一轮挂起过几次。 */
  readonly suspends: number
}

/** 一条任务原本是什么形状（迁移留痕；界面可展示，逻辑不得据此判定）。 */
export interface MigratedFrom {
  /** 旧模型里的 `TaskStatus`。 */
  readonly status: string
  /** 旧模型里人有没有点过「看到了」。 */
  readonly acknowledged?: boolean
}

/** 一个任务：一个事件被触发器选中后的整条链。 */
export interface Task {
  readonly id: string
  readonly connector: string
  readonly triggerId: string
  readonly key: string
  readonly eventKey?: string
  readonly title: string
  readonly at: string
  readonly updatedAt: string
  /** 轴一：这一轮走到哪了。引擎写。 */
  readonly phase: RunPhase
  /** 轴二：人处理了没。只有人的操作会改。 */
  readonly handling: Handling
  readonly nodes: readonly TaskNodeRecord[]
  /** 延迟动作的撤销窗口截止时间；窗口内可以取消，之后只能回滚。 */
  readonly undoableUntil?: string
  /** 触发它的事件（可序列化），重放用。 */
  readonly event: TaskEvent
  /** 动作模板里能用的变量。 */
  readonly vars: Readonly<Record<string, string>>
  /** 当前这一轮的流程位置；只服务画布与续跑。 */
  readonly progress?: TaskProgress
  /** 当前这一轮的 id；节点记录上的 `runId` 指向它。 */
  readonly activeRunId?: string
  /** 只由迁移写入；告诉我它原本是旧模型的哪种状态。 */
  readonly migratedFrom?: MigratedFrom
}

/**
 * 「这条任务在别处长什么样」——连接器用自己的面板接手它时需要的最小身份。
 *
 * 不给整条任务：别的插件的面板只该知道「跟进哪一个东西」，不该拿到执行记录。
 */
export interface TaskJump {
  readonly connector: string
  /** 连接器给的任务身份；邮件就是 `mail:{账号}:{目录}:{uid}`。 */
  readonly key: string
}

/** 一个连接器在看板上长什么样。 */
export interface TaskConnectorInfo {
  readonly id: string
  readonly label: string
  readonly directions: readonly ('in' | 'out')[]
  readonly implemented: boolean
  readonly note?: string
  /** 它参不参与规则；关掉只停规则，不卸载插件。 */
  readonly enabled: boolean
  readonly triggers: readonly string[]
  readonly actions: readonly string[]
}

/** Everything the browser cannot derive about the board. */
export interface WorkbenchState {
  /** 看板的真相：每个任务是一条节点链。 */
  readonly tasks: readonly Task[]
  readonly connectors: readonly TaskConnectorInfo[]
  readonly revision: number
}
