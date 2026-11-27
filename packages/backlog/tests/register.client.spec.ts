// @vitest-environment jsdom
/**
 * The workbench contract from the adopting side: the panel seat a backlog keeps
 * in both modes, and the sidebar row it hands over to a workbench.
 *
 * The failure this guards against is the quiet one — a panel that registers but
 * opens nothing, or a row that stays behind and shows the plugin twice.
 *
 * @module @free-lzj/dsh-backlog/tests/register
 */

import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { apply } from '../src/client/index.ts'
import { PANEL_ID } from '../src/protocol.ts'
import { NS } from '../src/protocol.ts'

/** A recorded slot registration. */
interface SlotEntry {
  readonly name: string
  readonly key?: string
  readonly id?: string
  readonly order?: number
}

/** What one bench recorded. */
interface Bench {
  readonly main: SlotEntry[]
  readonly rows: SlotEntry[]
  readonly dictionaries: string[]
  readonly adopted: unknown[]
  readonly effects: number
  /** Make a service appear, which runs the injections waiting for it. */
  provide(name: string, value: unknown): void
  readonly ctx: Context
}

/**
 * Stand in for the browser context, keeping what the plugin registered.
 * @returns the context plus what it did.
 */
function bench(): Bench {
  const main: SlotEntry[] = []
  const rows: SlotEntry[] = []
  const dictionaries: string[] = []
  const adopted: unknown[] = []
  const services = new Map<string, unknown>()
  const waiting: { readonly deps: readonly string[]; readonly run: () => unknown }[] = []
  const effects: (() => void)[] = []

  const slots = {
    register: (definition: SlotEntry) => {
      const bucket = definition.name === 'main' ? main : rows
      bucket.push(definition)
      // 撤seat 要真的从列表里消失——只返回一个空 disposer 会让「交出去又没交」看起来都像注册着。
      return () => {
        const index = bucket.indexOf(definition)
        if (index >= 0) bucket.splice(index, 1)
      }
    },
    inject: (_name: string, body: () => unknown) => body(),
  }
  const scope = {
    get: (name: string) => services.get(name),
    effect: (body: () => unknown) => {
      const dispose = body()
      effects.push(typeof dispose === 'function' ? (dispose as () => void) : () => undefined)
      return dispose
    },
    slots,
  }
  const ctx = {
    effect: scope.effect,
    slots,
    get: scope.get,
    locale: {
      bind: (namespace: string) => (key: string) => `${namespace}:${key}`,
      register: (namespace: string, _dictionary: unknown) => {
        dictionaries.push(namespace)
        return () => undefined
      },
    },
    inject: (deps: readonly string[], body: (inner: typeof scope) => unknown) => {
      if (!deps.every((dep) => services.has(dep))) {
        waiting.push({ deps, run: () => body(scope) })
        return () => undefined
      }
      return body(scope)
    },
  } as unknown as Context

  return {
    main,
    rows,
    dictionaries,
    adopted,
    get effects() { return effects.length },
    provide(name, value) {
      services.set(name, value)
      for (const [index, entry] of [...waiting].entries()) {
        if (!entry.deps.every((dep) => services.has(dep))) continue
        waiting.splice(index, 1)
        entry.run()
      }
    },
    ctx,
  }
}

describe('backlog panel registration', () => {
  it('keeps a main seat and a sidebar row while no workbench answers', () => {
    const suite = bench()
    apply(suite.ctx)
    expect(suite.main.map((entry) => entry.key)).toEqual([PANEL_ID])
    expect(suite.rows.map((entry) => entry.id)).toEqual([PANEL_ID])
    expect(suite.rows[0]?.order).toBe(40)
  })

  it('registers both dictionaries and the stylesheet', () => {
    const suite = bench()
    apply(suite.ctx)
    expect(suite.dictionaries).toEqual([NS])
    expect(document.querySelector('style[data-plugin-css="dsh-backlog"]')).not.toBeNull()
  })

  it('hands the sidebar row over to a workbench that is already there', () => {
    const suite = bench()
    const registered: unknown[] = []
    suite.provide('workbench', {
      register: (descriptor: unknown) => {
        registered.push(descriptor)
        return () => undefined
      },
    })
    apply(suite.ctx)
    // 工作台在：面板位留着（工作台按 main 键打开），侧边栏那一行交出去。
    expect(suite.main.map((entry) => entry.key)).toEqual([PANEL_ID])
    expect(suite.rows).toHaveLength(0)
    expect(registered).toHaveLength(1)
    expect((registered[0] as { id: string }).id).toBe(PANEL_ID)
  })

  it('takes the row back when the workbench goes away', () => {
    const suite = bench()
    const disposers: (() => void)[] = []
    suite.provide('workbench', {
      register: () => {
        const dispose = (): void => undefined
        disposers.push(dispose)
        return dispose
      },
    })
    let handBack: (() => void) | undefined
    const ctx = suite.ctx as unknown as {
      inject: (deps: readonly string[], body: (inner: unknown) => unknown) => unknown
    }
    const original = ctx.inject
    ctx.inject = (deps, body) => original.call(ctx, deps, (inner) => {
      handBack = body(inner) as () => void
    })
    apply(suite.ctx)
    expect(suite.rows).toHaveLength(0)
    handBack?.()
    expect(suite.rows.map((entry) => entry.id)).toEqual([PANEL_ID])
  })
})
