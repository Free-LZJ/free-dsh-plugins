/**
 * Side chats: conversations dsh-sidenote forked out of a main session.
 *
 * The shipped sidebar never lists them because dsh-sidenote rewrites the
 * shipped `sidebar.workspaces` component and filters its `useSessions` input.
 * This plugin renders its own component at a shadowing priority, so that
 * rewrite lands on a component nobody renders while we read the raw list — the
 * side chats show up again.
 *
 * dsh-sidenote records the ids it hides in one localStorage key and only writes
 * it when the set grows; it never exposes the set through a slot or a service.
 * Reading that key back is the only seam available to a competing renderer.
 * The record is browser-local, so a `storage` event covers the other tabs and a
 * slow poll covers this tab (writing to localStorage fires no event here).
 */

/** localStorage key where dsh-sidenote records the ids of its side chats. */
export const SIDE_CHATS_KEY = 'dsh-sidenote:side-sessions:v1'

/** How often this tab re-reads the record; other tabs arrive by event. */
const POLL_MS = 1_000

/** The storage surface this source needs; narrowed so tests can stand in. */
export interface SideChatStorage {
  getItem(key: string): string | null
}

/** Construction seams; the defaults are the real browser globals. */
export interface SideChatDeps {
  /** Explicit `undefined` means "no storage at all" (the node tests use it). */
  readonly storage?: SideChatStorage | undefined
  readonly intervalMs?: number
}

/** What the browser renders; a stable reference until the set changes. */
export type SideChatSnapshot = ReadonlySet<string>

const EMPTY: SideChatSnapshot = new Set<string>()

/** Parse the stored record; unknown shapes mean "nothing hidden". */
export function readSideChatIds(raw: string | null): SideChatSnapshot {
  if (raw === null || raw === '') return EMPTY
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return EMPTY
  }
  if (typeof parsed !== 'object' || parsed === null) return EMPTY
  const ids = (parsed as { readonly ids?: unknown }).ids
  if (!Array.isArray(ids)) return EMPTY
  const clean = ids.filter((id): id is string => typeof id === 'string' && id !== '')
  return clean.length === 0 ? EMPTY : new Set(clean)
}

/**
 * Read the side-chat ids dsh-sidenote hides, and keep them current.
 *
 * Absent storage (a non-browser test, a locked-down embedding) degrades to the
 * empty set: the sidebar then lists side chats like any other session, which is
 * the pre-existing behaviour rather than a failure.
 */
export class SideChatSource {
  private readonly storage: SideChatStorage | undefined

  private readonly intervalMs: number

  private snapshot: SideChatSnapshot = EMPTY

  private readonly listeners = new Set<() => void>()

  private timer: ReturnType<typeof setInterval> | undefined

  private detach: (() => void) | undefined

  constructor(deps: SideChatDeps = {}) {
    this.storage = deps.storage ?? (typeof localStorage === 'undefined' ? undefined : localStorage)
    this.intervalMs = deps.intervalMs ?? POLL_MS
  }

  /** The current hidden set; the same reference until it changes. */
  getSnapshot = (): SideChatSnapshot => this.snapshot

  /** Subscribe; the first listener starts watching. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1) this.open()
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) this.close()
    }
  }

  /** Stop watching; calling it again is harmless. */
  dispose(): void {
    this.listeners.clear()
    this.close()
  }

  private open(): void {
    this.refresh()
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const onStorage = (event: StorageEvent): void => {
        if (event.key !== null && event.key !== SIDE_CHATS_KEY) return
        this.refresh()
      }
      window.addEventListener('storage', onStorage)
      this.detach = () => { window.removeEventListener('storage', onStorage) }
    }
    if (this.intervalMs > 0) {
      this.timer = setInterval(() => { this.refresh() }, this.intervalMs)
      ;(this.timer as { unref?: () => void } | undefined)?.unref?.()
    }
  }

  private close(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    this.detach?.()
    this.detach = undefined
  }

  private refresh(): void {
    const next = readSideChatIds(this.storage?.getItem(SIDE_CHATS_KEY) ?? null)
    if (same(next, this.snapshot)) return
    this.snapshot = next
    for (const listener of [...this.listeners]) listener()
  }
}

/** The part of a slot entry that says who registered it. */
export interface SlotSeat {
  readonly options?: { readonly id?: string | undefined } | undefined
  readonly registrant?: string | undefined
}

/** The settings-section id dsh-sidenote registers when its client half loads. */
const SIDENOTE_ID = 'dsh-sidenote'

/**
 * Whether dsh-sidenote's client half is loaded.
 *
 * It exposes no service to ask for, and it only writes its localStorage record
 * once a side chat already exists — so a fresh install would look identical to
 * a missing one. Its settings section, however, is registered unconditionally
 * at load time, which makes that slot the reliable presence probe.
 * @param entries - the `settings.section` entries currently registered.
 * @returns whether one of them belongs to dsh-sidenote.
 */
export function hasSidenote(entries: readonly SlotSeat[]): boolean {
  return entries.some(entry => entry.options?.id === SIDENOTE_ID || entry.registrant === SIDENOTE_ID)
}

/** Whether two sets hold the same ids; sizes differ fast, so check that first. */
export function same(left: SideChatSnapshot, right: SideChatSnapshot): boolean {
  if (left === right) return true
  if (left.size !== right.size) return false
  for (const id of left) if (!right.has(id)) return false
  return true
}
