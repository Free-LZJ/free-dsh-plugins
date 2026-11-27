/**
 * The board: one task, one card, the whole chain underneath it.
 *
 * **What a card is.** Not an event and not a rule hit — a *task*. A task is what
 * one connector event became: one mail, one Jira ticket, one webhook. The engine
 * may act on the same task more than once (a retry, a follow-up, a second
 * session), and every one of those is a separate hit record in `runs.json`; they
 * all fold into the same card, because the user asked "what happened to this
 * thing", not "what fired at 10:31".
 *
 * **Where the chain comes from.** `RunRecord` already carries it: `ruleId` +
 * `ruleName` (which rule fired), `label` (what it was classified as), and
 * `actions[]` in execution order — each with `ok`, a human-readable `detail` and,
 * for a session, the `sessionId` to jump to. Nothing is inferred from titles any
 * more: the old `chain.ts` guessed by string similarity, and a guess is exactly
 * what the user was looking at when they said the board was wrong.
 *
 * **Four seats, two axes.** The engine writes `phase` (queued / running / waiting /
 * settled); only a human writes `handling` (unseen / seen / snoozed / closed). A
 * card's seat is derived from those two — never from `progress`, and never from
 * "some session happens to be alive":
 *
 * - 要我处理 (`act`): waiting on a human, or settled in a way only a human can
 *   unblock (a config / input failure);
 * - 在途 (`live`): queued, running, or waiting on anything other than a human;
 * - 待一看 (`fresh`): settled, and not looked at yet;
 * - 已收 (`done`): handled, or looked at with nothing left for a human to do.
 *
 * A snooze is not a fifth seat: it parks the card out of every column until due.
 *
 * @module @free-dsh-plugins/dsh-workbench/client/workbench/board
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import {
  Button, DisclosureRow, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconCopyOutlineRegular, Modal,
  Pill, StateDot, Tag, writeClipboard,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  FailureKind, Handling, Task, TaskJump, TaskNodeRecord, TaskProgress, Wait, WorkbenchState,
} from '../../protocol.ts'
import { FlowCanvas, OVERVIEW_ZOOM, type CanvasBand } from '../flow-canvas.tsx'
import type { Translate } from '../locales.ts'
import type { TriageFlow, TriageNodeType } from '../rules.tsx'
import { shortSessionId } from '../session-label.ts'
import { CLS } from '../styles.ts'
import {
  definitionOf, flatRunGraphOf, markIn, recordsIn, resolveParams, spentBetween, splitFlatId,
} from './exec-flow.ts'
import type { FlowMark, FlowScope, NodeDefinition } from './exec-flow.ts'

/** 一次写操作的回执：成功且无话可说时只有 `ok`。 */
export interface ActionResult {
  readonly ok: boolean
  readonly message?: string
}

/**
 * 旧看板的面：只给「读一眼」的两个视图用。
 *
 * 看板自己读 {@link BoardFace}——那是任务链，Host 折好的一份。但连接器页问
 * 「哪些连接器可用」、聚焦页问「这台机器上跑着什么」，问的都与链路无关，读同一份
 * 快照就够，不必把任务模型摊给它们。
 */
export interface WorkbenchFace {
  /** Selector hook over the board state (tasks + connectors). */
  readonly useBoard: SnapshotSelectorHook<WorkbenchState | undefined>
  /**
   * 打开或关掉一个连接器的规则参与。
   *
   * 可选：一个没有任务引擎的部署（或更旧的宿主）没有这个动作，连接器页据此把开关
   * 画成锁住的，而不是给一个点了没反应的按钮。
   */
  readonly setConnector?: (id: string, enabled: boolean) => Promise<ActionResult>
}

/* ─────────────────────────────── 数据类型 ─────────────────────────────── */

/** Which seat a task occupies on the board. */
export type TaskZone = 'act' | 'live' | 'fresh' | 'done'

/** One step of a chain, already worded. */
export interface ChainStep {
  /** Stable key inside the task. */
  readonly key: string
  /**
   * 这一格对应事件流图上的**节点 id**（`route`、`call-github`）。
   *
   * 记录自己的 `key` 是 `node-<uuid>`，而进度（`progress.running` /
   * `progress.ready` / `progress.suspendedAt`）存的是流程图节点 id——两个域永远对
   * 不上，看板因此从不亮「运行中 / 等待中」。这一格是两者的桥。
   */
  readonly nodeId?: string
  /** `rule`, or the action's own kind (`session` / `notify` / `markRead` …). */
  readonly kind: string
  /** Short name of the step, localized by the caller. */
  readonly title: string
  /** The engine's own one-line account of what it did (or why it failed). */
  readonly detail: string
  readonly ok: boolean
  readonly at: number
  /** Present on a `session` step: the conversation this task opened. */
  readonly sessionId?: string
  /** 失败的性质；页面据此给出「去改规则」或「再试一次」。 */
  readonly failure?: FailureKind
  /** 这一步的产出（引擎落下的结构化证据）；点开才看得见。 */
  readonly data?: Readonly<Record<string, unknown>>
}

/** 失败的性质就是核心的那个枚举：这里只 re-export，不另立一套。 */
export type RunFailure = FailureKind

/**
 * 人还能对一次失败做什么。
 *
 * 由失败的性质决定，不由页面猜：配置错重试一万次也一样，目标没了只能放弃，
 * 只有「这次碰巧没成」才值得再试。
 */
export type Remedy = 'fix-config' | 'retry' | 'none'

/** One task: an event a connector emitted, and the chain it ran through. */
export interface TaskChain {
  /** Aggregation key; stable across repaints. */
  readonly key: string
  /** The tasks behind this card, oldest first (a later event may join the same chain). */
  readonly tasks: readonly Task[]
  /** The whole chain, oldest first. */
  readonly steps: readonly ChainStep[]
  readonly zone: TaskZone
  /** Headline: what the event was about. */
  readonly title: string
  /** Which connector it came from (`mail` today). */
  readonly source: string
  /** The classification this task last landed on. */
  readonly label: string
  /** Epoch ms of the newest activity. */
  readonly updatedAt: number
  /** 这一轮是不是以失败收场。 */
  readonly failed: boolean
  /** 失败的性质；只有 `failed` 时有，由引擎写，页面不猜。 */
  readonly failure?: FailureKind
  /** 人还能做什么：改配置、重试、还是只能承认它。 */
  readonly remedy: Remedy
  /** 这一轮怎么收场的；归档区按它分组。 */
  readonly outcome: 'succeeded' | 'skipped' | 'abandoned' | 'failed' | 'unsettled'
  /** 正在等什么；只有 `waiting` 时有，卡片上直说在等谁。 */
  readonly wait?: Wait
  /** 这一轮跑到哪了；没有进度（旧记录、已跑完）时不传。 */
  readonly progress?: TaskProgress
}

/* ─────────────────────────────── 聚合 ─────────────────────────────── */

/** 一格节点的名字：核心只给 kind，文案在这里。 */
function nodeTitle(node: TaskNodeRecord, t: Translate): string {
  if (node.kind === 'trigger') return t('linkKindTrigger')
  if (node.kind === 'classify') return t('linkKindClassify')
  if (node.kind === 'rule') return t('linkKindRule')
  if (node.kind === 'session') return t('linkKindSession')
  return kindLabel(node.kind, t)
}

/** 一条链的标题：触发它的那件事的名字（触发器给的，不再从事件里猜）。 */
function titleOf(task: Task, t: Translate): string {
  const title = task.title.trim()
  return title === '' ? t('taskNoSource') : title
}

/** 任务来自哪个连接器。 */
function sourceOf(task: Task): string {
  return task.connector
}

