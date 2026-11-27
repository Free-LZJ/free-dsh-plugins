/**
 * 两半共用的一份图纸：能力目录长什么样、路由在哪。
 *
 * 浏览器半边只认这里；它不认识任何 `ctx.*` 服务，也就不会把 Node 依赖拖进浏览器包。
 *
 * @module @free-lzj/dsh-workbench/abilities/protocol
 */

/** 只读目录的路由。Loader id 是路由前缀，改 id 等于改这条路径。 */
export const CATALOG_PATH = '/dsh-workbench/abilities/catalog'

/** 一条能力从哪来。 */
export type AbilitySource =
  /** 注册在 `ctx.tools` 里的工具：模型能调，人也能看见。 */
  | 'tool'
  /** 宿主服务：建会话、跑脚本、查调度这类动词。 */
  | 'service'
  /** 本插件自己造的能力。 */
  | 'custom'

/** 目录里的分组。页面按这个顺序摆，不按字符序。 */
export const GROUP_ORDER = [
  'session', 'workspace', 'file', 'exec', 'schedule', 'model',
  'mcp', 'skill', 'agent', 'goal', 'net', 'other',
] as const

/** 一个分组。 */
export type AbilityGroup = (typeof GROUP_ORDER)[number]

/** 一个参数：够画一行「名字 类型 — 说明」，不多要。 */
export interface AbilityParam {
  readonly name: string
  readonly type: string
  readonly required: boolean
  readonly description?: string
}

/** 目录里的一行。 */
export interface AbilityEntry {
  /** 稳定 id：`tool:read_image` / `svc:sessions` / `session.interject`。 */
  readonly id: string
  /** 页面上那一行标题：工具与服务用注册名，自定义能力用中文名。 */
  readonly title: string
  readonly group: AbilityGroup
  /** 一句话：它能干什么。 */
  readonly summary: string
  readonly source: AbilitySource
  /** 能不能当工作流动作（工具默认能，服务按白名单，自定义按声明）。 */
  readonly callable: boolean
  /** 这个部署现在有没有它。 */
  readonly available: boolean
  readonly params?: readonly AbilityParam[]
  /** 服务条目：它依赖的宿主服务名。 */
  readonly needs?: readonly string[]
}

/** 计数：页面顶部那三个数。 */
export interface CatalogCounts {
  readonly total: number
  readonly available: number
  readonly callable: number
}

/** 一次查询的全部结果。 */
export interface CatalogResult {
  readonly entries: readonly AbilityEntry[]
  readonly counts: CatalogCounts
  /** 采集失败的一项（只影响那一项，其余照常）。 */
  readonly failures?: readonly string[]
}
