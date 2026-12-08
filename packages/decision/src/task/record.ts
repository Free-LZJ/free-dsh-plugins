/**
 * 任务与节点记录：工作台唯一的「发生过什么」。
 *
 * 一个 {@link Task} 是一个事件被触发器选中后的实体；它的 `nodes` 就是那条链，按发生
 * 顺序排。**会话是链上的一个节点**（`kind: 'session'`），不是动作身上的一个字段——
 * 这样"点进去看它在说什么"与"它属于哪件事"是同一份数据。
 *
 * 设计上刻意保留三件事：
 *
 * 1. **`key` 是任务身份**，由触发器给出。同一件事的第二封信、重试、后续动作都归到
 *    同一个 `key`，因此看板上永远只有一张卡。聚合从浏览器搬回这里，前端不再猜。
 * 2. **`data` 是节点的结构化证据**（事件摘要、分类标签、规则 id、动作配置），给重放
 *    与「展开看它到底做了什么」用。`detail` 只是给人看的一行字，不该被机器解析。
 * 3. **状态分成两条互不覆盖的轴**：{@link RunPhase} 是引擎写的「这一轮走到哪」，
 *    {@link Handling} 是人写的「我看过了吗」。它们必须分开——旧模型把两者塞进同一个
 *    `status`/`acknowledged` 组合里，于是「在跑」和「待办」互相遮住：一条已经闭环的
 *    历史任务会被画成待办，一条真在等的任务又因为没人点过而被当成"新的"。轴一只有一个
 *    写入者（执行器），轴二只有一个写入者（人的操作），谁也不必推断对方。
 *
 * @module @free-lzj/dsh-decision/task/record
 */

import type { FailureKind } from './node.ts'
import type { TaskEvent } from './event.ts'
import type { FlowProgress } from '../flow/types.ts'

/* ─────────────────────────────── 轴一：走到哪 ─────────────────────────────── */

/**
 * 一次失败的性质——它决定人**还能做什么**。
 *
 * - `config`：重试没用，必须去改配置（没有挂载的能力、缺的字段、没实现的动作）；
 * - `transient`：外部世界暂时不配合（连接断了、文件被占用），重试有意义；
 * - `input`：这条事件本身的内容不足以继续（认不出来的载荷），要人补或换一条；
 * - `internal`：上面的都不是——执行器自己的意外。**判不准时落这里**，不落 `config`：
 *   把意外说成"去改配置"会让人白改一圈。
 */
export type { FailureKind }

/** 一次失败的完整证据：哪一格、什么原因、属于哪类。 */
export interface Failure {
  readonly kind: FailureKind
  /** 失败的格子（图上的节点 id，或 `trigger` / `rule` 这类链上位置）。 */
  readonly node: string
  /** 原话；界面直接展示，不再加工。 */
  readonly message: string
}

/**
 * 等待方主动报上来的进度（会话每轮结束时调工具上报一次）。
 *
 * 只是给人看的：它**不改变等待**，也不代表完成。完成仍以 {@link WaitStop} 之外的
 * `ready` 信号为准——把"报了进度"当"干完了"正是这次要修的错。
 */
export interface WaitProgress {
  /** 上报方自己的状态词（例如 `working`）。 */
  readonly status: string
  /** 一句话进度；界面直接展示。 */
  readonly detail?: string
  /** 上报时间（ISO）。 */
  readonly at?: string
}

/**
 * 等待的主体明确停下了：被用户停止、被父级取消、被宿主中断。
 *
 * **不是失败**：这一格留在等待里，人得自己决定继续还是放弃；引擎不自动判超时，
 * 也不把它算成完成。
 */
export interface WaitStop {
  /** 停止原因：`user` 是用户手动停止，其余是系统中断。 */
  readonly reason: string
  /** 给人看的一句话。 */
  readonly detail?: string
  /** 停止发生的时刻（ISO）。 */
  readonly at?: string
}

