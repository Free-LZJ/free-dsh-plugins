/**
 * The agent-facing tools. What matters here is not the wiring (the workbench
 * proves the pattern) but the answers: a model decides what to do next from the
 * text it gets back, so a duplicate, a missing id and an empty list each have to
 * say something a reader can act on.
 *
 * @module @free-lzj/dsh-backlog/tests/tools
 */

import type { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BacklogHost } from '../src/host.ts'
import { registerAgentTools } from '../src/tools.ts'

/** The shape the tools module needs from a registered tool. */
interface RegisteredTool {
  readonly name: string
  readonly parameters: unknown
  execute(args: Record<string, unknown>, exec?: unknown): Promise<Record<string, unknown>>
}

let home = ''

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'dsh-backlog-tools-'))
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

/** A Host context with just enough surface for the tool registration. */
function bench(): {
  tools: RegisteredTool[]
  host: BacklogHost
  ctx: Context
  infos: string[]
  disposers: number
} {
  const tools: RegisteredTool[] = []
  const infos: string[] = []
  const services = new Map<string, unknown>([
    ['tools', { register: (definition: unknown) => {
      tools.push(definition as RegisteredTool)
      return () => undefined
    } }],
  ])
  const ctx = {
    get: (name: string) => services.get(name),
    logger: {
      info: (message: string) => infos.push(message),
      warn: () => undefined,
    },
  } as unknown as Context
  return { tools, host: new BacklogHost(home), ctx, infos, disposers: 0 }
}

/** Register and return the tool with that name. */
function tool(benchResult: ReturnType<typeof bench>, name: string): RegisteredTool {
  registerAgentTools(benchResult.ctx, benchResult.host)
  const found = benchResult.tools.find((entry) => entry.name === name)
  if (found === undefined) throw new Error(`no tool named ${name}`)
  return found
}

describe('registration', () => {
  it('registers the three tools with their parameters', () => {
    const suite = bench()
    registerAgentTools(suite.ctx, suite.host)
    expect(suite.tools.map((entry) => entry.name)).toEqual(['backlog_add', 'backlog_list', 'backlog_close'])

    const parameters = suite.tools[0]?.parameters as {
      readonly type: string
      readonly required: readonly string[]
      readonly properties: Record<string, { readonly type?: string; readonly enum?: readonly string[] }>
    }
    expect(parameters.type).toBe('object')
    expect(parameters.required).toEqual(['title'])
    expect(parameters.properties.kind?.enum).toEqual(['cleanup', 'verify', 'fix', 'followup', 'decision'])
    const close = suite.tools[2]?.parameters as { readonly required: readonly string[] }
    expect(close.required).toEqual(['id', 'outcome'])
  })

  it('does nothing when the composition has no tool registry', () => {
    const suite = bench()
    const ctx = { get: () => undefined, logger: { info: (message: string) => suite.infos.push(message) } } as unknown as Context
    expect(() => registerAgentTools(ctx, suite.host)).not.toThrow()
    expect(suite.infos.join('\n')).toContain('没有工具注册表')
    expect(suite.tools).toHaveLength(0)
  })

  it('disposes every registration once', () => {
    const disposed: number[] = []
    const ctx = {
      get: () => ({ register: () => () => disposed.push(disposed.length) }),
      logger: { info: () => undefined },
    } as unknown as Context
    const dispose = registerAgentTools(ctx, new BacklogHost(home))
    dispose()
    expect(disposed).toHaveLength(3)
  })
})

