// @vitest-environment jsdom
/**
 * The Abilities page: what it lists, what it filters, and what it refuses to hide.
 *
 * The page is read-only and has no Host seat of its own — it reads one route
 * (`CATALOG_PATH`) — so these tests stand in for that route with a stubbed
 * `fetch` and check the four things a reader can be wrong about: the catalog is
 * shown grouped, the filter narrows it without asking the Host again, an ability
 * this deployment lacks is said out loud, and a layer that failed to enumerate is
 * not swallowed.
 *
 * @module @free-lzj/dsh-workbench/tests/abilities-panel
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AbilityAlternate,
  AbilityEntry,
  AbilityGroup,
  AbilityOrigin,
  AbilityParam,
  AbilitySource,
  CatalogResult,
} from '../../src/abilities/protocol.ts'
import { AbilitiesPanel, type AbilitiesPanelProps } from '../../src/client/abilities/AbilitiesPanel.tsx'
import { zh } from '../../src/client/abilities/locales.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** Translate through the real dictionary, so a missing key fails here too. */
const t: AbilitiesPanelProps['t'] = (key, params) => {
  // The component's key type is the namespace's, not `keyof typeof zh`; the
  // dictionary is complete for it, so the lookup only needs its value type.
  const template = (zh as Readonly<Record<string, string>>)[key] ?? key
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) => String(params[name] ?? match))
}

/** Extra members of one catalog entry, when a test wants them. */
interface EntryRest {
  readonly summary?: string
  readonly source?: AbilitySource
  readonly callable?: boolean
  readonly available?: boolean
  readonly params?: readonly AbilityParam[]
  readonly origin?: AbilityOrigin
  readonly alternates?: readonly AbilityAlternate[]
}

/** Where an entry of each source comes from, when a test does not say. */
const ORIGIN_OF_SOURCE: Record<AbilitySource, AbilityOrigin> = {
  tool: { kind: 'host', label: 'DSH 宿主' },
  service: { kind: 'host', label: 'DSH 宿主' },
  custom: { kind: 'plugin', label: '工作台' },
}

/** One catalog entry, with the boring members filled in. */
function ability(id: string, title: string, group: AbilityGroup, rest: EntryRest = {}): AbilityEntry {
  const source = rest.source ?? 'tool'
  const base = {
    id,
    title,
    group,
    summary: rest.summary ?? '',
    source,
    origin: rest.origin ?? ORIGIN_OF_SOURCE[source],
    callable: rest.callable ?? false,
    available: rest.available ?? true,
  }
  const withParams = rest.params === undefined ? base : { ...base, params: rest.params }
  return rest.alternates === undefined ? withParams : { ...withParams, alternates: rest.alternates }
}

/** The catalog the route serves when a test does not care about failures. */
function catalog(failures?: readonly string[]): CatalogResult {
  const entries: AbilityEntry[] = [
    ability('tool:read_file', '读取文件', 'file', {
      summary: '读一个文件的全文',
      source: 'tool',
      callable: true,
      params: [{ name: 'path', type: 'string', required: true, description: '相对仓库根' }],
    }),
    ability('service:session', '会话服务', 'session', { summary: '建会话，往会话里投话', source: 'service' }),
    ability('custom:interject', '插一句话', 'session', { summary: '往正在跑的会话里插话', source: 'custom', callable: true }),
    ability('service:schedule', '调度服务', 'schedule', { summary: '按时间点跑任务', source: 'service', available: false }),
  ]
  const result: CatalogResult = {
    entries,
    counts: { total: 4, available: 3, callable: 2 },
  }
  return failures === undefined ? result : { ...result, failures }
}

/** Render the page against a stubbed catalog route. */
function show(result: CatalogResult): void {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => result })))
  render(<AbilitiesPanel {...({ t } as unknown as AbilitiesPanelProps)} />)
}