/** 在等什么。判别字段是 `on`，不是若干可空的平铺字段。 */
interface WaitBase {
  /** 唤醒令牌；恢复入口按它找到"在等哪一次"。 */
  readonly token: string
  /** 给人看的一句话。 */
  readonly detail: string
  /** 超时时间（ISO）。到点仍没等到 → 这一轮以 `failed.transient` 收场。 */
  readonly deadline?: string
  /** 等待方上报的进度；只有人会读它。 */
  readonly progress?: WaitProgress
  /** 等待方已经停下：不再自动判超时，等人处理。 */
  readonly stopped?: WaitStop
}

/** 等一个会话干完（或一个外部主体给出回信）。 */
export interface SessionWait extends WaitBase {
  readonly on: 'session'
  /** 在等的会话。点了能跳过去看它在说什么。 */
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
  /** 到点时间（ISO）；到点唤醒这一轮。 */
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

/**
 * 一轮执行走到哪了。**引擎写、其他人只读**。
 *
 * 一张卡在任何一个时刻只处于这四态之一，且转换方向固定：queued → running →
 * waiting ↔ running → settled。`settled` 之后只有 `retry` 会再开一轮（新 runId），
 * 而历史那一轮的记录不动。
 */
export type RunPhase = QueuedPhase | RunningPhase | WaitingPhase | SettledPhase

/* ─────────────────────────────── 轴二：人处理了没 ─────────────────────────────── */

/** 还没看一眼。 */
export interface UnseenHandling {
  readonly kind: 'unseen'
}

/** 看过了，但还没收拾。仍占「待一看」那一列，不会因为没有后续动作而消失。 */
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

/**
 * 人对一条任务的处理态度。**只有人的操作会改它**——引擎永远不写。
 *
 * 与 {@link RunPhase} 分开的理由：一条跑完的任务是"succeeded + unseen"（等人看），
 * 一条失败的任务是"failed + closed"（人认了、不修了）。合成一个字段就会被迫在
 * "跑完了没"与"我处理了没"之间做假二选一。
 */
export type Handling = UnseenHandling | SeenHandling | SnoozedHandling | ClosedHandling

/* ─────────────────────────────── 链上的记录 ─────────────────────────────── */

/** 链上的一格。 */
export interface TaskNodeRecord {
  readonly id: string
  /** `trigger` | `switch` | `classify` | 动作 kind | `session`。 */
  readonly kind: string
  /**
   * 它在**图上的节点 id**（不是类型）。kind 说「这是什么动作」，这个说「图里的哪一个」。
   *
   * 有了它，看板和画布才能把一条执行记录标回具体的方块；没有就只能按类型猜，
   * 一个图里有 8 个 notify 时会全亮。
   */
  readonly nodeId?: string
  /** 这一格是在哪张图里跑的（事件流 / 子工作流）。跨图执行靠它分归属。 */
  readonly flowId?: string
  /** ISO 时间。 */
  readonly at: string
  readonly ok: boolean
  /** 给人看的一行；失败时含原因。 */
  readonly detail: string
  readonly failure?: FailureKind
  /** 它在命中规则的 `then` 里的位置；重放与回填用。 */
  readonly actionIndex?: number
  /** 只有会话节点（与建了会话的动作）才有。 */
  readonly sessionId?: string
  /**
   * 这一格属于第几轮执行。
   *
   * 同一件事可以发生多次（三条 PR 评论 = 三件事），每一轮是独立的执行。分组靠这个
   * 字段；没有它的旧记录归到默认那一轮，见 {@link runsOf}。
   */
  readonly runId?: string
  /** 结构化证据：事件摘要、分类标签、规则 id、动作配置、会话状态。 */
  readonly data?: Readonly<Record<string, unknown>>
}

/** 一轮执行。由 {@link runsOf} 从节点记录派生，不单独落盘。 */
export interface TaskRun {
  readonly id: string
  /** 这一轮的相位。当前那一轮直接用任务的 `phase`；历史轮从节点记录反推。 */
  readonly phase: RunPhase
  readonly startedAt: string
  readonly nodes: readonly TaskNodeRecord[]
}

/**
 * 把一个任务的节点记录按轮次分组。
 *
 * **派生而不是存储**：`runId` 已经在每一格上，再存一份 Run 数组就有两个真相。唯一的
 * 例外是当前这一轮的相位与进度——它们记的是「现在跑到哪了」，无法从节点反推，所以
 * 单独存（{@link Task.phase} / {@link Task.progress}）。历史轮只能从节点记录反推：
 * 有失败就是 failed，否则 succeeded。
 * @param task - 任务。
 * @returns 各轮执行，最新的在前。
 */
export function runsOf(task: Task): readonly TaskRun[] {
  const groups = new Map<string, TaskNodeRecord[]>()
  const loose: TaskNodeRecord[] = []
  for (const node of task.nodes) {
    if (node.runId === undefined) {
      loose.push(node)
      continue
    }
    const bucket = groups.get(node.runId)
    if (bucket === undefined) groups.set(node.runId, [node])
    else bucket.push(node)
  }
  // 没有 runId 的格子（任务创建时的触发器）归到**当前这一轮**，而不是自成一卷：
  // 它属于「这件事被接手」这个动作，不是另一轮执行。
  if (loose.length > 0) {
    const target = task.activeRunId ?? [...groups.keys()][0] ?? DEFAULT_RUN
    const bucket = groups.get(target)
    if (bucket === undefined) groups.set(target, [...loose])
    else groups.set(target, [...loose, ...bucket])
  }
  if (groups.size === 0) {
    return [{ id: DEFAULT_RUN, phase: task.phase, startedAt: task.at, nodes: [] }]
  }
  return [...groups.entries()]
    .map(([id, nodes]) => ({
      id,
      phase: settleFromNodes(nodes),
      startedAt: nodes[0]?.at ?? task.at,
      nodes,
    }))
    .sort((left, right) => right.startedAt.localeCompare(left.startedAt))
    .map((run, index) => (index === 0 ? { ...run, phase: task.phase } : run))
}

/**
 * 从节点记录反推一轮的结局。
 *
 * 只有历史轮会走到这里：它们没有存下来的相位，而失败即停意味着「本轮有一格 ok:false」
 * 就等价于「这一轮没跑成」。失败性质取该格自己的 `failure`，缺省落 `internal`——
 * 旧记录里有些失败没写性质，说成 config 会让人白改配置。
 * @param nodes - 这一轮的节点。
 * @returns 反推出来的相位（一定是 settled）。
 */
function settleFromNodes(nodes: readonly TaskNodeRecord[]): SettledPhase {
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const node = nodes[index]
    if (node === undefined || node.ok) continue
    return {
      phase: 'settled',
      at: node.at,
      outcome: {
        kind: 'failed',
        failure: {
          kind: node.failure ?? 'internal',
          node: node.nodeId ?? node.kind,
          message: node.detail,
        },
      },
    }
  }
  const last = nodes[nodes.length - 1]
  return { phase: 'settled', at: last?.at ?? '', outcome: { kind: 'succeeded' } }
}

