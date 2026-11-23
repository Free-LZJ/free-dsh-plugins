/**
 * 两个 profile 工具的注册与参数映射。
 *
 * 这两个工具是模型能碰到的唯一入口，跑不起来的表现是「插件装上了但工具不存在」，
 * 所以这里钉三件事：缺工具注册表时只是少一个能力（不 fail 整个插件）、参数怎么
 * 映射到 `BrowserProfileHost`、回执文案里有没有下一步该做什么。
 *
 * `defineTool` 用的是真包（不是 mock）：定义里写错一个 schema 字段，在真实 Host
 * 里就是启动即抛，这里也要能提前炸。
 */

import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import type { BrowserProfileInstance, BrowserProfileLaunchRequest } from '../src/profiles/contract.ts'
import type { BrowserProfileHost } from '../src/profiles/launch.ts'
import { registerBrowserProfileTools } from '../src/profiles/tools.ts'

/** 工具定义里本测试关心到的形状。 */
interface ToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: {
    readonly type: string
    readonly properties: Record<string, { type: string; enum?: readonly string[] }>
  }
  readonly output: {
    readonly schema: unknown
    render(args: Record<string, unknown>, value: Record<string, unknown>): { type: string; text: string }[]
  }
  execute(args: Record<string, unknown>, exec: unknown): Promise<unknown>
}

/** 一次注册调用记录下来的东西，加上假 Host 的调用记录。 */
interface Bench {
  readonly ctx: Context
  /** `tools.register` 收到的定义。 */
  readonly tools: ToolDefinition[]
  /** `launch` 收到的请求。 */
  readonly launches: BrowserProfileLaunchRequest[]
  /** `close` 收到的目标。 */
  readonly closes: unknown[]
  /** `logger.info` 收到的文案。 */
  readonly logs: string[]
}

const INSTANCE: BrowserProfileInstance = {
  instance_id: 'inst-1',
  channel: 'edge',
  executable: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  profile_dir: 'C:\\tmp\\dsh-bsk-profile-abc',
  pid: 4242,
  url: 'about:blank',
}

/**
 * Build a context that answers exactly what `registerBrowserProfileTools` asks.
 * @param options - `registry: false` models a deployment without the tools service.
 * @returns the fake context and what it recorded.
 */
function fixture(
  options: {
    readonly registry?: boolean
    readonly closed?: unknown
    readonly launch?: () => Promise<BrowserProfileInstance>
  } = {},
): Bench {
  const tools: ToolDefinition[] = []
  const launches: BrowserProfileLaunchRequest[] = []
  const closes: unknown[] = []
  const logs: string[] = []
  const host = {
    async launch(request: BrowserProfileLaunchRequest = {}) {
      launches.push(request)
      return options.launch === undefined ? INSTANCE : options.launch()
    },
    async close(target: unknown) {
      closes.push(target)
      return options.closed
    },
  } as unknown as BrowserProfileHost
  const ctx = {
    logger: { info: (message: string) => logs.push(message) },
    get: (name: string) =>
      name !== 'tools' || options.registry === false
        ? undefined
        : {
            register: (definition: ToolDefinition) => {
              tools.push(definition)
              return () => undefined
            },
          },
  } as unknown as Context
  registerBrowserProfileTools(ctx, host)
  return { ctx, tools, launches, closes, logs }
}

/** 按名字取一个已注册的工具。 */
function tool(b: Bench, name: string): ToolDefinition {
  const found = b.tools.find(candidate => candidate.name === name)
  if (found === undefined) throw new Error(`没有注册 ${name}（已注册：${b.tools.map(t => t.name).join(', ')}）`)
  return found
}