describe('backlog_add', () => {
  it('records an item and answers with its short id', async () => {
    const suite = bench()
    const add = tool(suite, 'backlog_add')
    const answer = await add.execute(
      { title: '删除迁移留下的临时目录', kind: 'cleanup', acceptance: '目录不存在', paths: 'C:\\tmp\\a\nC:\\tmp\\b' },
      { agent: { id: 'session-7' } },
    )
    expect(answer['ok']).toBe(true)
    expect(answer['duplicate']).toBe(false)
    expect(String(answer['message'])).toContain('已记入遗留项')

    const stored = await suite.host.state()
    expect(stored.items).toHaveLength(1)
    expect(stored.items[0]?.origin).toEqual({ source: 'tool', sessionId: 'session-7' })
    expect(stored.items[0]?.paths).toEqual(['C:\\tmp\\a', 'C:\\tmp\\b'])
    expect(String(answer['id'])).toHaveLength(8)
  })

  it('reads the session id from either agent shape, and omits it without one', async () => {
    const suite = bench()
    const add = tool(suite, 'backlog_add')
    await add.execute({ title: '持久化的形状' }, { agent: { session: { id: 'session-8' } } })
    await add.execute({ title: '没有会话' })
    const stored = await suite.host.state()
    expect(stored.items.find((entry) => entry.title === '持久化的形状')?.origin).toEqual({
      source: 'tool',
      sessionId: 'session-8',
    })
    expect(stored.items.find((entry) => entry.title === '没有会话')?.origin).toEqual({ source: 'tool' })
  })

  it('answers the open item instead of recording a duplicate', async () => {
    const suite = bench()
    const add = tool(suite, 'backlog_add')
    const first = await add.execute({ title: '同一件事', dedupeKey: 'same' })
    const second = await add.execute({ title: '同一件事', dedupeKey: 'same' })
    expect(second['duplicate']).toBe(true)
    expect(second['id']).toBe(first['id'])
    expect(String(second['message'])).toContain('已在遗留项里')
    expect((await suite.host.state()).items).toHaveLength(1)
  })

  it('refuses an empty title and writes nothing', async () => {
    const suite = bench()
    const add = tool(suite, 'backlog_add')
    await expect(add.execute({})).rejects.toThrow()
    expect((await suite.host.state()).items).toHaveLength(0)
  })
})

describe('backlog_list', () => {
  it('answers an empty open list in words', async () => {
    const suite = bench()
    const list = tool(suite, 'backlog_list')
    const answer = await list.execute({})
    expect(answer['count']).toBe(0)
    expect(String(answer['message'])).toContain('没有未完成的遗留项')
  })

  it('lists open items with the fields a reader acts on', async () => {
    const suite = bench()
    await suite.host.add({
      title: '验收后删除',
      kind: 'verify',
      acceptance: '目录为空',
      paths: ['C:\\tmp\\a'],
      commands: ['rmdir C:\\tmp\\a'],
    })
    const list = tool(suite, 'backlog_list')
    const answer = await list.execute({})
    const message = String(answer['message'])
    expect(answer['count']).toBe(1)
    expect(message).toContain('[verify]')
    expect(message).toContain('验收：目录为空')
    expect(message).toContain('路径：C:\\tmp\\a')
    expect(message).toContain('命令：rmdir C:\\tmp\\a')
  })

  it('filters by status, with all as the escape hatch', async () => {
    const suite = bench()
    const open = await suite.host.add({ title: '还没做' })
    const closed = await suite.host.add({ title: '已经做了' })
    await suite.host.close(closed.item.id, { outcome: 'done' })
    const list = tool(suite, 'backlog_list')

    expect((await list.execute({})).count).toBe(1)
    expect((await list.execute({ status: 'done' })).count).toBe(1)
    expect((await list.execute({ status: 'all' })).count).toBe(2)
    expect(String((await list.execute({ status: 'open' })).message)).toContain(open.item.title)
  })

  it('caps the list and says how many were left out', async () => {
    const suite = bench()
    for (let index = 0; index < 5; index += 1) await suite.host.add({ title: `第 ${index} 件` })
    const list = tool(suite, 'backlog_list')
    const answer = await list.execute({ limit: 2 })
    expect(answer['count']).toBe(5)
    expect(String(answer['message'])).toContain('共 5 条，只显示前 2 条')
  })
})

describe('backlog_close', () => {
  it('closes an item by short id and records the agent as the closer', async () => {
    const suite = bench()
    const { item } = await suite.host.add({ title: '删掉临时分支' })
    const close = tool(suite, 'backlog_close')
    const answer = await close.execute({ id: item.id.slice(0, 8), outcome: 'done', note: '已删' })
    expect(answer['ok']).toBe(true)
    expect(String(answer['message'])).toContain('已完成')
    const stored = (await suite.host.state()).items[0]
    expect(stored?.status).toBe('done')
    expect(stored?.closedBy).toBe('agent')
    expect(stored?.note).toBe('已删')
  })

  it('answers in words for an id that is not there, without throwing', async () => {
    const suite = bench()
    const close = tool(suite, 'backlog_close')
    const answer = await close.execute({ id: 'missing', outcome: 'dropped' })
    expect(answer['ok']).toBe(false)
    expect(String(answer['message'])).toContain('没有找到')
  })
})
