/**
 * 目录合成：来源、介绍，以及「一条能力一行」。
 *
 * 这一层是纯函数，所以能在这里把三种来源都捏出来试：工具注册表只给
 * name/description/parameters（没有归属），归属与中文介绍来自本插件自己的清单，
 * 工具与流程动作的孪生关系也从那份清单来。测试要钉住的正是这三件事，
 * 否则页面会把同一条能力画成两行、把工作台的工具标成「宿主」。
 *
 * @module @free-lzj/dsh-workbench/tests/abilities/catalog
 */

import { describe, expect, it } from 'vitest'
import { buildCatalog } from '../../src/abilities/catalog/index.ts'
import type { ToolsLike } from '../../src/abilities/catalog/tools.ts'
import type { GeneratedService } from '../../src/abilities/catalog/services.generated.ts'
import { DSH_ACTIONS } from '../../src/abilities/connector.ts'
import { catalogAbilityIds } from '../../src/abilities/custom/index.ts'

/** 一个只有几个工具的工具注册表。 */
function toolsOf(definitions: readonly { name: string; description?: string }[]): ToolsLike {
  return { definitions: () => definitions }
}

/** 什么服务都「挂了」：可用性只在有意的用例里区分。 */
const allServices = (): unknown => ({})

const noServices: readonly GeneratedService[] = []

