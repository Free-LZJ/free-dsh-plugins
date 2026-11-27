/**
 * 「一条能力」的完整契约：除了被看见，它还能被调用、能认领等待。
 *
 * 目录（{@link ./protocol.ts}）只消费元数据；**能调用**才需要这里的 `run`，**能认领
 * 等待**才需要 `wait`。分开的理由是安全：能看见 ≠ 能调用（见 README）。
 *
 * @module @free-lzj/dsh-workbench/abilities/contract
 */

import type { AbilityGroup, AbilityParam } from './protocol.ts'

/** 一次能力调用的入参：模型/工作流给的散装 JSON。 */
export type AbilityInput = Readonly<Record<string, unknown>>

/** 一次能力调用的结果。 */
export interface AbilityResult {
  readonly ok: boolean
  /** 一句人话：做成了什么、为什么没成。 */
  readonly detail: string
  /** 结构化产出（可选）。 */
  readonly output?: Readonly<Record<string, unknown>>
}

/** 等待探针的结论；与 decision 的 `WaitVerdict` 同形，避免两边各造一套。 */
export interface AbilityWaitVerdict {
  readonly ready: boolean
  readonly status?: 'running' | 'idle'
  readonly payload?: Readonly<Record<string, unknown>>
}

/** 一条能力。 */
export interface Ability {
  /** 稳定 id；也用作工作流动作的 `kind`。 */
  readonly id: string
  readonly title: string
  readonly group: AbilityGroup
  /** 一句话介绍（页面显示）。 */
  readonly summary: string
  /** 参数的 JSON Schema 或参数 map；页面只画摘要。 */
  readonly params?: unknown
  /** 能不能当工作流动作。 */
  readonly callable?: boolean
  /** 干活；没有就是只读条目。 */
  run?(input: AbilityInput): Promise<AbilityResult>
  /**
   * 认领一类等待令牌。
   *
   * 引擎先问任务自己的连接器，不认识的再问登记在引擎上的探针——这条通路就是
   * 「邮件触发的任务等一个会话」能醒来的原因。
   */
  readonly wait?: {
    /** 认领的令牌前缀，如 `session:`。 */
    readonly prefix: string
    probe(wait: { readonly token: string; readonly detail: string }, task: unknown): Promise<AbilityWaitVerdict | undefined>
  }
  /** 这个能力需要会话上下文（没有 Agent 时调用会被拒）。 */
  readonly needsAgent?: boolean
}

/** 参数摘要：把任意形态的 schema 收成一行行。 */
export type AbilityParamSummary = readonly AbilityParam[]