describe('the abilities page', () => {
  it('lists the catalog grouped, with the three counts on top', async () => {
    show(catalog())
    expect(await screen.findByText('会话')).toBeTruthy()
    expect(screen.getByText('文件')).toBeTruthy()
    expect(screen.getByText('调度')).toBeTruthy()
    expect(screen.getByText('读取文件')).toBeTruthy()
    expect(screen.getByText('会话服务')).toBeTruthy()
    expect(screen.getByText('调度服务')).toBeTruthy()
    // The id is shown as-is, in the monospace line under the title.
    expect(screen.getByText('tool:read_file')).toBeTruthy()
    expect(screen.getByText(/共 4 个能力/)).toBeTruthy()
    // 范围声明必须一直在：这张表只覆盖部署级注册，按会话/条件注册的工具取不到。
    expect(screen.getByText(/只列部署级注册的能力/)).toBeTruthy()
    expect(screen.getByText(/按会话作用域或按权限条件注册/)).toBeTruthy()
  })

  it('narrows the list by title, id and summary without asking the Host again', async () => {
    const asked = vi.fn(async () => ({ ok: true, status: 200, json: async () => catalog() }))
    vi.stubGlobal('fetch', asked)
    render(<AbilitiesPanel {...({ t } as unknown as AbilitiesPanelProps)} />)
    await screen.findByText('读取文件')

    const search = screen.getByLabelText('搜索能力')
    fireEvent.change(search, { target: { value: '调度' } })
    expect(screen.queryByText('读取文件')).toBeNull()
    expect(screen.getByText('调度服务')).toBeTruthy()

    fireEvent.change(search, { target: { value: 'tool:read' } })
    expect(screen.getByText('读取文件')).toBeTruthy()
    expect(screen.queryByText('调度服务')).toBeNull()

    fireEvent.change(search, { target: { value: '插话' } })
    expect(screen.getByText('插一句话')).toBeTruthy()
    expect(screen.queryByText('读取文件')).toBeNull()

    // Filtering is local: one request for the whole page, no per-keystroke reads.
    expect(asked).toHaveBeenCalledTimes(1)
  })

  it('says out loud that an ability is missing from this deployment', async () => {
    show(catalog())
    await screen.findByText('调度服务')
    const missing = screen.getAllByText('本部署没有')
    expect(missing).toHaveLength(1)
    // Two entries are callable; the badge marks exactly those.
    expect(screen.getAllByText('可调用')).toHaveLength(2)
  })

  it('keeps a failed layer visible in a warning instead of hiding it', async () => {
    show(catalog(['tools: ctx.tools 不可用', 'mcp: 读取超时']))
    const banner = await screen.findByRole('alert')
    expect(banner.textContent).toContain('有一层没读到')
    expect(banner.textContent).toContain('tools: ctx.tools 不可用')
    expect(banner.textContent).toContain('mcp: 读取超时')
    // The rest of the catalog still renders under it.
    expect(screen.getByText('读取文件')).toBeTruthy()
  })

  it('shows parameters only after the row is opened', async () => {
    show(catalog())
    await screen.findByText('读取文件')
    expect(screen.queryByText('path')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /参数（1）/ }))
    expect(screen.getByText('path')).toBeTruthy()
    expect(screen.getByText('string')).toBeTruthy()
    expect(screen.getByText('必填')).toBeTruthy()
    expect(screen.getByText('相对仓库根')).toBeTruthy()
  })

  it('says where an ability comes from and what it does, twin entry included', async () => {
    show({
      entries: [
        ability('tool:session_interject', 'session_interject', 'session', {
          summary: '往正在跑的会话里插一句话',
          source: 'tool',
          callable: true,
          origin: { kind: 'plugin', label: '工作台' },
          alternates: [{ id: 'session.interject', title: '向会话插话' }],
        }),
      ],
      counts: { total: 1, available: 1, callable: 1 },
    })
    await screen.findByText('session_interject')
    // 来源与类型是两个维度：谁是提供者，和它是工具还是流程动作。
    expect(screen.getByText('工作台')).toBeTruthy()
    expect(screen.getByText('工具')).toBeTruthy()
    expect(screen.getByText('往正在跑的会话里插一句话')).toBeTruthy()
    // 同一条能力的流程入口挂在同一行下面，不另画一行。
    expect(screen.getByText('流程入口')).toBeTruthy()
    expect(screen.getByText('session.interject')).toBeTruthy()
    expect(screen.getByText('向会话插话')).toBeTruthy()

    // 搜来源与搜动作 kind 都能命中同一个条目。
    const search = screen.getByLabelText('搜索能力')
    fireEvent.change(search, { target: { value: '工作台' } })
    expect(screen.getByText('session_interject')).toBeTruthy()
    fireEvent.change(search, { target: { value: 'session.interject' } })
    expect(screen.getByText('session_interject')).toBeTruthy()
  })

  it('offers a retry when the catalog route fails', async () => {
    const once = vi.fn()
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => catalog() })
    vi.stubGlobal('fetch', once)
    render(<AbilitiesPanel {...({ t } as unknown as AbilitiesPanelProps)} />)

    const failure = await screen.findByRole('alert')
    expect(failure.textContent).toContain('目录没读到')
    expect(failure.textContent).toContain('network down')

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText('读取文件')).toBeTruthy()
    expect(once).toHaveBeenCalledTimes(2)
  })

  it('tells an empty deployment apart from a broken one', async () => {
    show({ entries: [], counts: { total: 0, available: 0, callable: 0 } })
    expect(await screen.findByText('这个部署没有登记任何能力。')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