/**
 * The localized name of one action kind.
 *
 * The engine names kinds; the page words them. An unknown kind (a connector from
 * a newer build) is shown as its own id rather than dropped — a step that
 * happened is better shown plainly than hidden.
 * @param kind - the action kind.
 * @param t - the translate seat.
 * @returns the label.
 */
export function kindLabel(kind: string, t: Translate): string {
  switch (kind) {
    case 'session': return t('linkKindSession')
    case 'notify': return t('linkKindNotify')
    case 'markRead': return t('linkKindMarkRead')
    case 'markUnread': return t('linkKindMarkRead')
    case 'move': return t('linkKindMove')
    case 'flag': case 'unflag': return t('linkKindFlag')
    case 'archive': return t('linkKindArchive')
    case 'followup': return t('linkKindFollowup')
    case 'due': return t('linkKindDue')
    case 'script': return t('linkKindScript')
    case 'http': return t('linkKindHttp')
    case 'mcp': return t('linkKindMcp')
    default: return kind
  }
}

/**
 * Turn one task into the steps its card shows.
 *
 * 链就是任务自己的节点——不再从「命中记录」里拼：触发器、分类、规则、动作、会话
 * 本来就按发生顺序排在 `task.nodes` 里，页面只需要给每一格一个名字。
 * @param task - one task.
 * @param t - the translate seat.
 * @returns the steps, oldest first.
 */
export function stepsOf(task: Task, t: Translate): ChainStep[] {
  return task.nodes.map(node => {
    const at = Date.parse(node.at)
    return {
      key: node.id,
      ...(node.nodeId === undefined ? {} : { nodeId: node.nodeId }),
      kind: node.kind,
      title: nodeTitle(node, t),
      detail: node.detail,
      ok: node.ok,
      at: Number.isFinite(at) ? at : 0,
      ...(node.sessionId === undefined ? {} : { sessionId: node.sessionId }),
      ...(node.failure === undefined ? {} : { failure: node.failure }),
      ...(node.data === undefined ? {} : { data: node.data }),
    }
  })
}

/**
 * 把「正在跑」「下一步」补成链上的一格。
 *
 * 执行器只在节点**跑完**时落一条记录，所以进度里那个节点在 `task.nodes` 里还没有
 * 影子——不补一格，看板就只能显示「上一次跑完的样子」，看不到此刻正在哪一格。
 * 节点 id 就是事件流图上那个 id（`route`、`call-jira-bugfix`），人对得上。
 * @param steps - the steps the records produced.
 * @param progress - where this run stands.
 * @returns the steps, with the live cells at the end.
 */
export function withProgress(steps: readonly ChainStep[], progress: TaskProgress | undefined): ChainStep[] {
  if (progress === undefined) return [...steps]
  const live: ChainStep[] = []
  const add = (id: string): void => {
    // 记录格比的是自己的 key，补格比的是图节点 id：两边都按 nodeId 对齐才认得出
    // 「这一格已经在记录里了」，否则同一个节点会在链尾再冒一格空的。
    const same = (step: ChainStep): boolean => (step.nodeId ?? step.key) === id
    if (live.some(same) || steps.some(same)) return
    live.push({ key: id, nodeId: id, kind: 'flow', title: id, detail: '', ok: true, at: 0 })
  }
  for (const id of progress.running ?? []) add(id)
  const next = progress.ready[0]
  if (next !== undefined) add(next)
  return [...steps, ...live]
}

/** 这条任务最后一次分类落在哪一类；没有分类节点时退到规则标签。 */
function labelOf(task: Task): string {
  const classify = task.nodes.find(node => node.kind === 'classify')
  const label = classify?.data?.['label']
  if (typeof label === 'string' && label !== '') return label
  const rule = task.nodes.find(node => node.kind === 'rule')
  const ruleLabel = rule?.data?.['label']
  return typeof ruleLabel === 'string' ? ruleLabel : ''
}

/**
 * 一次失败该由谁来收场。
 * @param failure - the kind the engine recorded, when it recorded one.
 * @returns what the page may offer.
 */
export function remedyOf(failure: FailureKind | undefined): Remedy {
  switch (failure) {
    // 配置错与缺信息都不是「再跑一遍」能好的：前者要改事件流，后者要人补上。
    case 'config': case 'input': return 'fix-config'
    case 'transient': case 'internal': return 'retry'
    // 没标性质的失败按「只能承认」处理：给一个点不动的按钮比不给更糟。
    default: return 'none'
  }
}

/**
 * 人这一侧的处理状态，把 `snoozed` 折进三态。
 *
 * 推迟不是第五种处理：没到点的先离开所有列，到点自动回到「没看过」，于是它会被
 * 重新分到「要我处理」或「待一看」。这样列数不随处理方式增长，到点也不必有人提醒。
 * @param task - one task.
 * @param now - the reading moment.
 * @returns closed / seen / unseen.
 */
function handlingOf(task: Task, now: number): 'unseen' | 'seen' | 'closed' {
  const handling: Handling = task.handling
  switch (handling.kind) {
    case 'closed': return 'closed'
    case 'seen': return 'seen'
    case 'snoozed': return Date.parse(handling.until) > now ? 'closed' : 'unseen'
    default: return 'unseen'
  }
}

/**
 * 这条任务该坐哪一列。
 *
 * **在途优先**：还在跑的任务永远进「在途」，不看人有没有收起过它——否则人收起一次，
 * 后面重试跑起来的东西就再也不出现了，那正是「运行中的几乎看不到」的老病根。
 * 收场之后才轮到处不处理：配置/缺信息这类只有人能解开的失败回到「要我处理」，其余
 * 没看过的进「待一看」，看过的进「已收」。
 * @param task - one task.
 * @param now - the reading moment, so a due snooze is back on the board.
 * @returns the seat.
 */
export function zoneOf(task: Task, now: number): TaskZone {
  const phase = task.phase
  if (phase.phase !== 'settled') {
    return phase.phase === 'waiting' && phase.wait.on === 'human' ? 'act' : 'live'
  }
  const handling = handlingOf(task, now)
  if (handling === 'closed') return 'done'
  const outcome = phase.outcome
  if (outcome.kind === 'failed' && (outcome.failure.kind === 'config' || outcome.failure.kind === 'input')) {
    return 'act'
  }
  return handling === 'unseen' ? 'fresh' : 'done'
}

/** 归档可以按哪个维度分组。 */
export type ArchiveDimension = 'outcome' | 'source' | 'rule' | 'day'

/** 维度在界面上出现的顺序。 */
export const ARCHIVE_DIMENSIONS: readonly ArchiveDimension[] = ['outcome', 'source', 'rule', 'day']

/** 归档里的一组任务。 */
export interface ArchiveGroup {
  readonly key: string
  /** 组名，已经本地化。 */
  readonly label: string
  readonly tasks: readonly TaskChain[]
}

/** 一个维度的名字。 */
export function dimensionLabel(dimension: ArchiveDimension, t: Translate): string {
  switch (dimension) {
    case 'outcome': return t('archiveDimOutcome')
    case 'source': return t('archiveDimSource')
    case 'rule': return t('archiveDimRule')
    default: return t('archiveDimDay')
  }
}

/** `2026-11-09`，按本机时区。 */
function dayKey(at: number): string {
  const date = new Date(at)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  return `${String(date.getFullYear())}-${month}-${String(date.getDate()).padStart(2, '0')}`
}

/** 一天叫什么：今天 / 昨天 / 具体日期。 */
function dayLabel(at: number, now: number, t: Translate): string {
  const today = dayKey(now)
  if (dayKey(at) === today) return t('dayToday')
  if (dayKey(at) === dayKey(now - 24 * 60 * 60 * 1000)) return t('dayYesterday')
  return dayKey(at)
}

