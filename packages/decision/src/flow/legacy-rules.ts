/**
 * One-time reader for the v1 rule-list file.
 *
 * This exists only so `migrateRulesFileToFlows` can turn an old `rules.yml` into
 * the v2 graph format. It is deliberately not part of the package's public API:
 * once the v1 format is gone, this module can be deleted with the migration.
 *
 * @module @free-lzj/dsh-decision/flow/legacy-rules
 */

import { parseDocument, YAMLParseError } from 'yaml'
import { clamped, integer, isRecord, MAX_NAME_LENGTH, type RuleVocabulary } from '../config.ts'
import type { Rule, RuleFileError } from '../types.ts'

/** The only v1 version this reader understands. */
const LEGACY_RULES_VERSION = 1

/** Parsed v1 rules plus the non-fatal entries the migration should report. */
export interface LegacyRules<TCondition, TAction> {
  readonly rules: readonly Rule<TCondition, TAction>[]
  readonly dropped: readonly string[]
  readonly legacyModes: number
}

/** One parse result: usable rules, or why the file could not be read. */
export type LegacyRulesResult<TCondition, TAction> =
  | ({ readonly ok: true } & LegacyRules<TCondition, TAction>)
  | { readonly ok: false; readonly error: RuleFileError }

/** Pull the line of a YAML syntax error (1-based, as the page displays it). */
function lineOf(error: YAMLParseError): { line?: number } {
  const line = error.linePos?.[0]?.line
  return line === undefined ? {} : { line }
}

/** Turn any thrown value into the structured rule-file error shape. */
function yamlError(error: unknown): RuleFileError {
  if (error instanceof YAMLParseError) return { message: error.message, ...lineOf(error) }
  return { message: error instanceof Error ? error.message : String(error) }
}

/** Derive a stable id from a rule name. */
function deriveId(name: string, index: number): string {
  const slug = name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 40)
  return slug === '' ? `rule-${String(index + 1)}` : slug
}

/**
 * Normalize a v1 rule array.
 *
 * A malformed entry is dropped with a reason; the rest of the file remains usable.
 * That is the v1 behavior the migration must preserve while turning the list into
 * a graph.
 */
function normalizeLegacyRules<TCondition, TAction>(
  input: unknown,
  vocabulary: RuleVocabulary<TCondition, TAction>,
  connector: string | undefined,
): { rules: readonly Rule<TCondition, TAction>[]; dropped: readonly string[]; legacyModes: number } {
  const dropped: string[] = []
  let legacyModes = 0
  if (!Array.isArray(input)) {
    return { rules: [], dropped: ['规则文件的顶层必须是一个数组（每条规则一个元素）'], legacyModes }
  }

  const rules: Rule<TCondition, TAction>[] = []
  const usedIds = new Set<string>()
  input.forEach((item, index) => {
    const where = `第 ${String(index + 1)} 条`
    if (!isRecord(item)) {
      dropped.push(`${where}：不是一个对象`)
      return
    }
    const name = clamped(item.name, MAX_NAME_LENGTH)
    if (name === undefined) {
      dropped.push(`${where}：缺少 name`)
      return
    }
    if (!Array.isArray(item.when)) {
      dropped.push(`${where}（${name}）：when 必须是数组（空数组表示匹配一切）`)
      return
    }
    const when = item.when.map(entry => vocabulary.normalizeCondition(entry))
    if (when.some(condition => condition === undefined)) {
      dropped.push(`${where}（${name}）：when 里有写歪的条件，整条规则已跳过`)
      return
    }
    if (!Array.isArray(item.then)) {
      dropped.push(`${where}（${name}）：then 必须是数组`)
      return
    }
    const rawThen = item.then.filter((entry) => {
      if (!isRecord(entry) || entry['mode'] === undefined) return true
      legacyModes += 1
      return entry['mode'] !== 'off'
    })
    if (rawThen.length === 0 && item.then.length > 0) {
      dropped.push(`${where}（${name}）：then 里的动作都被已废弃的 mode 关掉了，整条规则已跳过`)
      return
    }
    const then = rawThen.map(entry => vocabulary.normalizeAction(entry))
    if (then.some(action => action === undefined)) {
      dropped.push(`${where}（${name}）：then 里有写歪的动作，整条规则已跳过`)
      return
    }
    if (then.length === 0) {
      dropped.push(`${where}（${name}）：then 是空的，没有任何动作`)
      return
    }
    let id = clamped(item.id, MAX_NAME_LENGTH) ?? deriveId(name, index)
    if (usedIds.has(id)) {
      dropped.push(`${where}（${name}）：id "${id}" 与前面重复，已改用位置派生`)
      id = `${id}-${String(index + 1)}`
    }
    usedIds.add(id)
    const label = clamped(item.label, MAX_NAME_LENGTH)
    const ruleConnector = clamped(item.connector, MAX_NAME_LENGTH) ?? connector
    rules.push({
      id,
      name,
      enabled: item.enabled === undefined ? true : item.enabled === true,
      priority: integer(item.priority, 0, 1_000_000) ?? index * 10,
      when: when as readonly TCondition[],
      ...(label === undefined ? {} : { label }),
      ...(ruleConnector === undefined ? {} : { connector: ruleConnector }),
      then: then as readonly TAction[],
      ...(typeof item.stopOnMatch === 'boolean' ? { stopOnMatch: item.stopOnMatch } : {}),
    })
  })
  rules.sort((left, right) => left.priority - right.priority)
  return { rules, dropped, legacyModes }
}

/**
 * Read the v1 rule-list YAML used before the flow migration.
 *
 * @param source - The old `rules.yml` text.
 * @param vocabulary - The connector vocabulary used to validate conditions and actions.
 * @returns Parsed rules, or a structured syntax/version error.
 */
export function parseLegacyRules<TCondition, TAction>(
  source: string,
  vocabulary: RuleVocabulary<TCondition, TAction>,
): LegacyRulesResult<TCondition, TAction> {
  let document
  try {
    document = parseDocument(source)
  } catch (error: unknown) {
    return { ok: false, error: yamlError(error) }
  }
  if (document.errors.length > 0) {
    return { ok: false, error: yamlError(document.errors[0]) }
  }

  const value = document.toJS() as unknown
  const root = Array.isArray(value) ? { version: LEGACY_RULES_VERSION, rules: value } : value
  if (!isRecord(root)) {
    return {
      ok: false,
      error: { message: '规则文件的顶层必须是一个数组，或一个带 version 与 rules 的对象' },
    }
  }
  if (root['version'] !== undefined && root['version'] !== LEGACY_RULES_VERSION) {
    return {
      ok: false,
      error: {
        message: `不认识的规则文件版本 ${JSON.stringify(root['version'])}；本版只认 ${String(LEGACY_RULES_VERSION)}`,
      },
    }
  }

  const connector = typeof root['connector'] === 'string' && root['connector'].trim() !== ''
    ? root['connector'].trim()
    : undefined
  const normalized = normalizeLegacyRules(root['rules'] ?? [], vocabulary, connector)
  const problem = vocabulary.validate?.(normalized.rules)
  if (problem !== undefined) return { ok: false, error: problem }
  return { ok: true, ...normalized }
}
