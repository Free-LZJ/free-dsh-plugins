/**
 * 工具那一层的能力：`ctx.tools` 里注册着什么，目录里就有什么。
 *
 * 运行时反射而不是手写清单——工具是插件装卸时变的，写死的清单第二天就过期。
 *
 * @module @free-lzj/dsh-workbench/abilities/catalog/tools
 */

import { introOfTool, originOfTool } from '../inventory.ts'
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

/** 一句话的上限：超过这个长度，一行就不再是「一句话」。 */
const LEAD_LIMIT = 120

/**
 * 第三方描述只取首句。
 *
 * MCP 工具是用户自己装的，写死一张中文表第二天就过期（服务器换版本、加工具、改文案），
 * 所以**不翻译**：沿用服务器自带的描述，只截到第一句。中文表里不会出现 500 字的英文规格，
 * 也不会出现「某个主的 MCP 装了个新工具，页面上一片空白」。
 * @param text - 工具自己的描述。
 * @returns 首句或描述标题；本来就很短就原样返回。
 */
function leadOf(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  // 有些服务器把描述写成「一句话 + ## 功能概述 + 用法」，第一段落就是它的一句话。
  const heading = flat.search(/ #{1,6} /)
  const lead = (heading > 0 ? flat.slice(0, heading) : flat).trim()
  if (lead.length <= LEAD_LIMIT) return lead
  const head = lead.slice(0, LEAD_LIMIT)
  const stop = head.search(/[。！？；.!?;]/)
  // 前 10 个字里出现的句号多半不是句子结尾（`v1.2`、`e.g.`），那种情况按词边界截。
  if (stop >= 10) return head.slice(0, stop + 1)
  const space = head.lastIndexOf(' ')
  return `${space > 40 ? head.slice(0, space) : head}…`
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
      const description = definition.description ?? ''
      const origin = originOfTool(definition.name)
      return {
        id: `tool:${definition.name}`,
        title: definition.name,
        group: groupOfTool(definition.name),
        // 归属与介绍来自本插件的清单：工具注册表只给 name/description/parameters，
        // 说不清「这个工具是谁带来的」，而这一页的用处正是分清。清单没写介绍的
        // 只有第三方 MCP 工具：它们的描述只取首句，不硬编中文。
        summary: introOfTool(definition.name) ?? (origin.kind === 'mcp' ? leadOf(description) : description),
        origin,
        source: 'tool' as const,
        // 注册在工具表里的东西就是模型能调的，不需要第二张白名单。
        callable: true,
        available: true,
        ...(params.length === 0 ? {} : { params }),
      }
    })
    .sort((left, right) => left.title.localeCompare(right.title))
}