/**
 * 把归档的任务按一个维度分组。
 *
 * 维度只是**同批数据的不同切法**，所以它是这个函数的一个参数，不是四份实现：
 * 每个维度自己决定「怎么归类」和「这一类排第几」，剩下的分桶与排序共用。
 * @param tasks - the archived tasks, any order.
 * @param dimension - how to split them.
 * @param t - the translate seat.
 * @param now - the reading moment, so "today" means one thing per render.
 * @returns the non-empty groups, in the dimension's own order.
 */
export function groupArchived(
  tasks: readonly TaskChain[],
  dimension: ArchiveDimension,
  t: Translate,
  now = Date.now(),
): readonly ArchiveGroup[] {
  const buckets = new Map<string, { label: string; rank: number; tasks: TaskChain[] }>()
  /** 收一个任务进某组；`rank` 小的排前面。 */
  const put = (key: string, label: string, rank: number, task: TaskChain): void => {
    const bucket = buckets.get(key)
    if (bucket === undefined) buckets.set(key, { label, rank, tasks: [task] })
    else bucket.tasks.push(task)
  }
  for (const task of tasks) {
    switch (dimension) {
      case 'outcome': {
        // 按这一轮怎么收场分组；「推迟」不是结局，它不在这里出现。
        const bucket = task.outcome === 'failed'
          ? { key: 'failed', label: t('archiveFailed'), rank: 0 }
          : task.outcome === 'abandoned'
            ? { key: 'abandoned', label: t('archiveAbandoned'), rank: 1 }
            : task.outcome === 'skipped'
              ? { key: 'skipped', label: t('archiveSkipped'), rank: 2 }
              : { key: 'done', label: t('archiveDone'), rank: 3 }
        put(bucket.key, bucket.label, bucket.rank, task)
        break
      }
      case 'source':
        put(task.source, task.source, 0, task)
        break
      case 'rule': {
        // 命中分支的名字在分支节点里；没有分支节点的任务（工具发起的）归到「没有分支」。
        const ruleNode = task.tasks[0]?.nodes.find(node => node.kind === 'rule')
        const name = typeof ruleNode?.data?.['ruleName'] === 'string' ? ruleNode.data['ruleName'] : ''
        const rule = name === '' ? t('archiveNoRule') : name
        put(rule, rule, 0, task)
        break
      }
      default: {
        // 越新的日期排越前：`rank` 用负时间戳，就是「由新到旧」。
        put(dayKey(task.updatedAt), dayLabel(task.updatedAt, now, t), -task.updatedAt, task)
        break
      }
    }
  }
  return [...buckets.entries()]
    .sort(([, left], [, right]) => left.rank - right.rank || left.label.localeCompare(right.label))
    .map(([key, bucket]) => ({ key, label: bucket.label, tasks: bucket.tasks }))
}

/**
 * Fold the tasks into cards and seat each one.
 *
 * 纯函数：同一批任务 + 同一个时刻，永远得到同一批卡片。座位由 {@link zoneOf} 说了算，
 * 这里只把任务自己的节点折成链、把「正在跑」与「下一步」补成链尾的活格。
 * @param tasks - the tasks, any order.
 * @param now - the reading moment, so the whole render agrees on "now".
 * @param t - the translate seat.
 * @returns the cards, newest activity first.
 */
export function buildTasks(
  tasks: readonly Task[],
  now: number,
  t: Translate,
): readonly TaskChain[] {
  const chains: TaskChain[] = []
  for (const task of tasks) {
    const steps = withProgress(stepsOf(task, t), task.progress)
    const recordedAt = Date.parse(task.updatedAt)
    const updatedAt = steps.reduce(
      (newestAt, step) => Math.max(newestAt, step.at),
      Number.isFinite(recordedAt) ? recordedAt : 0,
    )
    const outcome = task.phase.phase === 'settled' ? task.phase.outcome : undefined
    const failure = outcome?.kind === 'failed' ? outcome.failure.kind : undefined
    chains.push({
      key: task.id,
      tasks: [task],
      steps,
      zone: zoneOf(task, now),
      title: titleOf(task, t),
      source: sourceOf(task),
      label: labelOf(task),
      updatedAt,
      failed: outcome?.kind === 'failed',
      remedy: remedyOf(failure),
      outcome: outcome?.kind ?? 'unsettled',
      ...(task.phase.phase === 'waiting' ? { wait: task.phase.wait } : {}),
      ...(task.progress === undefined ? {} : { progress: task.progress }),
      ...(failure === undefined ? {} : { failure }),
    })
  }
  return chains.sort((left, right) => right.updatedAt - left.updatedAt)
}

/* ─────────────────────────────── 端口 ─────────────────────────────── */

/** What the board needs from the page it is drawn on. */
export interface BoardFace {
  /** 任务链——看板唯一的真相（Host 折好的一份，页面不再聚合）。 */
  readonly tasks: () => readonly Task[]
  /** 记下「这一条我看过了」：它从「待一看」挪进「已收」。 */
  readonly markSeen: (taskId: string) => Promise<ActionResult>
  /** 推迟到某个时刻：到点之前不占任何一列，到点自动回列。 */
  readonly snooze: (taskId: string, until: string) => Promise<ActionResult>
  /** 收起这一条：不再占看板的位子，记录仍在。 */
  readonly close: (taskId: string) => Promise<ActionResult>
  /** 放回：撤销「收起」，回到「待一看」。 */
  readonly reopen: (taskId: string) => Promise<ActionResult>
  /** 取消一个在途任务：窗口内撤掉，窗口外回滚已经做过的事。 */
  readonly cancel: (taskId: string) => Promise<ActionResult>
  /** 重跑一条失败的任务：同一个事件再开一轮，历史那一轮留着。 */
  readonly retry: (taskId: string) => Promise<ActionResult>
  /** Open a session in the conversation page, when the deployment composes one. */
  readonly openSession?: (sessionId: string) => ActionResult
  /** Whether {@link openSession} can reach a real service. */
  readonly canOpenSession?: () => boolean
  /** 跳到规则页：配置错唯一的出路是改规则。 */
  readonly openRules: () => void
  /**
   * 这次执行涉及的那几张图。
   *
   * 与定义页同一份数据：实例详情里看到的图必须就是用户在编排页改的那张，
   * 否则「按实例点亮」会点在一张过时的图上。
   */
  readonly flow: () => Promise<{
    readonly flows: readonly TriageFlow[]
    /** 每张图的分区带，键是图 id。 */
    readonly bands: Readonly<Record<string, readonly CanvasBand[]>>
    readonly nodeTypes: readonly TriageNodeType[]
    readonly error?: string
  }>
  /** 有没有插件认领这条任务（邮件面板认领邮件，等等）。 */
  readonly canJumpTo: (task: TaskJump) => boolean
  /** 让认领它的插件打开自己那条记录。 */
  readonly jumpTo: (task: TaskJump) => { readonly ok: boolean; readonly message?: string }
}

/** What the board shows when the engine cannot be read. */
export function WorkbenchUnavailable({ t }: { readonly t: Translate }): ReactNode {
  return <p className={CLS.empty}>{t('boardMissing')}</p>
}

/* ─────────────────────────────── 视图 ─────────────────────────────── */

/** Everything one board read produced. */
interface BoardData {
  readonly tasks: readonly TaskChain[]
  readonly loaded: boolean
  readonly error: string
}

/** How often the page re-reads the hit records while the board is open. */
const POLL_MS = 5000

/** 一次读的结果加上「现在再读一次」。 */
export interface BoardRead {
  readonly data: BoardData
  /**
   * 立刻重读，不等下一次轮询。
   *
   * 一次点击改了数据以后必须用它：轮询是给「别人做的事」看的，自己刚做的事要当场
   * 看见，否则按钮点下去到页面变样之间那几秒就是「卡住了」。
   */
  readonly reload: () => void
}

