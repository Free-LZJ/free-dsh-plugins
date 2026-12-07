/**
 * 目录：把三层来源合成一张表。
 *
 * 三层是**工具反射**（运行时有什么）+ **服务清单**（生成，这个 DSH 有什么）+
 * **自定义能力**（本插件造的）。合成时一份坏了不影响另两份——页面宁可少一行，
 * 也不该整页打不开。
 *
 * @module @free-lzj/dsh-workbench/abilities/catalog
 */

import { actionOfTool } from '../inventory.ts'
import {
  GROUP_ORDER,
  type AbilityAlternate,
  type AbilityEntry,
  type CatalogCounts,
  type CatalogResult,
} from '../protocol.ts'
import { customAbilities } from '../custom/index.ts'
import { serviceAbilities } from './services.ts'
import { toolAbilities, type ToolsLike } from './tools.ts'
import type { GeneratedService } from './services.generated.ts'

/** 合成一次目录要的东西。 */
export interface CatalogParts {
  /** 工具服务；没有就是 undefined。 */
  readonly tools?: ToolsLike | undefined
  /** 取宿主服务：可见性与可用性都靠它。 */
  readonly get: (name: string) => unknown
  /** 服务清单，测试注入用。 */
  readonly services?: readonly GeneratedService[]
}

/** 分组在页面上的先后。 */
const GROUP_RANK = new Map(GROUP_ORDER.map((group, index) => [group, index]))

/**
 * 排一次序：先按分组，再让能用的、能调用的浮上来，最后按名字。
 * @param left - 一条。
 * @param right - 另一条。
 * @returns 排序值。
 */
function compare(left: AbilityEntry, right: AbilityEntry): number {
  const group = (GROUP_RANK.get(left.group) ?? GROUP_ORDER.length) - (GROUP_RANK.get(right.group) ?? GROUP_ORDER.length)
  if (group !== 0) return group
  if (left.available !== right.available) return left.available ? -1 : 1
  if (left.callable !== right.callable) return left.callable ? -1 : 1
  return left.title.localeCompare(right.title)
}

/**
 * 一条目录条目属于哪条**能力**。
 *
 * 工具与它的流程动作是同一件事的两个入口（模型调 `session_interject`，规则里写
 * `session.interject`），所以它们必须共用一个键；其余条目各自成键。
 * @param entry - 一条条目。
 * @returns 能力键。
 */
function capabilityOf(entry: AbilityEntry): string {
  if (entry.source === 'tool') {
    const action = actionOfTool(entry.id.slice('tool:'.length))
    return action === undefined ? entry.id : `capability:${action}`
  }
  if (entry.source === 'custom') return `capability:${entry.id}`
  return entry.id
}

/**
 * 把同一条能力的两个入口并成一行，动作挂在 `alternates` 上。
 *
 * 不并的话页面会画成两行看起来重复的能力——「页面上有、规则里没有」和反过来的病
 * 都从这种分裂开始。合并在合成这一层做，工具的原始描述不动。
 * @param entries - 去重后的条目。
 * @returns 每份能力一行。
 */
function mergeByCapability(entries: readonly AbilityEntry[]): AbilityEntry[] {
  const groups = new Map<string, AbilityEntry[]>()
  for (const entry of entries) {
    const key = capabilityOf(entry)
    const bucket = groups.get(key)
    if (bucket === undefined) groups.set(key, [entry])
    else bucket.push(entry)
  }
  const rows: AbilityEntry[] = []
  for (const bucket of groups.values()) {
    const [only] = bucket
    if (bucket.length === 1 && only !== undefined) {
      rows.push(only)
      continue
    }
    // 有工具就以工具为主：它是模型真能调的那个，参数与回执都在它身上。
    const primary = bucket.find(entry => entry.source === 'tool') ?? bucket[0]
    if (primary === undefined) continue
    const alternates: AbilityAlternate[] = bucket
      .filter(entry => entry !== primary)
      .map(entry => ({ id: entry.id, title: entry.title }))
    rows.push({ ...primary, alternates })
  }
  return rows
}

/**
 * 合成目录。
 * @param parts - 三层来源。
 * @returns 条目与计数；某层抛错时记在 `failures` 里，其余照常。
 */
export function buildCatalog(parts: CatalogParts): CatalogResult {
  const failures: string[] = []
  const entries: AbilityEntry[] = []

  /** 收一层；它炸了只记一笔。 */
  const collect = (name: string, read: () => readonly AbilityEntry[]): void => {
    try {
      entries.push(...read())
    } catch (error: unknown) {
      failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  collect('tools', () => toolAbilities(parts.tools))
  collect('services', () => serviceAbilities(parts.get, parts.services))
  collect('custom', () => customAbilities(parts.get))

  // 同一个 id 出现两次是配置问题（例如工具与服务同名）；留第一条，页面不画两行。
  const seen = new Set<string>()
  const unique = entries.filter(entry => {
    if (seen.has(entry.id)) return false
    seen.add(entry.id)
    return true
  })
  // 一条能力一行：工具与它的流程动作并在一起，计数也按能力算，不按入口算。
  const merged = mergeByCapability(unique)
  merged.sort(compare)

  const counts: CatalogCounts = {
    total: merged.length,
    available: merged.filter(entry => entry.available).length,
    callable: merged.filter(entry => entry.callable).length,
  }
  return { entries: merged, counts, ...(failures.length === 0 ? {} : { failures }) }
}
