/**
 * 节点图的形状：一张流程、一个节点、一条出边，以及运行时共享的上下文。
 *
 * 与 `types.ts` 的 `Rule` 是两代模型：规则是「列表 + then 数组」，控制流藏在
 * `priority` 排序里；这里是**显式的图**——节点有 id、有出边、可以扇出与汇合，动作
 * 与条件都是节点。两者的分界见 `docs/rules-orchestration-analysis.md`。
 *
 * 这个模块只有类型：解析、执行、布局各自在自己的文件里。
 *
 * @module @free-lzj/dsh-decision/flow/types
 */

import type { ConditionSpecLike } from '../registry.ts'
import type { FailureKind } from '../task/node.ts'
import type { Task } from '../task/record.ts'

export type { FailureKind }

/* ─────────────────────────────── 图的形状 ─────────────────────────────── */

/** 一张流程图。一个 rules.yml 可以有多张（`flows: []`）。 */
export interface Flow {
  readonly id: string
  readonly name: string
  /** 归属连接器；决定条件与动作的词表。`'*'` 表示收所有连接器的事件。 */
  readonly connector: string
  /**
   * 归属的事件触发器 id（`mail:new`）；事件流用它做路由。
   *
   * 子工作流没有这个字段——它由 `workflow` 节点按 id 调用，不接事件。
   */
  readonly trigger?: string
  /**
   * 一句话简介：这张图干什么用。
   *
   * 事件流里的 `workflow` 节点靠它把「调了哪个子工作流」说成人话——只有名字（`name`）
   * 的时候，十一个分支在图上仍然分不清谁是谁。
   */
  readonly description?: string
  /**
   * 流程级常量 / 入参的声明。
   *
   * 与 `start` 节点 `config.params` 合并成同一个 `flow.*` 命名空间：常量写默认值，
   * 调用方传入的入参由 `start` 声明。节点引用一律写 `flow.<name>`。
   */
  readonly params?: readonly FlowParamSpec[]
  readonly nodes: readonly FlowNodeSpec[]
}

/**
 * 流程级常量 / 入参的一条声明。
 *
 * `default` 是常量值；`required` 表示必须由调用方 `pass` 进来（子工作流入参）。
 */
export interface FlowParamSpec {
  readonly name: string
  readonly label?: string
  readonly required?: boolean
  readonly default?: string
}

/**
 * 节点入参：键 → 引用表达式。
 *
 * 引用只有三种写法：
 *
 * - `event.<key>`：事件字段（由 `trigger` 节点的 `outputs` 声明）
 * - `flow.<key>`：流程级常量 / 入参（由 `flow.params` 或 `start` 节点的 `config.params` 声明）
 * - `<nodeId>.<key>`：某个**上游**节点的出参
 *
 * 键必须与引用末段同名（`subject: event.subject`）。这不是洁癖：执行期模板占位符
 * 直接读 `vars[键]`，同名意味着声明不改变运行期行为，只把「用了什么」写下来。
 */
export type NodeInputs = Readonly<Record<string, string>>

/** 节点出参的声明。 */
export interface NodeOutputDecl {
  /** 是否落盘。缺省 true（写 `vars`）；false 写 `memory`，挂起恢复后为空。 */
  readonly persist?: boolean
  readonly label?: string
}