/**
 * Read the tasks and seat them.
 *
 * A poll rather than a stream: the engine writes a task when a node finishes, so
 * the page only ever needs "what has changed since I last looked". Five seconds
 * is short enough to watch a chain grow — and, because a snooze comes due on the
 * clock, short enough that a parked card returns to its column on time without a
 * separate timer. A write the page itself made re-reads immediately through
 * {@link BoardRead.reload}.
 * @param face - the task engine.
 * @param t - the translate seat.
 * @returns the snapshot, plus whether a read has ever landed.
 */
export function useBoardData(face: BoardFace, t: Translate): BoardRead {
  const [data, setData] = useState<BoardData>({ tasks: [], loaded: false, error: '' })
  /** 每加一次就跑一遍读：手动刷新走它，不必等定时器。 */
  const [generation, setGeneration] = useState(0)
  // 读经 ref 走：新渲染的闭包不该重开定时器。座位只随「现在」变，而每轮 poll 自带新的「现在」。
  const faceRef = useRef(face)
  faceRef.current = face
  const tRef = useRef(t)
  tRef.current = t
  useEffect(() => {
    let disposed = false
    const read = (): void => {
      try {
        const tasks = faceRef.current.tasks()
        if (disposed) return
        setData({ tasks: buildTasks(tasks, Date.now(), tRef.current), loaded: true, error: '' })
      } catch {
        // 读不到与「还没有任何任务」是两件事：前者是故障，后者是正常的空。
        if (disposed) return
        setData(current => ({ ...current, loaded: true, error: tRef.current('boardMissing') }))
      }
    }
    read()
    const timer = setInterval(read, POLL_MS)
    return () => {
      disposed = true
      clearInterval(timer)
    }
  }, [generation])
  return {
    data,
    reload: () => { setGeneration(current => current + 1) },
  }
}

/**
 * Draw the board.
 *
 * One read, four seats. A seat is where a task sits `now`: whether it needs you,
 * is on its way, is done but unread, or is put away. Only the "put away" seat is
 * folded, because that is the one that grows without bound — the three live ones
 * are always one glance away. The read is a hook the page owns (`useBoardData`),
 * because the modal and the seat counts must agree on the same snapshot.
 * @param props.face - the task engine.
 * @param props.t - the translate seat.
 * @param props.data - the snapshot the page already read.
 * @returns the seats.
 */
export function BoardView(props: {
  readonly face: BoardFace
  readonly t: Translate
  readonly data: BoardData
  /** 自己刚改过数据时立刻重读；不传就只跟轮询（spec 面用得上）。 */
  readonly reload?: () => void
}): ReactNode {
  const { t, data } = props
  const [openKey, setOpenKey] = useState<string | undefined>(undefined)
  /** 「已收」默认收着：它只会越来越长，铺开会把还在跑的东西挤出屏幕。 */
  const [doneOpen, setDoneOpen] = useState(false)
  /** 已收里哪一组被展开；默认都收着——展开是为了找，不是为了再滚一遍。 */
  const [openedGroups, setOpenedGroups] = useState<Readonly<Record<string, boolean>>>({})
  /** 已收按哪个维度分组；换维度只重排同一批数据，不动任何记录。 */
  const [doneDimension, setDoneDimension] = useState<ArchiveDimension>('outcome')
  /** 正在等哪一条任务的写请求回来：那一张卡的按钮先锁住，免得连点。 */
  const [busyKey, setBusyKey] = useState<string | undefined>(undefined)
  const [failure, setFailure] = useState('')
  if (!data.loaded) return <p className={CLS.empty}>{t('boardLoading')}</p>
  if (data.error !== '') return <p className={CLS.empty}>{data.error}</p>
  if (data.tasks.length === 0) return <p className={CLS.empty}>{t('boardEmpty')}</p>

  const open = data.tasks.find(task => task.key === openKey)
  const seat = (which: TaskZone): readonly TaskChain[] => data.tasks.filter(task => task.zone === which)
  const act = seat('act')
  const live = seat('live')
  const fresh = seat('fresh')
  const done = seat('done')

  /**
   * 跑一次写操作：按钮锁住、回执放同一处、成功才重读。
   *
   * 重读是必须的：不然按钮点下去到页面变样之间要等下一次轮询（最多五秒），
   * 那五秒就是用户说的「卡」。
   */
  const run = (task: TaskChain, action: (face: BoardFace) => Promise<ActionResult>): void => {
    setBusyKey(task.key)
    void action(props.face)
      .then((result) => {
        setFailure(result.ok ? '' : result.message ?? t('boardActionFailed'))
        if (result.ok) props.reload?.()
      })
      .finally(() => { setBusyKey(undefined) })
  }

  /**
   * 卡片上直接跳会话：跳不过去就把原因放在同一处报错位，不静默。
   *
   * 服务缺失时干脆不给按钮（canOpenSession 为假），所以点下去还失败只可能是
   * 会话已经不在了或宿主抛错。
   */
  const openSessionOf = (sessionId: string): void => {
    const answer = props.face.openSession?.(sessionId)
    if (answer !== undefined && !answer.ok) setFailure(answer.message ?? t('linkSessionGone'))
  }
  const boardOpenSession = props.face.canOpenSession?.() === true ? openSessionOf : undefined

  return (
    <div className={CLS.board}>
      <div className={CLS.statusBar} role="group" aria-label={t('boardTitle')}>
        <Stat label={t('boardStatAct')} value={act.length} dot={act.some(task => task.failed) ? 'error' : 'idle'} />
        <Stat label={t('boardStatLive')} value={live.length} dot="ongoing" />
        <Stat label={t('boardStatFresh')} value={fresh.length} dot="idle" />
        <Stat label={t('boardStatDone')} value={done.length} dot="done" />
      </div>
      {failure === '' ? null : <p className={CLS.boardFailure} role="status">{failure}</p>}
      <div className={CLS.boardColumns}>
        <Zone
          zone="act"
          title={t('boardAct')}
          hint={t('boardActHint')}
          tasks={act}
          empty={t('boardActEmpty')}
          t={t}
          face={props.face}
          onOpen={setOpenKey}
          onRun={run}
          onRules={props.face.openRules}
          busyKey={busyKey}
          {...(boardOpenSession === undefined ? {} : { onOpenSession: boardOpenSession })}
        />
        <Zone
          zone="live"
          title={t('boardLive')}
          hint={t('boardLiveHint')}
          tasks={live}
          empty={t('boardLiveEmpty')}
          t={t}
          face={props.face}
          onOpen={setOpenKey}
          onRun={run}
          onRules={props.face.openRules}
          busyKey={busyKey}
          {...(boardOpenSession === undefined ? {} : { onOpenSession: boardOpenSession })}
        />
        <Zone
          zone="fresh"
          title={t('boardFresh')}
          hint={t('boardFreshHint')}
          tasks={fresh}
          empty={t('boardFreshEmpty')}
          t={t}
          face={props.face}
          onOpen={setOpenKey}
          onRun={run}
          onRules={props.face.openRules}
          busyKey={busyKey}
          {...(boardOpenSession === undefined ? {} : { onOpenSession: boardOpenSession })}
        />
      </div>
      {done.length === 0 ? null : (
        <DisclosureRow
          icon={<IconChevronDownOutlineRegular />}
          title={`${t('boardDone')} · ${String(done.length)}`}
          expandable
          expandOnRowClick
          open={doneOpen}
          onToggle={() => { setDoneOpen(value => !value) }}
        >
          <p className={CLS.viewMeta}>{t('boardDoneHint')}</p>
          <div className={CLS.dimRow} role="group" aria-label={t('archiveBy')}>
            <span className={CLS.dimLabel}>{t('archiveBy')}</span>
            {ARCHIVE_DIMENSIONS.map(dimension => (
              <Pill
                key={dimension}
                active={dimension === doneDimension}
                onClick={() => { setDoneDimension(dimension) }}
              >
                {dimensionLabel(dimension, t)}
              </Pill>
            ))}
          </div>
          {(() => {
            const groups = groupArchived(done, doneDimension, t)
            // 只有一组时不再套一层折叠：底下就一种东西，再点一下才看得见是白费的。
            if (groups.length <= 1) {
              return (
                <TaskList
                  tasks={done}
                  t={t}
                  face={props.face}
                  onOpen={setOpenKey}
                  onRun={run}
                  onRules={props.face.openRules}
                  {...(boardOpenSession === undefined ? {} : { onOpenSession: boardOpenSession })}
                />
              )
            }
            return (
              <div className={CLS.archiveGroups}>
                {groups.map(group => (
                  <DisclosureRow
                    key={group.key}
                    icon={<IconChevronDownOutlineRegular />}
                    title={`${group.label} · ${String(group.tasks.length)}`}
                    expandable
                    expandOnRowClick
                    open={openedGroups[group.key] === true}
                    onToggle={() => {
                      setOpenedGroups(current => ({
                        ...current,
                        [group.key]: !(current[group.key] ?? false),
                      }))
                    }}
                  >
                    <TaskList
                      tasks={group.tasks}
                      t={t}
                      face={props.face}
                      onOpen={setOpenKey}
                      onRun={run}
                      onRules={props.face.openRules}
                    />
                  </DisclosureRow>
                ))}
              </div>
            )
          })()}
        </DisclosureRow>
      )}
      <p className={CLS.boardHint}>{t('boardHint')}</p>
      {open === undefined ? null : (
        <TaskDetail
          task={open}
          t={t}
          face={props.face}
          onClose={() => { setOpenKey(undefined) }}
          onFailure={message => { setFailure(message) }}
          onRun={action => { run(open, action) }}
          busy={busyKey === open.key}
        />
      )}
    </div>
  )
}