/** 没有 `runId` 的旧记录归到这一轮。 */
export const DEFAULT_RUN = 'run-0'

/** 一条任务原本是什么形状（迁移留痕；界面可展示，逻辑不得据此判定）。 */
export interface MigratedFrom {
  /** 旧模型里的 `TaskStatus`。 */
  readonly status: string
  /** 旧模型里人有没有点过「看到了」。 */
  readonly acknowledged?: boolean
}

/** 一个任务。 */
export interface Task {
  readonly id: string
  /** 触发它的连接器；规则按它过滤（条件词表属于连接器）。 */
  readonly connector: string
  /** 谁接的；排障用。 */
  readonly triggerId: string
  /** 任务身份，由触发器给。 */
  readonly key: string
  /** 事件身份，由连接器给；`dedupeKey` 命中时用它找既有任务。 */
  readonly eventKey?: string
  readonly title: string
  /** ISO 时间。 */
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
  /**
   * 当前这一轮的流程位置。
   *
   * 只服务两件事：挂起后续跑、画布点亮。**看板不再从它推状态**——那是 `phase` 的
   * 职责。旧模型在这里读"有没有 pending"来判断是不是在等，等于让存储层的中间量
   * 承担状态机的判断权。
   */
  readonly progress?: FlowProgress
  /** 当前这一轮的 id；节点记录上的 `runId` 指向它。 */
  readonly activeRunId?: string
  /** 只由迁移写入；告诉我它原本是旧模型的哪种状态。 */
  readonly migratedFrom?: MigratedFrom
}

