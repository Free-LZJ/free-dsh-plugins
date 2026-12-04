// @vitest-environment jsdom
/**
 * Replacing a workbench-owned slot after a hot reload must not rely on
 * descending priorities or on the previous fiber cleaning up first.
 *
 * @module @free-lzj/dsh-workbench/tests/owned-slot
 */

import { Context } from '@deepseek-ai/cordis'
import '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { describe, expect, it } from 'vitest'
import { registerOwnedSlot } from '../src/client/owned-slot.ts'

declare global {
  // eslint-disable-next-line no-var -- assigned by the shared test module table.
  var __DSH_TEST_MODULES__: { get(id: string): unknown } | undefined
}

const renderer = globalThis.__DSH_TEST_MODULES__?.get('@deepseek-ai/dsh-client-ui-renderer') as
  | typeof import('@deepseek-ai/dsh-client-ui-renderer/client')
  | undefined

/** Mount a plugin that registers one owner. */
async function mount(ctx: Context, owner: string, label: string) {
  return await ctx.plugin(Object.assign((inner: Context) => {
    registerOwnedSlot(inner, owner, 'main', {
      name: 'main',
      key: 'panel',
      label: () => label,
    }, () => label)
  }, { inject: ['slots'] }))
}

/** Build a real slot registry with one keyed slot. */
async function bench(): Promise<{ ctx: Context; slots: SlotRegistry }> {
  if (renderer === undefined) throw new Error('renderer module was not registered')
  const ctx = new Context()
  await ctx.plugin(renderer.SlotRegistry).await()
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({
    name: 'root',
    children: { main: { kind: 'keyed', scope: 'root' } },
  } as never, () => null)
  return { ctx, slots }
}

describe('workbench-owned slots', () => {
  it('replaces the previous generation at the same priority', async () => {
    const { ctx, slots } = await bench()
    const first = await mount(ctx, 'main:probe', 'old')
    await mount(ctx, 'main:probe', 'new')

    const entries = slots.entries('main')
    expect(entries.map(entry => entry.options.key)).toEqual(['panel'])
    expect(entries[0]?.options.priority).toBeUndefined()
    expect(entries[0]?.registrant).toBe('main:probe')
    expect(entries[0]?.component).toBeTypeOf('function')

    await first.dispose()
    expect(slots.entries('main')).toHaveLength(1)
  })

  it('removes the entry when its current owner unloads', async () => {
    const { ctx, slots } = await bench()
    const fiber = await mount(ctx, 'main:dispose', 'panel')
    expect(slots.entries('main')).toHaveLength(1)

    await fiber.dispose()
    expect(slots.entries('main')).toHaveLength(0)
  })
})