/** One zone: a heading, one line of explanation, then the cards. */
function Zone(props: {
  readonly zone: TaskZone
  readonly title: string
  readonly hint: string
  readonly tasks: readonly TaskChain[]
  readonly empty: string
  readonly t: Translate
  readonly onOpen: (key: string) => void
  readonly onRun: (task: TaskChain, action: (face: BoardFace) => Promise<ActionResult>) => void
  readonly onRules: () => void
  readonly face: BoardFace
  readonly onOpenSession?: (sessionId: string) => void
  readonly busyKey?: string | undefined
}): ReactNode {
  // 列头的点是这一列整体状况的一眼判断：有人要处理就先红，在跑就是在跑。
  const dot = props.tasks.some(task => task.failed)
    ? 'error'
    : props.zone === 'live' ? 'ongoing' : props.zone === 'done' ? 'done' : 'idle'
  return (
    <section className={CLS.column} aria-label={props.title} data-zone={props.zone}>
      <header className={CLS.columnHead}>
        <div className={CLS.columnTitleRow}>
          <StateDot state={dot} />
          <h3 className={CLS.columnTitle}>{props.title}</h3>
          <span className={CLS.columnCount}>{props.tasks.length}</span>
        </div>
        <p className={CLS.columnHint}>{props.hint}</p>
      </header>
      {props.tasks.length === 0
        ? <p className={CLS.columnEmpty}>{props.empty}</p>
        : (
          <TaskList
            tasks={props.tasks}
            t={props.t}
            face={props.face}
            onOpen={props.onOpen}
            onRun={props.onRun}
            onRules={props.onRules}
            grid
            {...(props.busyKey === undefined ? {} : { busyKey: props.busyKey })}
            {...(props.onOpenSession === undefined ? {} : { onOpenSession: props.onOpenSession })}
          />
        )}
    </section>
  )
}

/** The cards of one seat. */
function TaskList(props: {
  readonly tasks: readonly TaskChain[]
  readonly t: Translate
  readonly face: BoardFace
  readonly onOpen: (key: string) => void
  readonly onRun: (task: TaskChain, action: (face: BoardFace) => Promise<ActionResult>) => void
  readonly onRules: () => void
  /** 待办/在跑/待看的卡铺成网格：一列八百多像素太宽，一行读下来眼睛要跑。 */
  readonly grid?: boolean
  /** 正在等写请求的那一条：它的按钮先锁住。 */
  readonly busyKey?: string
  /**
   * 卡片上的「打开会话」：有会话节点、且这个部署能跳时才传。
   *
   * 一条链可能建了不止一个会话，卡片只给第一个——卡片底部已经很挤，
   * 其余的在详情「交给的会话」里看。
   */
  readonly onOpenSession?: (sessionId: string) => void
}): ReactNode {
  return (
    <ul className={props.grid === true ? CLS.cardsGrid : CLS.cardsList}>
      {props.tasks.map((task) => {
        const last = task.steps[task.steps.length - 1]
        const busy = props.busyKey === task.key
        const sessionStep = props.onOpenSession === undefined
          ? undefined
          : task.steps.find(step => step.sessionId !== undefined)
        // 在跑的卡不给动作：唯一能做的「取消」不该长在手边，它放在详情里。
        const actionable = task.zone !== 'live'
        return (
          <li key={task.key} className={CLS.taskCard}>
            <button
              type="button"
              className={CLS.taskCardOpen}
              onClick={() => { props.onOpen(task.key) }}
              aria-label={task.title}
            >
              <span className={CLS.taskCardHead}>
                <span className={CLS.taskCardTitle}>{task.title}</span>
                <span className={CLS.taskCardMeta}>
                  <Tag tone="quiet">{task.source}</Tag>
                  {task.label === '' ? null : <Tag tone="info">{task.label}</Tag>}
                  <RemedyBadge task={task} t={props.t} />
                </span>
              </span>
              <ChainLine
                steps={task.steps}
                t={props.t}
                compact
                {...(task.progress === undefined ? {} : { progress: task.progress })}
              />
              <span className={CLS.taskCardFoot}>
                <span className={CLS.taskCardHint}>
                  {props.t('linkStepCount', { count: task.steps.length })}
                </span>
                {last === undefined ? null : (
                  <span className={CLS.taskCardHint}>{new Date(task.updatedAt).toLocaleTimeString()}</span>
                )}
              </span>
            </button>
            <span className={CLS.taskCardActions}>
              {sessionStep === undefined ? null : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => { props.onOpenSession?.(sessionStep.sessionId as string) }}
                >
                  {props.t('linkOpenSession')}
                </Button>
              )}
              <CopyTaskIdButton id={task.key} t={props.t} />
              {actionable && task.remedy === 'fix-config' && (
                <Button size="sm" variant="ghost" onClick={props.onRules}>{props.t('remedyFixConfig')}</Button>
              )}
              {actionable && task.remedy === 'retry' && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => { props.onRun(task, async face => await face.retry(task.key)) }}
                >
                  {props.t('remedyRetry')}
                </Button>
              )}
              {task.zone === 'fresh' && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => { props.onRun(task, async face => await face.markSeen(task.key)) }}
                >
                  {props.t('remedySeen')}
                </Button>
              )}
              {(task.zone === 'act' || task.zone === 'fresh') && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => { props.onRun(task, async face => await face.close(task.key)) }}
                >
                  {props.t('remedyClose')}
                </Button>
              )}
              {task.zone === 'done' && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => { props.onRun(task, async face => await face.reopen(task.key)) }}
                >
                  {props.t('remedyRestore')}
                </Button>
              )}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * 「复制 ID」：把这张卡的任务 id 放进剪贴板。
 *
 * 回执只换一秒文字：`writeClipboard` 内部已在异步剪贴板不可用时退回 `execCommand`，
 * 两条路都不通的多半是没有剪贴板的环境，再提示一遍也只是噪音。
 */
