/**
 * 工作台自己发起的一次执行，作为可查看、可管理的一行。
 *
 * 会话只是其中一种：一封邮件触发的分类调用（llm）与派单会话一样都是「工作台
 * 让它跑起来的东西」。两者共用一行记录，因为它们在界面上的位置、状态与可做的
 * 动作是同一套：打开、停止、归档。
 *
 * @module @free-lzj/dsh-workbench/runs/types
 */

/** 执行体的两种形态。 */
export type RunKind = 'session' | 'llm'

/** 一行执行体当下的状态。 */
export type RunState = 'running' | 'waiting' | 'done' | 'failed' | 'stopped'

/**
 * 这一行是谁、因为什么发起的。
 *
 * 归属不是装饰：同一张规则可能一天起十个会话，只有 taskId/flowId/nodeId 能回答
 * 「这一行是哪张图的哪个方块」。
 */
export interface RunOrigin {
  /** 发起方：规则、连接器、工具或界面。 */
  readonly source: string
  /** 归属任务；没有任务的一对一调用才缺省。 */
  readonly taskId?: string
  /** 那张图（事件流/子工作流）。 */
  readonly flowId?: string
  /** 图上的节点。 */
  readonly nodeId?: string
  /** 命中的规则。 */
  readonly ruleId?: string
}

/** 落盘的一行。 */
export interface RunRecord {
  readonly id: string
  readonly kind: RunKind
  /** 行标题：会话标题或调用用途。 */
  readonly title: string
  readonly state: RunState
  /** 开始时间（ISO）。 */
  readonly at: string
  /** 最后一次变化（ISO）。 */
  readonly updatedAt: string
  /** 会话执行体才有。 */
  readonly sessionId?: string
  /** 工作区 id；未知时缺省。 */
  readonly workspace?: string
  /** 工作目录，列表里用它区分同名会话。 */
  readonly cwd?: string
  /** 调用用到的模型名。 */
  readonly model?: string
  /** 一行结果摘要。 */
  readonly detail?: string
  /** 失败原因；有它时列表层必须能看见。 */
  readonly failure?: string
  /** 是否由工作台隐藏（不进侧边栏）；权威在 runs-hidden.json，这里只是快照。 */
  readonly hidden?: boolean
  /** 该工作区是否属于工作台专属根；只有它为真时整块工作区才随行隐藏。 */
  readonly hideWorkspace?: boolean
  readonly origin: RunOrigin
}

/** runs.json 的落盘形状；版本号让下一次结构变化有迁移入口。 */
export interface RunsFile {
  readonly version: 1
  readonly runs: readonly RunRecord[]
}

/** 台账保留的最大行数；超出按开始时间淘汰最旧的已落定行，活跃行不受淘汰。 */
export const RUNS_LIMIT = 500

/** 一行刚发起时调用方提供的部分。 */
export interface RunStart {
  readonly kind: RunKind
  readonly title: string
  /** 缺省 running。 */
  readonly state?: RunState
  readonly sessionId?: string
  readonly workspace?: string
  readonly cwd?: string
  readonly model?: string
  readonly detail?: string
  readonly hidden?: boolean
  readonly hideWorkspace?: boolean
  readonly origin: RunOrigin
}

/** 对已有行的改动；只有给出的字段会变。 */
export interface RunPatch {
  readonly state?: RunState
  readonly title?: string
  readonly detail?: string
  readonly failure?: string
  readonly sessionId?: string
  readonly workspace?: string
  readonly hidden?: boolean
  readonly hideWorkspace?: boolean
}
