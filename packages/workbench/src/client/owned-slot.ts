/**
 * Idempotent registration for slots owned by the workbench itself.
 *
 * A hot reload can replace module code before the old fiber has finished its
 * cleanup. The slot registry deliberately rejects two entries at the same
 * priority, so a page-global owner ledger gives the replacement one explicit
 * disposer to run first.
 *
 * @module @free-lzj/dsh-workbench/client/owned-slot
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'

/** The page-global key; `Symbol.for` survives replacement of this module. */
const OWNERS = Symbol.for('@free-lzj/dsh-workbench/client/owned-slots')

type Owners = Map<string, () => void>

/** Read the page-global owner ledger. */
function owners(): Owners {
  const scope = globalThis as typeof globalThis & { [OWNERS]?: Owners }
  scope[OWNERS] ??= new Map()
  return scope[OWNERS]
}

/**
 * Register one slot entry under a stable owner id.
 *
 * Registering the same owner again disposes the previous attempt before the new
 * one reaches the registry. Unloading the owner's fiber removes only its own
 * current entry, so a late disposal from the old plugin code cannot withdraw a
 * replacement.
 *
 * @param ctx - browser context owning the slot service.
 * @param owner - stable identity such as `main:workbench`.
 * @param name - slot name to inject into.
 * @param options - slot registration options.
 * @param component - slot component.
 */
export function registerOwnedSlot(
  ctx: ClientContext,
  owner: string,
  name: string,
  options: Record<string, unknown>,
  component: unknown,
): void {
  const ledger = owners()
  ledger.get(owner)?.()

  const slots = (ctx as unknown as {
    slots: {
      inject(slot: string, setup: () => () => void): () => void
      register(options: never, component: never): () => void
    }
  }).slots
  let detach: (() => void) | undefined
  let release: (() => void) | undefined
  let disposed = false

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    detach?.()
    detach = undefined
    release?.()
    release = undefined
    if (ledger.get(owner) === dispose) ledger.delete(owner)
  }

  ledger.set(owner, dispose)
  ctx.effect(() => () => { dispose() }, `workbench: ${owner}`)
  detach = slots.inject(name, () => {
    release = slots.register({ ...options, registrant: owner } as never, component as never)
    return () => {
      release?.()
      release = undefined
    }
  })
}