function CopyTaskIdButton(props: { readonly id: string; readonly t: Translate }): ReactNode {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => {
    if (timer.current !== undefined) clearTimeout(timer.current)
  }, [])
  const copy = (): void => {
    void writeClipboard(props.id).then((ok) => {
      if (!ok) return
      setCopied(true)
      timer.current = setTimeout(() => { setCopied(false) }, 1000)
    })
  }
  return (
    <Button
      size="sm"
      variant="ghost"
      className={CLS.taskCardCopy}
      icon={copied ? <IconCheckOutlineRegular size={14} /> : <IconCopyOutlineRegular size={14} />}
      title={props.id}
      onClick={copy}
    >
      {copied ? props.t('copyTaskIdDone') : props.t('copyTaskId')}
    </Button>
  )
}

/** 失败的性质，一句话说清人该做什么；没失败就不画。 */
function RemedyBadge(props: { readonly task: TaskChain; readonly t: Translate }): ReactNode {
  const task = props.task
  // 在跑与待看都不需要「补救」标签：一个是正常在途，一个只是还没被人看见。
  if (task.zone === 'live') return <StateDot state="ongoing" />
  if (!task.failed) return <StateDot state={task.zone === 'done' ? 'done' : 'idle'} />
  switch (task.remedy) {
    case 'fix-config':
      return <Tag tone="info">{task.failure === 'input' ? props.t('remedyInput') : props.t('remedyConfig')}</Tag>
    case 'retry':
      return <Tag tone="danger">{props.t('remedyTransient')}</Tag>
    default:
      return <Tag tone="danger">{props.t('boardStatFailed')}</Tag>
  }
}

/** 这一步花了多久：相邻两条记录相隔的时间；最后一步没有下一条可比。 */
function spentOf(steps: readonly ChainStep[], index: number): string | undefined {
  const here = steps[index]
  const next = steps[index + 1]
  if (here === undefined || next === undefined) return undefined
  // 进度补出来的格子没有记录时间（at 是 0）：算出来的不是耗时。
  if (here.at <= 0 || next.at <= 0) return undefined
  const ms = next.at - here.at
  if (!Number.isFinite(ms) || ms < 0) return undefined
  return ms < 1000 ? `${String(Math.round(ms))}ms` : `${(ms / 1000).toFixed(1)}s`
}

/** 产出折在 details 里：给人看的 JSON，太长就截断（正文不落这里）。 */
function formatData(data: Readonly<Record<string, unknown>>): string {
  try {
    const text = JSON.stringify(data, null, 2)
    return text.length > 4000 ? `${text.slice(0, 4000)}\n…（已截断）` : text
  } catch {
    return '（这份产出无法显示）'
  }
}

/**
 * The chain itself: a vertical run of steps joined by a hairline.
 *
 * Not a graph library and not a canvas: the chain is a sequence, and a sequence
 * is a column of dots with a line between them. `StateDot appearance="step"`
 * already carries the completed/pending semantics.
 * @param props.steps - the steps, oldest first.
 * @param props.t - the translate seat.
 * @param props.compact - true when drawn inside a card (names only, no detail).
 * @returns the chain.
 */
