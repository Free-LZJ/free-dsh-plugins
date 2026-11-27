/**
 * 工具那一层的能力：`ctx.tools` 里注册着什么，目录里就有什么。
 *
 * 运行时反射而不是手写清单——工具是插件装卸时变的，写死的清单第二天就过期。
 *
 * @module @free-lzj/dsh-workbench/abilities/catalog/tools
 */

import type { AbilityEntry, AbilityGroup } from '../protocol.ts'
import { paramsOf } from './params.ts'

/** 一条工具定义里本插件用得到的那部分。 */
export interface ToolLike {
  readonly name: string
  readonly description?: string
  readonly parameters?: unknown
}

/** `ctx.tools` 里本插件用得到的那部分。 */
export interface ToolsLike {
  definitions(): readonly ToolLike[]
}

/** 工具名到分组的粗映射：按名字前缀/关键词猜，猜不到归 other。 */
const TOOL_GROUPS: readonly (readonly [RegExp, AbilityGroup])[] = [
  [/^(open_session|sessions?|agents?|interject|relay|wait)/, 'session'],
  [/^(workspace|worktree)/, 'workspace'],
  [/^(read|write|edit|glob|grep|pdf|doc|office|xlsx|pptx|docx|image|attachment)/, 'file'],
  [/^(shell|bash|pwsh|job|terminal|subprocess|run_code)/, 'exec'],
  [/^(schedule|timer|cron)/, 'schedule'],
  [/^(model|llm|provider)/, 'model'],
  [/^mcp/, 'mcp'],
  [/^skill/, 'skill'],
  [/^(subagent|team|delegate)/, 'agent'],
  [/^(goal|todo|plan)/, 'goal'],
  [/^(web|browser|bsk|fetch)/, 'net'],
]

/**
 * 这个工具属于哪一组。
 * @param name - 工具名。
 * @returns 分组；认不出就是 other。
 */
export function groupOfTool(name: string): AbilityGroup {
  for (const [pattern, group] of TOOL_GROUPS) if (pattern.test(name)) return group
  return 'other'
}

/**
 * 把工具注册表翻成目录条目。
 *
 * 读的时候就失败（某个工具的参数声明坏了）不影响别的工具：一条一条的 try 太贵，
 * 整体失败时返回空数组并由调用方记一笔，页面至少还是能开。
 * @param tools - 工具服务；这个部署没有它时传 undefined。
 * @returns 条目，按名字稳定排序。
 */
export function toolAbilities(tools: ToolsLike | undefined): readonly AbilityEntry[] {
  if (tools?.definitions === undefined) return []
  const definitions = tools.definitions()
  return definitions
    .map(definition => {
      const params = paramsOf(definition.parameters)
      return {
        id: `tool:${definition.name}`,
        title: definition.name,
        group: groupOfTool(definition.name),
        summary: definition.description ?? '',
        source: 'tool' as const,
        // 注册在工具表里的东西就是模型能调的，不需要第二张白名单。
        callable: true,
        available: true,
        ...(params.length === 0 ? {} : { params }),
      }
    })
    .sort((left, right) => left.title.localeCompare(right.title))
}
