/**
 * 配置默认值、不可信配置收窄，以及连接器共用的文本工具。
 *
 * 规则文件的结构校验只在一次性的 v1 → v2 迁移里出现，见 `flow/legacy-rules.ts`；
 * 运行期读路径只认流程图。
 *
 * @module @free-lzj/dsh-decision/config
 */

import type { Rule } from './types.ts'

/** 撤销窗口的默认秒数。 */
export const DEFAULT_UNDO_WINDOW_SECONDS = 120
/** 命中记录默认保留多少条。 */
export const DEFAULT_RUN_HISTORY_LIMIT = 500
/** 命中记录默认保留多少天。 */
export const DEFAULT_RUN_RETENTION_DAYS = 30

/** 三个数字的合法区间。 */
export const MAX_UNDO_WINDOW_SECONDS = 24 * 60 * 60
export const MAX_RUN_HISTORY_LIMIT = 100_000
export const MAX_RUN_RETENTION_DAYS = 3650

/** 各字段的长度上限：这些都是一行字或一段约束，不是正文。 */
export const MAX_NAME_LENGTH = 120
export const MAX_MATCH_LENGTH = 400
export const MAX_PATTERN_LENGTH = 1000
export const MAX_INSTRUCTIONS_LENGTH = 4000
export const MAX_TITLE_LENGTH = 200

/** Whether a value is a JSON object rather than an array, `null` or a primitive. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A non-empty, trimmed string, or undefined for anything else. */
export function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length === 0 ? undefined : trimmed
}

/** A non-empty trimmed string cut to `limit`, or undefined. */
export function clamped(value: unknown, limit: number): string | undefined {
  const kept = text(value)
  return kept === undefined ? undefined : kept.slice(0, limit)
}

/** A member of a fixed set of names, or undefined. */
export function named<T extends string>(value: unknown, allowed: ReadonlySet<string>): T | undefined {
  return typeof value === 'string' && allowed.has(value) ? (value as T) : undefined
}

/** An integer in `min`–`max`, accepting the text a number input sends. */
export function integer(value: unknown, min: number, max: number): number | undefined {
  const numeric = typeof value === 'string' && value.trim().length > 0 ? Number(value) : value
  return typeof numeric === 'number' && Number.isInteger(numeric) && numeric >= min && numeric <= max ? numeric : undefined
}

/** A list of non-empty trimmed strings; absent when nothing is left. */
export function stringList(value: unknown, limit = MAX_MATCH_LENGTH): readonly string[] | undefined {
  if (!Array.isArray(value)) {
    const single = clamped(value, limit)
    return single === undefined ? undefined : [single]
  }
  const kept = value.flatMap((item) => {
    const one = clamped(item, limit)
    return one === undefined ? [] : [one]
  })
  return kept.length === 0 ? undefined : kept
}

/**
 * 规则文件里那条「把不可信输入变可信」的词表。
 *
 * 每一条条件/动作的字段校验都在连接器那边；内核只要求两件事：认不出就返回
 * undefined（那一条规则会被丢弃并记一句），以及别抛。
 */
export interface RuleVocabulary<TCondition, TAction> {
  /**
   * 把一条 `when` 元素收成可信形状。
   * @param input - 规则文件里的原始值。
   * @returns 条件，或 undefined（写歪了）。
   */
  normalizeCondition(input: unknown): TCondition | undefined
  /**
   * 把一条 `then` 元素收成可信形状。
   * @param input - 规则文件里的原始值。
   * @returns 动作，或 undefined（写歪了）。
   */
  normalizeAction(input: unknown): TAction | undefined
  /**
   * 整份文件级的额外校验（例如预编译所有正则）。
   * @param rules - 已归一化的规则。
   * @returns 第一个问题，或 undefined。
   */
  validate?(rules: readonly Rule<TCondition, TAction>[]): { readonly message: string; readonly line?: number } | undefined
}

/**
 * 判定层与来源无关的那几个开关。
 *
 * 连接器可以在这之上加自己的字段（邮件的 `repoRoot`），做法是自己读一遍入参再
 * 合进来——内核的函数返回的仍是这个形状。
 */
export interface DecisionConfigBase {
  /** 总开关：关掉之后新事件不再交给规则。 */
  readonly enabled: boolean
  /** 只记录不动作，用来在真开之前观察一轮。 */
  readonly dryRun: boolean
  /** 有副作用动作的撤销窗口；`0` = 立即执行。 */
  readonly undoWindowSeconds: number
  /** 命中记录最多保留多少条。 */
  readonly runHistoryLimit: number
  /** 命中记录保留天数（先按天数、再按条数裁）。 */
  readonly runRetentionDays: number
}

/** 判定层的默认配置。 */
export const DEFAULT_DECISION_CONFIG: DecisionConfigBase = {
  enabled: true,
  dryRun: false,
  undoWindowSeconds: DEFAULT_UNDO_WINDOW_SECONDS,
  runHistoryLimit: DEFAULT_RUN_HISTORY_LIMIT,
  runRetentionDays: DEFAULT_RUN_RETENTION_DAYS,
}

/**
 * 读一份判定配置。
 *
 * 坏字段退回默认值而不是报错：这一行是用户手写的 YAML，写错一个数字该少一点
 * 功能，不该让插件起不来。
 * @param input - Loader 行给的配置。
 * @returns 五个值都在合法区间里的配置。
 */
export function normalizeDecisionConfig(input: unknown): DecisionConfigBase {
  const source = isRecord(input) ? input : {}
  return {
    // `enabled` 缺省为真：装了插件却什么都不做，是更难查的「坏掉」。
    enabled: source.enabled === undefined ? true : source.enabled === true,
    dryRun: source.dryRun === true,
    undoWindowSeconds: integer(source.undoWindowSeconds, 0, MAX_UNDO_WINDOW_SECONDS) ?? DEFAULT_UNDO_WINDOW_SECONDS,
    runHistoryLimit: integer(source.runHistoryLimit, 1, MAX_RUN_HISTORY_LIMIT) ?? DEFAULT_RUN_HISTORY_LIMIT,
    runRetentionDays: integer(source.runRetentionDays, 1, MAX_RUN_RETENTION_DAYS) ?? DEFAULT_RUN_RETENTION_DAYS,
  }
}
