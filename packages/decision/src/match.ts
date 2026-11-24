/**
 * Rule matching, in the kernel: "do all of this rule's conditions hold?"
 *
 * Three things make this worth moving out of a connector even though it is short:
 *
 * - **The lazy body read is generic.** A body fetch is the expensive step on every
 *   connector, and the rule that decides whether it is needed belongs to the condition
 *   (`needsBody` / `needsBodyFor`), not to the caller. Getting this wrong costs one
 *   round trip per rule.
 * - **One unmatched condition ends the rule, and the reason is logged.** A rule that
 *   uses a condition kind this deployment does not have is a *configuration* answer,
 *   not a silent "no".
 * - **The context is built per condition**, so a connector can attach its own ports
 *   (a classifier, a cache) without the kernel knowing what they mean.
 *
 * @module @free-lzj/dsh-decision/match
 */

import type { Condition, ConditionSpecLike } from './registry.ts'

/** What a matching pass carries between conditions. */
export interface MatchState {
  /** Fetched lazily, once per pass, and only when a condition asks for it. */
  body?: string
}

/** Everything one matching pass needs from the connector. */
export interface MatchPlan<TSpec extends ConditionSpecLike, TContext, TKind extends string> {
  /**
   * 只要求「按 kind 取一个实现」。
   *
   * 不是 `ConditionRegistry` 本身，因为注册表有两个（旧的按连接器单例，新的带
   * owner 冲突检测），而匹配逻辑不该关心实现用的是哪一个。
   */
  readonly conditions: { get(kind: TKind): Condition<TSpec, TContext, TKind> | undefined }
  /** Build the context for one condition; `state` is the same object across the pass. */
  readonly context: (state: MatchState) => TContext
  /** Fetch the body; called at most once per pass. */
  readonly readBody: () => Promise<string>
  /** One line when a rule cannot be evaluated at all. */
  readonly log: (line: string) => void
  /**
   * 某条条件判为不成立时的回调（可以不给）。
   *
   * 匹配结果本身不变：这个钩子只服务「要解释为什么」的调用方——试跑要给用户看是哪
   * 一条条件、哪种 kind 挡住的，而不是一句笼统的「有条件的判为不成立」。
   * @param info - 没通过的那条条件、它的下标，以及它的 kind 在本部署是否存在。
   */
  readonly onMiss?: (info: { readonly spec: TSpec; readonly index: number; readonly unknown: boolean }) => void
}

/**
 * Check every condition of one rule.
 *
 * Short-circuits on the first condition that does not hold — a rule with four conditions
 * should not pay for the body when the first one already said no.
 * @param rule - the rule to evaluate; only `name` and `when` are read.
 * @param plan - the condition registry and the connector's context builder.
 * @returns true when every condition held.
 */
export async function ruleMatches<TSpec extends ConditionSpecLike, TContext, TKind extends string>(
  rule: { readonly name: string; readonly when: readonly (TSpec & { readonly kind: TKind })[] },
  plan: MatchPlan<TSpec, TContext, TKind>,
): Promise<boolean> {
  const state: MatchState = {}
  for (const [index, spec] of rule.when.entries()) {
    const condition = plan.conditions.get(spec.kind)
    if (condition === undefined) {
      plan.log(`规则「${rule.name}」用了本部署没有的条件 ${String(spec.kind)}，判为不命中`)
      plan.onMiss?.({ spec, index, unknown: true })
      return false
    }
    // 正文只在该条件**真的**用得上时才取：`needsBody` 是「总是要」，
    // `needsBodyFor` 是「看配置」。
    if ((condition.needsBody || condition.needsBodyFor?.(spec) === true) && state.body === undefined) {
      state.body = await plan.readBody()
    }
    const matched = await condition.test(spec, plan.context(state))
    if (!matched) {
      plan.onMiss?.({ spec, index, unknown: false })
      return false
    }
  }
  return true
}