/** 图上的一个节点。 */
export interface FlowNodeSpec {
  readonly id: string
  /** 节点类型：内置控制流 kind，或连接器注册的动作 kind。 */
  readonly type: string
  /** 节点配置；字段由节点类型的 `config` schema 声明。 */
  readonly config?: Readonly<Record<string, unknown>>
  /**
   * 本节点用到的入参：键 → 引用表达式。见 {@link NodeInputs}。
   *
   * `config` 里的每个 `{占位符}`、每条出边条件里的 `field` 都必须在这里声明，
   * 保存时校验（`flow/check.ts`）。
   */
  readonly inputs?: NodeInputs
  /**
   * 本节点产出的变量：键 → 声明。
   *
   * 缺省取节点类型自己声明的 `outputs`；写在这里表示「这张图里它实际产出这些」，
   * 下游节点的 `inputs` 只能引用这里（或类型声明）出现过的键。
   */
  readonly outputs?: Readonly<Record<string, NodeOutputDecl>>
  /** 出边。缺省 = 终止节点。 */
  readonly out?: readonly FlowEdgeSpec[]
  /**
   *
   * 同一个 `type` 可以有多套实现（`session` 能开真会话，也能只调一次模型），选哪个
   * 由这里说。缺省取节点类型声明的第一个 runner。
   */
  readonly runner?: string
  /**
   * 渲染坐标。**人拖拽过才有，agent 不写**。
   *
   * 它是渲染信息而不是结构：缺了就由 `layout.ts` 补位，不会因为新增一个节点把整张
   * 图重排。
   */
  readonly pos?: { readonly x: number; readonly y: number }
  /** 关掉这个节点：执行时跳过，图上显示为灰。缺省为启用。 */
  readonly enabled?: boolean
  /** 图上显示的名字；缺省用节点类型的 label。 */
  readonly label?: string
  /**
   * 图上显示的第二行说明；缺省用它引用的工作流的 `description`。
   *
   * `label` / `desc` 都是**渲染信息**，不参与执行：改它不会改变谁被调用。
   */
  readonly desc?: string
  /**
   * 复合节点自己的子图（目前只有 loop 用）。
   *
   * 内联而不是引用另一张图：循环体通常只有两三个节点，拆成独立流程会让人在两个页面
   * 之间来回看。子图**不参与主图的边**，只由承载它的节点执行。
   */
  readonly body?: { readonly nodes: readonly FlowNodeSpec[] }
}

/** 一条出边。 */
export interface FlowEdgeSpec {
  /** 目标节点 id。 */
  readonly to: string
  /**
   * 条件。为空即无条件。
   *
   * `switch` 的每个分支都带条件，最后一条不带的是兜底；其余节点只走一条无条件出边。
   */
  readonly when?: readonly ConditionSpecLike[]
  /**
   * 扇出/汇合标记。
   *
   * `fork` 表示这条边与兄弟边**同时**走（并行扇出）；缺省是顺序的单条边。
   * 汇合不需要标记：一个节点的所有入边都满足，它才进就绪队列。
   */
  readonly mode?: 'fork'
}

/* ─────────────────────────────── 节点类型 ─────────────────────────────── */

/** 属性面板的字段类型。 */
export type ConfigFieldType = 'string' | 'text' | 'number' | 'boolean' | 'enum' | 'json' | 'names'

/** 一个配置字段的声明。 */
export interface ConfigField {
  readonly type: ConfigFieldType
  readonly label?: string
  readonly required?: boolean
  readonly default?: unknown
  /** `enum` 必填。 */
  readonly options?: readonly { readonly value: string; readonly label: string }[]
  readonly placeholder?: string
  /** 一句话说明，面板显示在字段下方。 */
  readonly hint?: string
  /** 该字段支持 `{var}` 占位符；面板据此提示可用变量。 */
  readonly template?: boolean
}

/** 一张节点的配置表。缺省表示这个节点没有可配字段（面板退化为 JSON 编辑）。 */
export type ConfigSchema = Readonly<Record<string, ConfigField>>

/** 一套实现。同一个节点类型可以有多个，用 `spec.runner` 选。 */
export interface RunnerSpec {
  readonly id: string
  readonly label: string
  /** 这套实现额外的配置字段；面板切换 runner 时按它重渲染。 */
  readonly config?: ConfigSchema
}

/** 节点产出的一个变量。 */
export interface OutputSpec {
  readonly key: string
  /**
   * 是否落盘。缺省 true（写进 `vars`）。
   *
   * `false` 表示写进 `memory`：正文、HTML 这类大体积或敏感数据，任务落盘时丢弃，
   * 因此重放与挂起恢复后它为空。见 `docs/rules-orchestration-analysis.md` 的上下文分层。
   */
  readonly persist?: boolean
  readonly label?: string
}

/** 节点的类别。只有三类：动作里有成本的也算动作。 */
export type NodeGroup = 'trigger' | 'control' | 'action'

/* ─────────────────────────────── 执行 ─────────────────────────────── */

/** 求值一组条件；由执行器注入，因为条件词表属于连接器。 */
export type ConditionEvaluator = (
  when: readonly ConditionSpecLike[],
  context: FlowContext,
) => Promise<boolean>

