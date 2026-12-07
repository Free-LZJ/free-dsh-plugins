/**
 * The Host half mounted the way the harness mounts it: one `apply`, nothing
 * else. Every other Host test drives a module directly, so this is the only one
 * that would catch a plugin that loads and then throws — a missing service, a
 * route registered under the wrong prefix, a policy section never added.
 *
 * @module @free-lzj/dsh-backlog/tests/apply
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { apply } from '../src/index.ts'
import { DISPATCH_PATH, ITEM_PATH, START_PATH, STATE_PATH } from '../src/protocol.ts'
import { POLICY_SECTION } from '../src/policy.ts'

/** One `systemPrompt.section` call. */
interface Section {
  readonly name: string
  readonly order: number
  readonly text: string
}

/** What one mount produced. */
interface Mounted {
  readonly tools: string[]
  readonly routes: string[]
  readonly sections: Section[]
  readonly info: string[]
  readonly disposers: (() => void)[]
}

/** The harness services this plugin looks for. */
interface Services {
  tools?: { register: (definition: { name: string }) => () => void }
  webServer?: { register: (route: { path: string }) => () => void }
  systemPrompt?: {
    section: (definition: Section) => () => void
    getSectionOrder: (name: string) => number | undefined
  }
}

/**
 * Mount the plugin on a context that records what it registered.
 * @param services - which harness services exist in this run.
 * @returns what `apply` did.
 */
function mount(services: Services): Mounted {
  const tools: string[] = []
  const routes: string[] = []
  const sections: Section[] = []
  const info: string[] = []
  const disposers: (() => void)[] = []
  const provided = new Map<string, unknown>()

  if (services.tools !== undefined) {
    provided.set('tools', {
      register: (definition: { name: string }) => {
        tools.push(definition.name)
        return () => undefined
      },
    })
  }
  if (services.webServer !== undefined) {
    provided.set('webServer', {
      register: (route: { path: string }) => {
        routes.push(route.path)
        return () => undefined
      },
    })
  }
  if (services.systemPrompt !== undefined) {
    provided.set('systemPrompt', {
      section: (definition: Section) => {
        sections.push(definition)
        return () => undefined
      },
      getSectionOrder: (name: string) => services.systemPrompt?.getSectionOrder(name),
    })
  }

  const effect = (body: () => unknown): unknown => {
    const dispose = body()
    if (typeof dispose === 'function') disposers.push(dispose as () => void)
    return dispose
  }
  const get = (name: string): unknown => provided.get(name)
  const scope = {
    effect,
    get,
    get webServer() {
      return provided.get('webServer')
    },
  }
  const ctx = {
    effect,
    get,
    logger: { info: (message: string) => info.push(message), warn: () => undefined },
    inject: (deps: readonly string[], body: (inner: typeof scope) => unknown) => {
      if (!deps.every((dep) => provided.has(dep))) return () => undefined
      return body(scope)
    },
  } as unknown as Context

  apply(ctx)
  return { tools, routes, sections, info, disposers }
}

let home = ''
let previous = ''

beforeEach(async () => {
  previous = process.env.DSH_HOME ?? ''
  home = await mkdtemp(join(tmpdir(), 'dsh-backlog-apply-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (previous === '') delete process.env.DSH_HOME
  else process.env.DSH_HOME = previous
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

describe('apply', () => {
  it('mounts every part when the harness offers all the services', () => {
    const mounted = mount({
      tools: { register: () => () => undefined },
      webServer: { register: () => () => undefined },
      systemPrompt: { section: () => () => undefined, getSectionOrder: () => undefined },
    })
    expect(mounted.tools).toEqual(['backlog_add', 'backlog_list', 'backlog_close'])
    expect(mounted.routes).toEqual([STATE_PATH, ITEM_PATH, DISPATCH_PATH, START_PATH])
    expect(mounted.sections.map((section) => section.name)).toEqual([POLICY_SECTION])
    expect(mounted.info.join('\n')).toContain(join(home, 'dsh-backlog', 'backlog.json'))
  })

  it('mounts what it can when the harness has no tools registry', () => {
    const mounted = mount({ webServer: { register: () => () => undefined } })
    expect(mounted.tools).toEqual([])
    expect(mounted.routes).toEqual([STATE_PATH, ITEM_PATH, DISPATCH_PATH, START_PATH])
    expect(mounted.sections).toEqual([])
  })

  it('mounts nothing but the file path when the harness has no web server', () => {
    const mounted = mount({ tools: { register: () => () => undefined } })
    expect(mounted.routes).toEqual([])
    expect(mounted.tools).toHaveLength(3)
  })
})