/**
 * 会话自己报上来的「这一轮干到哪了」。
 *
 * 这是唯一能把「会话这一格」判成完成的信号。宿主报空闲、这一轮正常结束都不算：
 * 会话可能只是停下来问问题，也可能被用户按了停止。所以会话每轮结束报一次，
 * 由它说自己完成没完成、结果是什么。
 */
export interface MilestoneReport {
  /**
   * `working` 只更新看板上的进度；其余三种结束这一格的等待。
   * `failed` 是「这活干不成」，`blocked` 是「卡住了要人做决定」。
   */
  readonly status: 'working' | 'done' | 'failed' | 'blocked'
  /** 一句话结果；`done` / `failed` 没有它就说不清「完成了什么/卡在哪」。 */
  readonly result?: string
  /** 结构化结果；并进唤醒载荷，后续节点可以当变量用。 */
  readonly data?: Readonly<Record<string, unknown>>
}

/** 上报的结果。 */
export interface MilestoneAck {
  readonly ok: boolean
  /** 一句人话：记下了、唤醒了，或者为什么没人接。 */
  readonly message: string
}

/** 连接器回写节点时要改的那几个字段。 */
export interface NodePatch {
  readonly detail?: string
  readonly ok?: boolean
  readonly failure?: FailureKind
  readonly data?: Readonly<Record<string, unknown>>
}

/** 任务状态的一次变化。相位与处理态度分属两条轴，不会同时被一个人改。 */
export interface TaskPatch {
  readonly phase?: RunPhase
  readonly handling?: Handling
  readonly undoableUntil?: string
  readonly updatedAt?: string
  /** 节点图执行器的进度；每跑一步回写一次。 */
  readonly progress?: FlowProgress
  /**
   * 这一轮到此刻算出来的变量（含节点产出）。
   *
   * 和 {@link progress} 一起回写：进度只说明「跑到哪一格」，变量才说明「那几格算出了
   * 什么」。两个存储实现都必须认这一项——漏掉的话跑起来一切正常，只是落盘的
   * `vars` 永远停在事件投影上。
   */
  readonly vars?: Task['vars']
  /** 当前这一轮的 id。 */
  readonly activeRunId?: string
}

/* ─────────────────────────────── 看板与规则页 ─────────────────────────────── */

/** 一个连接器在看板上长什么样。 */
export interface TaskConnectorInfo {
  readonly id: string
  readonly label: string
  readonly directions: readonly ('in' | 'out')[]
  readonly implemented: boolean
  readonly note?: string
  /**
   * 它参不参与规则。
   *
   * 关掉一个连接器 = 撤掉它的触发器与动作注册，但**不卸载插件**：邮件面板还开着，
   * 只是规则不再从它的事件里派活。这是「面板」与「规则」分开的落点。
   */
  readonly enabled: boolean
  /** 它注册的触发器 id，给连接器页展示「能接什么事件」。 */
  readonly triggers: readonly string[]
  /** 它注册的动作 kind，给规则页提示可用动作。 */
  readonly actions: readonly string[]
}

/** 看板与规则页读的那份快照。 */
export interface TaskState {
  readonly tasks: readonly Task[]
  readonly connectors: readonly TaskConnectorInfo[]
  /** 规则文件视图（不含原文，原文由规则页单独读）。 */
  readonly revision: number
}