/** 一次执行能读到、能写进去的一切。节点之间**不直接传参**，只通过它交互。 */
export interface FlowContext {
  /** 事件投影，只读，落盘。例：`{ subject, from, repo }`。不含邮件正文。 */
  readonly event: Readonly<Record<string, string>>
  /** 节点产出，落盘。label、sessionId 这类小数据。 */
  readonly vars: Record<string, unknown>
  /** 节点产出，**不落盘**。正文、HTML、附件列表。 */
  readonly memory: Record<string, unknown>
  /** 跨节点事实，落盘。分类结果放这里。 */
  readonly facts: { label?: string; confidence?: number }
  /** 本次执行属于哪个任务与哪张流程。 */
  readonly taskId: string
  readonly flowId: string
  readonly runId: string
  /**
   * 这次执行属于哪个任务的全量视图。
   *
   * 执行期数据，不进快照：动作节点要靠它取标题、模板变量与连接器端口。省略时表示
   * 这一步不需要任务上下文（控制流节点就不需要）。
   */
  readonly task?: Task
  /** 连接器挂上来的端口；动作节点按需取自己那份。 */
  readonly ports?: Readonly<Record<string, unknown>>
  /**
   * 条件求值。控制流节点用它，执行器注入。
   *
   * 核心不认识「邮件的 from 条件长什么样」，所以这个能力必须从外面来；缺省时条件
   * 一律判不成立（不是崩溃——那样一张图只因为没接求值器就跑不了）。
   */
  readonly evaluate?: ConditionEvaluator
  /**
   * 跑一段子图（loop 用）。由执行器注入——复合节点不该自己去实现一遍调度。
   *
   * 子图与主图共享 ars / acts / memory，但进度独立：子图跑完一轮，主图的
   * 进度不受影响。
   */
  /**
   * 跑一个旧式动作（ActionNode）：`adapt.ts` 造的节点用它，于是撤销窗口、延迟排队、
   * 试运行、唤醒信号、引擎时钟这些**由 runner 管**的能力在图上也一样有。
   *
   * 这不是可选能力：缺它时动作节点直接判 config 失败（见 `flow/adapt.ts`）。曾经这里
   * 有一条「就地拼 TaskContext」的降级路径，子图因此静默丢掉上面这些能力。
   */
  readonly executeAction?: (
    kind: string,
    spec: FlowNodeSpec,
    context: FlowContext,
  ) => Promise<{
    readonly ok: boolean
    readonly detail: string
    readonly failure?: FailureKind
    readonly sessionId?: string
    /** 这一格产出的变量；由执行器写进 {@link FlowContext.vars}。 */
    readonly output?: Readonly<Record<string, unknown>>
    /** 动作要等外部回信：交回执行器挂起，而不是当作做完。 */
    readonly wait?: SuspendSpec
  }>
  readonly runSubflow?: (nodes: readonly FlowNodeSpec[], context: FlowContext) => Promise<{
    readonly ok: boolean
    readonly detail: string
    /** 子图为什么失败；config / fatal 表示不该重试。 */
    readonly failure?: FailureKind
  }>
  /**
   * 跑一个**命名的工作流**（`workflows/<id>.yml`）。
   *
   * 与 `runSubflow` 的区别：那个跑的是同一张图里内嵌的一段（loop 用），这里跳进另
   * 一份文件。子工作流**只能看到调用方传下去的变量**——读不到主图的全量 `vars`，这是
   * 有意的：否则工作流之间会长出一张看不见的依赖网。传什么由节点的 `config.pass` 定。
   * @param workflowId - 工作流 id。
   * @param vars - 传下去的变量。
   * @param context - 调用方上下文，用来取 task / ports / 执行期能力。
   */
  readonly runWorkflow?: (workflowId: string, vars: Readonly<Record<string, unknown>>, context: FlowContext) => Promise<{
    readonly ok: boolean
    readonly detail: string
    readonly failure?: FailureKind
    /** 子工作流挂起了：把它「在等什么」连同进度一起交给父图。 */
    readonly wait?: SuspendSpec & { readonly nested?: { readonly flowId: string; readonly progress: FlowProgress } }
  }>
  /**
   * 恢复时交给挂起节点的载荷。
   *
   * 只在「这一轮被某个信号唤醒、且当前节点正是当初挂起的那个」时有值；其余时候
   * undefined。节点自己判断要不要用它。
   */
  readonly signal?: Readonly<Record<string, unknown>>
  /** 写一条节点记录。 */
  record(entry: NodeRecordInput): void
  log(line: string): void
}