describe('registerBrowserProfileTools', () => {
  it('registers both profile tools', () => {
    const b = fixture()
    expect(b.tools.map(t => t.name)).toEqual(['browser_profile_open', 'browser_profile_close'])
    expect(b.logs).toEqual([])
  })

  it('loses only this capability when the deployment has no tool registry', () => {
    const b = fixture({ registry: false })
    expect(b.tools).toEqual([])
    // 不能静静地什么都不干：Host 日志里要能看出是「没有工具注册表」。
    expect(b.logs).toHaveLength(1)
    expect(b.logs[0]).toContain('没有工具注册表')
  })

  it('describes the temporary/persistent choice on the open tool', () => {
    const b = fixture()
    expect(tool(b, 'browser_profile_open').parameters.properties['profile']?.enum).toEqual(['temporary', 'persistent'])
    expect(tool(b, 'browser_profile_open').description).toContain('bsk session start --browser')
    // 用户自己的浏览器不能被误伤，close 的描述里要说清。
    expect(tool(b, 'browser_profile_close').description).toContain('用户自己的浏览器不会被关掉')
  })

  it('passes every argument through, and omits the ones the model left out', async () => {
    const b = fixture()
    const open = tool(b, 'browser_profile_open')
    await open.execute({ channel: 'chrome', url: 'http://127.0.0.1:8899/', profile: 'persistent', name: 'work', headless: true }, {})
    expect(b.launches).toEqual([
      { channel: 'chrome', url: 'http://127.0.0.1:8899/', profile: 'persistent', name: 'work', headless: true },
    ])
    await open.execute({}, {})
    expect(b.launches[1]).toEqual({})
  })

  it('returns the instance fields the output schema declares', async () => {
    const b = fixture()
    await expect(tool(b, 'browser_profile_open').execute({}, {})).resolves.toEqual({
      instance_id: 'inst-1',
      channel: 'edge',
      executable: INSTANCE.executable,
      profile_dir: INSTANCE.profile_dir,
      pid: 4242,
      url: 'about:blank',
    })
  })

  it('tells the model how to attach a session to the new instance', () => {
    const b = fixture()
    const [block] = tool(b, 'browser_profile_open').output.render({} as never, {
      instance_id: 'inst-1',
      channel: 'edge',
      executable: INSTANCE.executable,
      profile_dir: INSTANCE.profile_dir,
      pid: 4242,
      url: 'about:blank',
    })
    expect(block?.type).toBe('text')
    expect(block?.text).toContain('bsk session start --browser inst-1')
  })

  it('refuses a close call that names no target', async () => {
    const b = fixture()
    await expect(tool(b, 'browser_profile_close').execute({}, {})).rejects.toThrow(
      'browser_profile_close 需要 instance_id 或 pid 之一',
    )
    expect(b.closes).toEqual([])
  })

  it('closes by instance id or by pid alone', async () => {
    const b = fixture({
      closed: { instance_id: 'inst-1', pid: 4242, profile_dir: 'C:\\tmp\\p', profile_removed: true },
    })
    await expect(tool(b, 'browser_profile_close').execute({ instance_id: 'inst-1' }, {})).resolves.toEqual({
      closed: true,
      instance_id: 'inst-1',
      pid: 4242,
      profile_dir: 'C:\\tmp\\p',
      profile_removed: true,
    })
    b.closes.length = 0
    await tool(b, 'browser_profile_close').execute({ pid: 4242 }, {})
    expect(b.closes).toEqual([{ pid: 4242 }])
  })

  it('reports an unknown target instead of pretending it closed something', async () => {
    const b = fixture({ closed: undefined })
    await expect(tool(b, 'browser_profile_close').execute({ instance_id: 'gone' }, {})).resolves.toEqual({
      closed: false,
    })
  })

  it('says so when the temporary directory survived the close', () => {
    const b = fixture()
    const [block] = tool(b, 'browser_profile_close').output.render({} as never, {
      closed: true,
      instance_id: 'inst-1',
      pid: 4242,
      profile_dir: 'C:\\tmp\\p',
      profile_removed: false,
    })
    expect(block?.text).toContain('C:\\tmp\\p')
    expect(block?.text).toContain('没删掉')
  })
})
