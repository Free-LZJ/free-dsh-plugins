/**
 * The three things this plugin mounts besides the mention route.
 *
 * All run through `ctx.inject`, which is the part worth pinning: a deployment
 * without a skill registry or a tool registry must lose that one capability and
 * keep the rest, never fail the whole plugin.
 */

import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bskScopeName, MCP_SERVER_NAME, apply, mountBrowserTools, registerSkill } from '../src/index.ts'
import { MENTIONS_PATH } from '../src/protocol.ts'
import { BROWSER_SKILL } from '../src/skill.ts'

/** One recorded effect or plugin call, plus the fake context that made it. */
interface Bench {
  readonly ctx: Context
  /** Injectable service names this plugin asked to wait for. */
  readonly waited: string[][]
  /** Skill registrations the fake registry received. */
  readonly skills: unknown[]
  /** Plugin mounts that reached the MCP client module. */
  readonly plugins: unknown[]
  /** Event listeners the plugin subscribed, by event name. */
  readonly listeners: Map<string, unknown>
  /** Routes the fake web server received. */
  readonly routes: unknown[]
  /** Tool definitions the fake registry received, in registration order. */
  readonly tools: { name: string }[]
}

/**
 * Build a context that answers exactly the calls this plugin makes.
 *
 * `inject` runs its callback immediately, as Cordis does once every named
 * service exists — so the bench exercises the mounted path, and a missing
 * service is modelled by leaving the name out of the callback's own context.
 * @param services - service names the fake context serves.
 * @returns the fake context and what it recorded.
 */
function bench(services: readonly string[]): Bench {
  const waited: string[][] = []
  const skills: unknown[] = []
  const plugins: unknown[] = []
  const listeners = new Map<string, unknown>()
  const routes: unknown[] = []
  const tools: { name: string }[] = []
  const ctx = {
    logger: { info: () => undefined, warn: () => undefined },
    inject: (deps: string[], callback: (inner: unknown) => void) => {
      waited.push(deps)
      callback(ctx)
    },
    plugin: (mod: unknown, config: unknown) => {
      plugins.push({ mod, config })
      return () => undefined
    },
    effect: (fn: () => unknown) => {
      fn()
      return () => undefined
    },
    on: (name: string, listener: unknown) => {
      listeners.set(name, listener)
      return () => undefined
    },
    get: (name: string) => {
      if (!services.includes(name)) return undefined
      // Only the tool registry is called through, and only for `register`.
      return name === 'tools'
        ? {
            register: (definition: { name: string }) => {
              tools.push(definition)
              return () => undefined
            },
          }
        : {}
    },
    skills: {
      register: (skill: unknown) => {
        skills.push(skill)
        return () => undefined
      },
    },
    webServer: {
      register: (route: unknown) => {
        routes.push(route)
        return () => undefined
      },
    },
  } as unknown as Context
  return { ctx, waited, skills, plugins, listeners, routes, tools }
}

describe('registerSkill', () => {
  it('registers the bundled browser skill', () => {
    const b = bench(['skills'])
    registerSkill(b.ctx)
    expect(b.skills).toEqual([BROWSER_SKILL])
  })

  it('waits for the skill registry instead of reading it eagerly', () => {
    const b = bench(['skills'])
    registerSkill(b.ctx)
    expect(b.waited).toEqual([['skills']])
  })
})

describe('mountBrowserTools', () => {
  it('mounts the MCP client under the bsk server name', () => {
    const b = bench(['tools', 'systemPrompt'])
    mountBrowserTools(b.ctx)
    expect(b.waited).toEqual([['tools', 'systemPrompt']])
    expect(b.plugins).toHaveLength(1)
    const mounted = b.plugins[0] as {
      config: { serverName: string; transport: string; args: string[]; env?: Record<string, string> }
    }
    expect(mounted.config.serverName).toBe(MCP_SERVER_NAME)
    expect(mounted.config.transport).toBe('stdio')
    expect(mounted.config.args).toEqual(['mcp'])
    // The tools half must land in the same caller scope as the mention half, or
    // one Host keeps two BrowserSkill sessions (and borrows collide).
    expect(mounted.config.env).toEqual({ BSK_SCOPE: bskScopeName() })
  })
})

describe('apply', () => {
  // Starting the Host unpacks the bundled extension. Redirect that write into a
  // temp directory: the test would otherwise overwrite the copy the browser on
  // this machine has loaded, and a test must not depend on the home directory.
  const sandbox = join(tmpdir(), `dsh-browser-use-mount-${process.pid}`)
  const previousDir = process.env['DSH_BROWSER_USE_EXTENSION_DIR']
  beforeAll(() => {
    process.env['DSH_BROWSER_USE_EXTENSION_DIR'] = sandbox
  })
  afterAll(async () => {
    if (previousDir === undefined) delete process.env['DSH_BROWSER_USE_EXTENSION_DIR']
    else process.env['DSH_BROWSER_USE_EXTENSION_DIR'] = previousDir
    const { rm } = await import('node:fs/promises')
    await rm(sandbox, { recursive: true, force: true })
  })

  it('wires the failure guidance before the tools that can fail', () => {
    const b = bench([])
    apply(b.ctx)
    // Without this hook a missing extension reaches the model as a bare JSON error.
    expect(b.listeners.has('tools/post-execute')).toBe(true)
  })

  it('registers the two browser profile tools', () => {
    const b = bench(['tools'])
    apply(b.ctx)
    // 这两个工具是「不要碰我正在用的浏览器」的唯一入口，挂不上去就只剩一句空描述。
    expect(b.tools.map(tool => tool.name)).toEqual(['browser_profile_open', 'browser_profile_close'])
  })

  it('mounts the mention route and the bundled skill', () => {
    const b = bench([])
    apply(b.ctx)
    const route = b.routes[0] as { path: string; kind: string }
    expect(route.path).toBe(MENTIONS_PATH)
    expect(route.kind).toBe('exact')
    expect(b.skills).toEqual([BROWSER_SKILL])
  })
})