/** 一条待落盘的节点记录；由执行器补 id 与时间后交给存储。 */
export interface NodeRecordInput {
  readonly nodeId: string
  readonly type: string
  readonly ok: boolean
  readonly detail: string
  /**
   * 这一格是在**哪张图**里跑的。
   *
   * 一次执行会跨图（事件流 `mail-new` 调子工作流 `promo`），光有 `nodeId` 分不清哪张图：
   * `trigger` / `route` / `end` 这些 id 每张图都有。有了它，画布才能只标「这张图里跑过的
   * 方块」，页面才能说「这条执行走过哪几张图」。
   */
  readonly flowId?: string
  readonly failure?: FailureKind
  readonly sessionId?: string
  /** 结构化证据；**不得包含 `memory` 层的内容**。 */
  readonly data?: Readonly<Record<string, unknown>>
}

/** 一次失败的性质，决定还能做什么：去改配置 / 再试一次 / 只能放弃。 */

/** 挂起：这一轮停在这里，等信号再继续。 */
export interface SuspendSpec {
  readonly on: 'event' | 'human' | 'timer'
  /** `on: 'timer'` 时的到期时间（ISO）。 */
  readonly dueAt?: string
  /** 恢复时交给节点的载荷。 */
  readonly resume?: Readonly<Record<string, unknown>>
  /** 给人看的一句话：在等什么。 */
  readonly detail: string
  /**
   * 唤醒令牌：恢复入口按它找到「在等哪一次」。
   *
   * 节点知道等的是什么（某个会话、某张工单），所以令牌由节点给；不给时执行器按
   * `任务:节点:第几次挂起` 造一个，保证同一条链上的多次挂起不会互相唤醒。
   */
  readonly token?: string
}

/**
 * 落盘的「在等什么」。
 *
 * 只有 {@link SuspendSpec} 不够：恢复时要按令牌找回这条任务，还要知道等的是谁、
 * 什么时候算超时、子工作流停在哪一格。这些都得跟着进度一起存，否则进程重启后
 * 挂起就变成一条永远不动的记录。
 */
export interface PendingWait {
  readonly nodeId: string
  readonly on: 'event' | 'human' | 'timer'
  /** 唤醒令牌；由节点的 `suspend.token` 给，缺省由执行器生成。 */
  readonly token: string
  /** 超时时间（ISO）；到点由到期扫描判超时。 */
  readonly dueAt?: string
  /** 唤醒时交给节点的载荷。 */
  readonly resume?: Readonly<Record<string, unknown>>
  readonly detail: string
  /** 子工作流停在里面：恢复时先让它续跑，跑完再回到这一格。 */
  readonly nested?: { readonly flowId: string; readonly progress: FlowProgress }
}

/** 节点跑完的回答。 */
export type NodeResult =
  | {
      readonly ok: true
      readonly detail: string
      /** 产出的变量；按节点类型声明的 `outputs` 分派到 `vars` 或 `memory`。 */
      readonly output?: Readonly<Record<string, unknown>>
      /** 只走这些出边；缺省走全部。 */
      readonly next?: readonly string[]
      /** 建出的会话 id，链上会补一格。 */
      readonly sessionId?: string
      /** 回滚闭包；改了外部世界就登记。 */
      readonly undo?: () => Promise<void>
    }
  | {
      readonly ok: true
      /** 挂起：这一轮停在这里，等信号再继续。说明在 `suspend.detail` 里。 */
      readonly suspend: SuspendSpec & {
        /** 子工作流停在里面：它的进度要跟着一起存，恢复时先续跑它。 */
        readonly nested?: { readonly flowId: string; readonly progress: FlowProgress }
      }
    }
  | {
      readonly ok: false
      readonly detail: string
      readonly failure?: FailureKind
      readonly next?: readonly string[]
      readonly sessionId?: string
    }