export function ChainLine(props: {
  readonly steps: readonly ChainStep[]
  readonly t: Translate
  readonly compact?: boolean
  /** 这一轮的执行进度：点亮正在跑的那格，标出下一步与卡住的那格。 */
  readonly progress?: TaskProgress
}): ReactNode {
  const running = new Set(props.progress?.running ?? [])
  const nextId = props.progress?.ready[0]
  const suspendedAt = props.progress?.suspendedAt
  return (
    <ol className={CLS.chain}>
      {props.steps.map((step, index) => {
        // 进度里的三个字段全是流程图节点 id；记录格要拿 nodeId 去比才可能命中。
        const id = step.nodeId ?? step.key
        const isRunning = running.has(id)
        const isWaiting = suspendedAt === id
        const mark = isRunning
          ? props.t('chainRunning')
          : isWaiting ? props.t('chainWaiting') : id === nextId ? props.t('chainNext') : ''
        const spent = spentOf(props.steps, index)
        const className = [CLS.chainStep, step.ok ? '' : CLS.chainStepFailed, isRunning ? CLS.chainStepRunning : '']
          .filter(part => part !== '')
          .join(' ')
        const glyph = (
          <span className={CLS.chainGlyph} aria-hidden="true">
            <StateDot
              state={
                isRunning || isWaiting
                  ? 'ongoing'
                  : id === nextId ? 'idle' : step.ok ? 'done' : 'error'
              }
              {...(step.sessionId === undefined ? {} : { appearance: 'step' as const })}
            />
          </span>
        )
        const name = (
          <span className={CLS.chainName}>
            {step.kind === 'rule' ? `${props.t('linkRule')}·` : ''}{step.title}
            {mark === '' ? null : <span className={CLS.chainMark}>{mark}</span>}
          </span>
        )
        // 卡片上只画点与名字；没有产出也没有耗时可比的一步，详情里也不必展开。
        if (props.compact === true || (step.data === undefined && spent === undefined)) {
          return (
            <li key={step.key} className={className}>
              {glyph}
              <span className={CLS.chainBody}>
                {name}
                {props.compact === true || step.detail === '' ? null : (
                  <span className={CLS.chainDetail}>{step.detail}</span>
                )}
              </span>
            </li>
          )
        }
        return (
          <li key={step.key} className={className}>
            {glyph}
            <span className={CLS.chainBody}>
              <details className={CLS.chainMore}>
                <summary className={CLS.chainSummary}>
                  {name}
                  {step.detail === '' ? null : <span className={CLS.chainDetail}>{step.detail}</span>}
                </summary>
                <span className={CLS.chainOut}>
                  {spent === undefined ? null : (
                    <span className={CLS.chainSpent}>{props.t('chainSpent', { spent })}</span>
                  )}
                  {step.data === undefined ? null : <pre className={CLS.chainData}>{formatData(step.data)}</pre>}
                </span>
              </details>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

/** 一格的处境 → 一行字。 */
function markText(mark: FlowMark, t: Translate): string {
  switch (mark) {
    case 'ok': return t('nodeMarkOk')
    case 'failed': return t('nodeMarkFailed')
    case 'running': return t('nodeMarkRunning')
    case 'suspended': return t('nodeMarkSuspended')
    case 'next': return t('nodeMarkNext')
    default: return t('nodeMarkIdle')
  }
}

/** 一格的处境 → Tag 的色。`Tag` 没有 warn，挂起用描边，别用红色（红=真失败）。 */
function markTone(mark: FlowMark): 'success' | 'danger' | 'info' | 'outline' | 'quiet' {
  switch (mark) {
    case 'ok': return 'success'
    case 'failed': return 'danger'
    case 'running': return 'info'
    case 'suspended': return 'outline'
    default: return 'quiet'
  }
}

/**
 * 这次执行的流程图：主图 + 本次跑过的子流程摊在同一张画布上，左边图、右边这一格的详情。
 *
 * **扁平化**：子工作流以前分 tab，点进去就丢了「父节点是哪一格」这条线索；铺进同一张
 * 图之后，虚线从父节点直接指到子流程入口，一眼看出这一步钻进了哪个图。
 *
 * **为什么详情在右边**：以前详情堆在画布下面——80vh 的弹窗里画布占掉 52vh，点一下
 * 节点，卡片落到折叠线以下，看着像「点了没反应」。两栏之后点哪格、右边立刻换成哪格的
 * 参数与产出，不用滚。
 *
 * 点亮来自这条任务的记录与 `progress`：引擎每跑完一批就落盘，看板那边有 SSE + 轮询，
 * 所以这里不用自己连通道，`task` 一变就重算。
 */
function ExecutionGraph(props: {
  readonly task: Task
  readonly face: BoardFace
  readonly t: Translate
  readonly onFailure: (message: string) => void
}): ReactNode {
  const { task, face, t } = props
  const [catalogue, setCatalogue] = useState<{
    readonly flows: readonly TriageFlow[]
    readonly bands: Readonly<Record<string, readonly CanvasBand[]>>
    readonly nodeTypes: readonly TriageNodeType[]
  } | undefined>(undefined)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<string | undefined>(undefined)
  const [full, setFull] = useState(false)

  useEffect(() => {
    let alive = true
    face.flow().then((answer) => {
      if (!alive) return
      if (answer.error !== undefined) {
        setError(answer.error)
        return
      }
      setCatalogue({ flows: answer.flows, bands: answer.bands, nodeTypes: answer.nodeTypes })
    }, (reason: unknown) => {
      if (alive) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => { alive = false }
  }, [face])

  /**
   * 全屏下 Esc 退出。
   *
   * 用捕获阶段拦：外面那层弹窗自己也吃 Esc，冒泡阶段会被它先关掉整个详情，
   * 用户按一次退出全屏结果连任务详情一起没了。
   */
  useEffect(() => {
    if (!full) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setFull(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  }, [full])

  const graph = useMemo(
    () => (catalogue === undefined ? undefined : flatRunGraphOf(task, catalogue.flows, catalogue.nodeTypes, catalogue.bands)),
    [catalogue, task],
  )
  const definition = selected === undefined || catalogue === undefined
    ? undefined
    : definitionOf(catalogue.flows, selected)

  if (error !== '') return <p className={CLS.empty}>{error}</p>
  if (catalogue === undefined) return <p className={CLS.empty}>{t('flowLoading')}</p>
  if (graph === undefined) return <p className={CLS.empty}>{t('flowEmpty')}</p>

  const body = (
    <div className={CLS.flowSplit}>
      <div className={CLS.flowSide}>
        <div className={CLS.flowBar}>
          {definition === undefined ? null : <span className={CLS.flowHint}>{definition.label}</span>}
          <Button size='sm' variant='ghost' onClick={() => { setFull(value => !value) }}>
            {full ? t('flowExitFullscreen') : t('flowFullscreen')}
          </Button>
        </div>
        <div className={CLS.flowBox}>
          <FlowCanvas
            height={360}
            fullscreen={full}
            minZoom={OVERVIEW_ZOOM}
            title={task.title}
            bands={graph.bands}
            nodes={graph.nodes}
            edges={graph.edges}
            selected={selected}
            onSelect={setSelected}
            fitToken={`${graph.primary}#${String(task.activeRunId ?? '')}`}
          />
        </div>
      </div>
      <div className={CLS.flowNodePane}>
        {selected === undefined || definition === undefined
          ? <p className={CLS.empty}>{t('flowPickHint')}</p>
          : (
            <NodeDetail
              task={task}
              flatId={selected}
              definition={definition}
              primary={graph.primary}
              face={face}
              t={t}
              onFailure={props.onFailure}
            />
          )}
      </div>
    </div>
  )
  return full
    ? <div className={CLS.flowFull} role='dialog' aria-label={t('flowTitle')}>{body}</div>
    : body
}

/** 点开一格：它这次跑了什么、参数展开成什么、产出是什么。 */
function NodeDetail(props: {
  readonly task: Task
  readonly flatId: string
  readonly definition: NodeDefinition
  readonly primary: string
  readonly face: BoardFace
  readonly t: Translate
  readonly onFailure: (message: string) => void
}): ReactNode {
  const { task, t, definition } = props
  const scope: FlowScope = { id: definition.flowId, primary: definition.flowId === props.primary }
  const nodeId = splitFlatId(props.flatId).nodeId
  const mark = markIn(task, scope, nodeId)
  const records = recordsIn(task, scope, nodeId)
  const params = resolveParams(definition.config, task.vars)
  const target: TaskJump = { connector: task.connector, key: task.key }
  const canJump = props.face.canJumpTo(target)
  const canOpen = props.face.canOpenSession?.() === true
  return (
    <div className={CLS.flowNodeCard}>
      <div className={CLS.flowNodeHead}>
        <span className={CLS.flowNodeName}>{definition.label}</span>
        <Tag tone={markTone(mark)}>{markText(mark, t)}</Tag>
      </div>
      {scope.primary ? null : <p className={CLS.flowHint}>{t('flowSubflow')} {definition.flowName}</p>}
      <h5 className={CLS.flowNodeSection}>{t('nodeParams')}</h5>
      <pre className={CLS.flowNodePre}>{formatData(params.actual)}</pre>
      {params.missing.length === 0 ? null : (
        <p className={CLS.flowHint}>{t('paramsApprox')} {params.missing.join('、')}</p>
      )}
      <h5 className={CLS.flowNodeSection}>{t('nodeRecords')}</h5>
      {records.length === 0
        ? <p className={CLS.empty}>{t('nodeNoRecords')}</p>
        : (
          <ul className={CLS.nodeList}>
            {records.map((record, index) => {
              const spent = spentBetween(record.at, records[index + 1]?.at)
              return (
                <li key={record.id} className={CLS.nodeRow}>
                  <div className={CLS.nodeRowHead}>
                    <StateDot state={record.ok ? 'done' : 'error'} />
                    <span className={CLS.nodeAt}>{new Date(Date.parse(record.at)).toLocaleTimeString()}</span>
                    {spent === undefined ? null : <span className={CLS.nodeSpent}>{spent}</span>}
                    <span className={CLS.nodeDetail}>{record.detail}</span>
                  </div>
                  {record.data === undefined ? null : <pre className={CLS.flowNodePre}>{formatData(record.data)}</pre>}
                  {record.sessionId !== undefined && canOpen
                    ? (
                      <Button
                        size='sm'
                        variant='outline'
                        onClick={() => {
                          const answer = props.face.openSession?.(record.sessionId as string)
                          if (answer !== undefined && !answer.ok) props.onFailure(answer.message ?? t('linkSessionGone'))
                        }}
                      >
                        {t('linkOpenSession')}
                      </Button>
                    )
                    : null}
                </li>
              )
            })}
          </ul>
        )}
      {canJump
        ? (
          <div className={CLS.detailActions}>
            <Button
              size='sm'
              variant='outline'
              onClick={() => {
                const answer = props.face.jumpTo(target)
                if (!answer.ok) props.onFailure(answer.message ?? t('jumpFailed'))
              }}
            >
              {t('jumpToSource')}
            </Button>
          </div>
        )
        : null}
    </div>
  )
}

/**
 * 会话记录里的工作区与标题。
 *
 * 新记录由 session 动作写进 `data`（`{workspace, title}`）；旧记录只有 id，
 * 于是返回空，页面自己降级成短 id——**不猜**，猜出来的工作区比没有更糟。
 * @param step - 链上的一格。
 * @returns 有的那两个字段。
 */
function sessionInfo(step: ChainStep): { readonly title?: string; readonly workspace?: string } {
  const title = step.data?.['title']
  const workspace = step.data?.['workspace']
  return {
    ...(typeof title === 'string' && title !== '' ? { title } : {}),
    ...(typeof workspace === 'string' && workspace !== '' ? { workspace } : {}),
  }
}

/** The task detail: the full chain, the trigger, and the one action a human owes. */
function TaskDetail(props: {
  readonly task: TaskChain
  readonly t: Translate
  readonly face: BoardFace
  readonly onClose: () => void
  readonly onFailure: (message: string) => void
  readonly onRun: (action: (face: BoardFace) => Promise<ActionResult>) => void
  /** 这条正在跑写请求：按钮先锁住，别连点两轮。 */
  readonly busy?: boolean
}): ReactNode {
  const { t, task } = props
  const canOpen = props.face.canOpenSession?.() === true
  const sessions = task.steps.filter(step => step.sessionId !== undefined)
  // 流程图画「最后一轮」：重跑会换一条 task，旧轮次的记录留在下面的时间线里。
  const latest = task.tasks[task.tasks.length - 1]
  return (
    <Modal
      open
      onClose={props.onClose}
      title={t('detailTitle')}
      closeLabel={t('detailClose')}
      className={CLS.detailModal}
      contentClassName={CLS.detailModalContent}
    >
      <div className={CLS.detail}>
        <header className={CLS.detailHead}>
          <h3 className={CLS.detailTitle}>{task.title}</h3>
          <div className={CLS.detailMeta}>
            <Tag tone="quiet">{task.source}</Tag>
            {task.label === '' ? null : <Tag tone="info">{task.label}</Tag>}
            {task.failed && <Tag tone="danger">{t('boardStatFailed')}</Tag>}
          </div>
        </header>
        <section>
          <h4 className={CLS.detailSection}>{t('detailEvent')}</h4>
          <ul className={CLS.detailEvents}>
            {task.tasks.map(item => (
              <li key={item.id} className={CLS.detailEventRow}>
                <span className={CLS.detailEventAt}>{new Date(Date.parse(item.at)).toLocaleString()}</span>
                <span className={CLS.detailEventText}>{item.title}</span>
                <span className={CLS.detailEventRule}>{item.connector}</span>
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h4 className={CLS.detailSection}>{t('flowTitle')}</h4>
          {latest === undefined
            ? <p className={CLS.empty}>{t('flowEmpty')}</p>
            : <ExecutionGraph task={latest} face={props.face} t={t} onFailure={props.onFailure} />}
        </section>
        {sessions.length === 0 ? null : (
          <section>
            <h4 className={CLS.detailSection}>{t('detailSessions')}</h4>
            <ul className={CLS.nodeList}>
              {sessions.map((step) => {
                const info = sessionInfo(step)
                return (
                  <li key={step.key} className={CLS.nodeRow}>
                    <div className={CLS.nodeRowHead}>
                      <StateDot state={step.ok ? 'done' : 'error'} />
                      <span className={CLS.nodeDetail}>
                        {info.title ?? t('sessionUnnamed', { id: shortSessionId(step.sessionId ?? '') })}
                      </span>
                    </div>
                    <span className={CLS.chainDetail}>
                      {info.workspace === undefined
                        ? t('sessionWorkspaceUnknown')
                        : t('sessionWorkspace', { path: info.workspace })}
                    </span>
                  </li>
                )
              })}
            </ul>
          </section>
        )}
        <details className={CLS.flowTimeline}>
          <summary className={CLS.flowTimelineSummary}>{t('detailTimeline')}</summary>
          {task.steps.length === 0
            ? <p className={CLS.empty}>{t('detailNoActions')}</p>
            : <ChainLine steps={task.steps} t={t} {...(task.progress === undefined ? {} : { progress: task.progress })} />}
        </details>
        {task.failed && task.failure !== undefined && (
          <p className={CLS.detailNote}>
            {task.remedy === 'fix-config'
              ? task.failure === 'input' ? t('remedyInputHint') : t('remedyFixHint')
              : t('remedyRetryHint')}
          </p>
        )}
        <div className={CLS.detailActions}>
          {canOpen && sessions.map((step) => {
            const info = sessionInfo(step)
            return (
              <Button
                key={step.key}
                size="sm"
                variant="outline"
                onClick={() => {
                  const answer = props.face.openSession?.(step.sessionId as string)
                  if (answer !== undefined && !answer.ok) {
                    props.onFailure(answer.message ?? t('linkSessionGone'))
                  }
                }}
              >
                {info.title === undefined ? t('linkOpenSession') : t('linkOpenSessionFor', { title: info.title })}
              </Button>
            )
          })}
          {canOpen || sessions.length === 0 ? null : (
            <span className={CLS.chainDetail}>{t('sessionNavMissing')}</span>
          )}
          {task.zone === 'live' && (
            <Button
              size="sm"
              variant="ghost"
              disabled={props.busy === true}
              onClick={() => { props.onRun(async face => await face.cancel(task.key)) }}
            >
              {t('remedyCancel')}
            </Button>
          )}
          {task.zone !== 'live' && task.remedy === 'fix-config' && (
            <Button size="sm" variant="ghost" onClick={props.face.openRules}>{t('remedyFixConfig')}</Button>
          )}
          {task.zone !== 'live' && task.remedy === 'retry' && (
            <Button
              size="sm"
              variant="outline"
              disabled={props.busy === true}
              onClick={() => { props.onRun(async face => await face.retry(task.key)) }}
            >
              {t('remedyRetry')}
            </Button>
          )}
          {task.zone === 'fresh' && (
            <Button
              size="sm"
              variant="outline"
              disabled={props.busy === true}
              onClick={() => { props.onRun(async face => await face.markSeen(task.key)) }}
            >
              {t('remedySeen')}
            </Button>
          )}
          {(task.zone === 'fresh' || task.zone === 'done') && (
            <>
              <Button
                size="sm"
                variant="ghost"
                disabled={props.busy === true}
                onClick={() => { props.onRun(async face => await face.snooze(task.key, new Date(Date.now() + 3_600_000).toISOString())) }}
              >
                {t('remedySnoozeHour')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={props.busy === true}
                onClick={() => { props.onRun(async face => await face.snooze(task.key, new Date(Date.now() + 86_400_000).toISOString())) }}
              >
                {t('remedySnoozeDay')}
              </Button>
            </>
          )}
          {(task.zone === 'act' || task.zone === 'fresh') && (
            <Button
              size="sm"
              variant="ghost"
              disabled={props.busy === true}
              onClick={() => { props.onRun(async face => await face.close(task.key)) }}
            >
              {t('remedyClose')}
            </Button>
          )}
          {task.zone === 'done' && (
            <Button
              size="sm"
              variant="ghost"
              disabled={props.busy === true}
              onClick={() => { props.onRun(async face => await face.reopen(task.key)) }}
            >
              {t('remedyRestore')}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  )
}

/**
 * The board page: the read, then the draw.
 *
 * A component rather than a hook called inside the shell, because a hook at the
 * shell's top level would poll the engine even while the user is on another
 * view. Mounting is the thing that turns the poll on.
 * @param props.face - the engine and the session roster.
 * @param props.t - the translate seat.
 * @returns the board.
 */
export function BoardPage(props: { readonly face: BoardFace; readonly t: Translate }): ReactNode {
  const { data, reload } = useBoardData(props.face, props.t)
  return <BoardView face={props.face} t={props.t} data={data} reload={reload} />
}

/** One figure in the strip: dot, number, name. */
function Stat(props: {
  readonly label: string
  readonly value: number
  readonly dot: 'idle' | 'ongoing' | 'done' | 'error'
}): ReactNode {
  return (
    <div className={CLS.stat}>
      <StateDot state={props.dot} />
      <span className={CLS.statValue}>{props.value}</span>
      <span className={CLS.statLabel}>{props.label}</span>
    </div>
  )
}

export type { BoardData }