describe('能力目录', () => {
  it('把模型入口与流程入口并成一行，并带上清单里的中文介绍', () => {
    const catalog = buildCatalog({
      tools: toolsOf([{ name: 'session_interject', description: 'Give a running session one more sentence.' }]),
      get: allServices,
      services: noServices,
    })

    const tool = catalog.entries.find(entry => entry.id === 'tool:session_interject')
    expect(tool).toBeTruthy()
    // 清单里的一句话胜过注册表里那段英文：这一页是给人看的。
    expect(tool?.summary).toBe('往正在跑的会话里插一句话：steer 当场改道，followup 排队等它空闲。')
    expect(tool?.origin).toEqual({ kind: 'plugin', label: '工作台' })
    expect(tool?.alternates).toEqual([{ id: 'session.interject', title: '向会话插话' }])
    // 并过之后同一个动作不再单独占一行。
    expect(catalog.entries.some(entry => entry.id === 'session.interject')).toBe(false)
    // 计数按能力算，不按入口算：1 个工具 + 10 个动作（3 个自造 + 7 个旧 kind）并掉一对，剩 10 条。
    expect(catalog.counts.total).toBe(10)
  })

  it('把旧 kind 也画进目录：规则里能写的每一个动作都有行，参数来自它自己的 config', () => {
    const catalog = buildCatalog({ tools: toolsOf([]), get: allServices, services: noServices })

    for (const kind of ['session', 'followup', 'notify', 'script', 'mcp', 'http', 'llm']) {
      const entry = catalog.entries.find(row => row.id === kind)
      expect(entry, kind + ' 不在目录里').toBeTruthy()
      expect(entry?.origin).toEqual({ kind: 'plugin', label: '工作台' })
      expect(entry?.source).toBe('custom')
    }

    // 标题取动作的 label，参数取动作的 config——登记表里不抄第二份。
    const script = catalog.entries.find(row => row.id === 'script')
    expect(script?.title).toBe('跑脚本')
    expect(script?.params?.map(param => param.name)).toContain('command')
    expect(script?.params?.find(param => param.name === 'command')?.description).toBe('命令')

    // 需要宿主服务的那几个，缺服务时标「本部署没有」而不是消失。
    const llm = catalog.entries.find(row => row.id === 'llm')
    expect(llm?.available).toBe(true)
  })

  it('旧 kind 有同名工具时并进工具那一行，不画两行', () => {
    const catalog = buildCatalog({
      tools: toolsOf([{ name: 'workbench_notify' }, { name: 'open_session' }]),
      get: allServices,
      services: noServices,
    })

    expect(catalog.entries.find(row => row.id === 'tool:workbench_notify')?.alternates)
      .toEqual([{ id: 'notify', title: '发通知' }])
    expect(catalog.entries.find(row => row.id === 'tool:open_session')?.alternates)
      .toEqual([{ id: 'session', title: '建会话' }])
    // 并进去之后不再单独占一行。
    expect(catalog.entries.some(row => row.id === 'notify')).toBe(false)
    expect(catalog.entries.some(row => row.id === 'session')).toBe(false)
  })

  it('连接器注册的每个 kind 都能在目录里找到（这条会拦住「规则里能写、页面上没有」）', () => {
    const catalogued = new Set(catalogAbilityIds())
    for (const kind of DSH_ACTIONS) {
      expect(catalogued.has(kind), kind + ' 不在能力目录里').toBe(true)
    }
  })

  it('标出 MCP 服务器与认不出归属的工具，不冒充宿主', () => {
    const catalog = buildCatalog({
      tools: toolsOf([
        { name: 'mcp__postgres_readonly__query', description: 'Run a read-only SQL query' },
        { name: 'what_is_this', description: 'Some third-party tool' },
      ]),
      get: allServices,
      services: noServices,
    })

    expect(catalog.entries.find(entry => entry.id === 'tool:mcp__postgres_readonly__query')?.origin)
      .toEqual({ kind: 'mcp', label: 'postgres_readonly' })
    // 清单里没有、也不是 MCP 形态：说「其他插件」，而不是替宿主认领。
    expect(catalog.entries.find(entry => entry.id === 'tool:what_is_this')?.origin)
      .toEqual({ kind: 'other', label: '其他插件' })
    // 没有清单介绍的条目退回工具自己的描述，页面不留空白。
    expect(catalog.entries.find(entry => entry.id === 'tool:what_is_this')?.summary).toBe('Some third-party tool')
  })

  it('第三方 MCP 工具的介绍只取首句：沿用它的原话，但不把整段英文塞进一行', () => {
    const long = 'Query one entity set. Use it when you already know the entity ids and only need the base fields; it does not join neighbours. Pass limit to cap the page.'
    const catalog = buildCatalog({
      tools: toolsOf([
        { name: 'mcp__demo__query', description: long },
        { name: 'mcp__demo__ping', description: 'Ping the demo server.' },
        // 有些服务器把描述写成「一句话 + ## 功能概述 + 用法」：取那句标题，不取第一段正文。
        {
          name: 'mcp__demo__domains',
          description: '列出所有可用的实体域 ## 功能概述 获取系统中所有可用的实体域列表，实体域是实体的最高级分类。 ## 使用场景 - 了解系统支持的所有实体域',
        },
      ]),
      get: allServices,
      services: noServices,
    })

    const longEntry = catalog.entries.find(entry => entry.id === 'tool:mcp__demo__query')
    // 首句（含句号）就在 120 字以内：不翻译、不编中文表，服务器换文案也不会失真。
    expect(longEntry?.summary).toBe('Query one entity set.')
    expect((longEntry?.summary ?? '').length).toBeLessThanOrEqual(120)

    // 本来就一句话的原样保留。
    expect(catalog.entries.find(entry => entry.id === 'tool:mcp__demo__ping')?.summary)
      .toBe('Ping the demo server.')

    // 每条 MCP 条目都要有介绍：页面上不许出现空行。
    expect(catalog.entries.find(entry => entry.id === 'tool:mcp__demo__domains')?.summary)
      .toBe('列出所有可用的实体域')

    const mcp = catalog.entries.filter(entry => entry.origin.kind === 'mcp')
    expect(mcp.length).toBe(3)
    for (const entry of mcp) expect(entry.summary.length).toBeGreaterThan(0)
  })

  it('句号出现在开头几个字里时按词边界截，不在缩写处断句', () => {
    const catalog = buildCatalog({
      tools: toolsOf([
        {
          name: 'mcp__demo__spec',
          description: 'v1.2 grammar for this very long description that keeps going well past the line limit and never ends early enough, because the server wrote a whole paragraph instead of one sentence',
        },
      ]),
      get: allServices,
      services: noServices,
    })

    const entry = catalog.entries.find(row => row.id === 'tool:mcp__demo__spec')
    expect(entry?.summary.endsWith('…')).toBe(true)
    // 没在 `v1.2` 的句号处断掉。
    expect(entry?.summary.startsWith('v1.2 grammar')).toBe(true)
    expect(entry?.summary).not.toContain('  ')
  })

  it('给宿主服务标上宿主来源，可用性现问现答', () => {
    const catalog = buildCatalog({
      tools: toolsOf([]),
      get: (name: string) => (name === 'sessionController' ? {} : undefined),
      services: [
        { name: 'sessionController', group: 'session', summary: '建会话、投递、改名' },
        { name: 'sessionQuery', group: 'session', summary: '读会话历史与最后一条回复' },
      ],
    })

    const service = catalog.entries.find(entry => entry.id === 'svc:sessionController')
    expect(service?.origin).toEqual({ kind: 'host', label: 'DSH 宿主' })
    expect(service?.available).toBe(true)

    // 同一个构建、没挂上就是这个部署没有：清单里有，可用性现问。
    const missing = catalog.entries.find(entry => entry.id === 'svc:sessionQuery')
    expect(missing?.available).toBe(false)
  })

  it('一层采集失败时，其余层照常进目录', () => {
    const catalog = buildCatalog({
      tools: { definitions: () => { throw new Error('ctx.tools 没应答') } },
      get: allServices,
      services: noServices,
    })

    expect(catalog.failures).toEqual(['tools: ctx.tools 没应答'])
    // 自定义那一层还在：整页不该因为一层坏掉就打不开。
    expect(catalog.entries.some(entry => entry.id === 'session.wait')).toBe(true)
  })
})