/**
 * 一种节点。
 *
 * 核心只提供这个接口与注册表：触发、分支、动作、循环全是它的实现。差别只在
 * `config`（声明长什么样）与 `run`（做什么）。
 */
export interface FlowNode {
  readonly type: string
  readonly label: string
  readonly group: NodeGroup
  /** 会不会改外部世界；撤销窗口与「不可撤销」提示据此判定。 */
  readonly sideEffect?: boolean
  /**
   * 这一格由「动作执行通道」（`executeAction`）记账。
   *
   * 执行器据此不再记第二格：动作那一格里要放 actionIndex、延迟的先行记录，并在到期时
   * 回填——只有通道那一方拿得到那一格的 id。通道没注入时执行器照常记（那一格是「不能
   * 执行」），所以看板不会因为能力缺失而空白一片。
   */
  readonly recordsInChannel?: boolean
  /** 属性面板据此生成表单；缺省退化为 JSON 编辑。 */
  readonly config?: ConfigSchema
  /** 产出的变量键；解析期据此检查 `{var}` 有没有生产者。 */
  readonly outputs?: readonly OutputSpec[]
  /** 可换实现的节点列出候选；`spec.runner` 选其中一个。 */
  readonly runners?: readonly RunnerSpec[]
  /**
   * 跑一次。
   * @param spec - 图上的那个节点（含 `config` 与 `runner`）。
   * @param context - 这次执行的共享上下文。
   */
  run(spec: FlowNodeSpec, context: FlowContext): Promise<NodeResult>
}

/* ─────────────────────────────── 进度 ─────────────────────────────── */

/** 一轮执行跑到哪了。随 Run 落盘，用于挂起恢复与崩溃续跑。 */
export interface FlowProgress {
  /** 已执行完的节点 id。 */
  readonly done: readonly string[]
  /** 已满足的边，形如 `from->to`。 */
  readonly satisfied: readonly string[]
  /** 待执行队列（已就绪但还没跑的节点）。 */
  readonly ready: readonly string[]
  /**
   * 这一批正在跑的节点。
   *
   * 只在「已交给节点、节点还没返回」这段时间里有值：画布靠它点亮「正在进行」，
   * 而 `done` 要等节点返回后才更新，光有 `ready` 看不出是「在跑」还是「刚排上队」。
   * 崩溃重启时这一栏可能残留——那是上一轮没跑完的证据，续跑时会重新排进 `ready`。
   */
  readonly running?: readonly string[]
  /** 停在哪里；没有挂起时为 undefined。 */
  readonly suspendedAt?: string
  /** 在等什么；与 `suspendedAt` 同生同灭。 */
  readonly pending?: PendingWait
  /** 这一轮挂起过几次；用于挡住死循环。 */
  readonly suspends: number
}

/** 一次执行的结果。 */
export interface FlowResult {
  /**
   * 这一轮怎么收场。
   *
   * 只可能是 done / skipped / failed / suspended 之一——**失败即停**：节点一失败，这一轮
   * 就以 failed 收场，不再走任何出边，所以执行器不会再产出 partial。类型里留着 partial
   * 是因为旧记录里有它（重试、历史轮次反推都会读到）。
   */
  readonly status: 'done' | 'partial' | 'skipped' | 'failed' | 'suspended'
  /** 挂起时的进度；否则等于跑完的进度。 */
  readonly progress: FlowProgress
  /** 命中的第一个带条件的节点说明（给人看）。 */
  readonly matched?: string
  /** 执行器自身出错时的说明（流程本身是好的）。 */
  readonly error?: string
  /** 失败的性质（config / transient / fatal）；子工作流用它把原因交给父图。 */
  readonly failure?: FailureKind
  /**
   * 失败那一格的原话。
   *
   * 子图（循环体、子工作流）跑挂了，父图只知道「failed」，看板上就成了
   * 「第 1 轮失败：failed」「工作流 github：failed」——真正的原因（脚本退出码、
   * 缺哪个入参）全丢在子图里。失败即停之后不再有后续节点去补说明，这一句是
   * 唯一的线索，必须往上传。
   */
  readonly failureDetail?: string
}
