/**
 * What the operator has already read, kept across host restarts.
 *
 * The host knows "跑完了但没人看" (its `completionUnread`), but it keeps that
 * knowledge in Host memory only: a Host restart forgets every read state and
 * treats all history as read. This module is the sidebar's own durable half —
 * a per-session watermark holding the `updatedAt` the operator last saw — so
 * the three row states survive a page reload *and* a Host restart.
 *
 * Authority: this record is the single source of truth for "读没读过". The
 * host's `completionUnread` is only an input that marks a session unread while
 * the page is live; the row state itself always comes from here plus the live
 * running flag. The two never disagree in a way the UI has to reconcile:
 * opening a session writes the watermark at once, which is exactly the moment
 * the host clears its own flag.
 *
 * A first sighting is recorded too, so a session that appears after the page
 * loaded is known from then on — otherwise every new row would look unread.
 * The one exception is a session the host already reports as unread: it gets
 * the zero watermark, which keeps it unread until opened *and* keeps that fact
 * across a Host restart.
 *
 * Storage shape (key `dsh.workspace-sidebar.read.v1`):
 * `{ "version": 1, "seenAt": { "<sessionId>": <updatedAt ms> } }`.
 * A document written by a newer build (version > 1) is read as empty but never
 * overwritten — see {@link parseRead} — so a downgrade cannot destroy state a
 * newer sidebar owns.
 *
 * @module @free-lzj/dsh-workspace-sidebar/client/read-state
 */

/** localStorage key of the reading watermarks. */
export const READ_KEY = 'dsh.workspace-sidebar.read.v1'

/** How many watermarks beyond the live session list are kept. */
const KEEP_RECENT = 200

/** The persisted reading record. */
export interface ReadState {
  /** Schema version; a newer version is never overwritten. */
  readonly version: 1
  /** Session id → the `updatedAt` the operator has already seen (0 = known unread). */
  readonly seenAt: Readonly<Record<string, number>>
}

/** One parsed document plus whether this build may write over it. */
export interface ReadSnapshot {
  /** The normalized record, or the empty record when nothing usable is stored. */
  readonly state: ReadState
  /** False when the stored document belongs to a newer schema. */
  readonly writable: boolean
}

/** One session the first-sighting pass may record. */
export interface ObservedEntry {
  /** Plain session id. */
  readonly sessionId: string
  /** The session's last update, in ms. */
  readonly updatedAt: number
  /** Whether the host still reports this session as unread. */
  readonly unread: boolean
}

/** The empty record; also the fallback for anything unusable on disk. */
export const EMPTY_READ: ReadState = { version: 1, seenAt: {} }

/**
 * Interpret the stored text.
 *
 * Tolerant on purpose: a corrupt or foreign document reads as empty instead of
 * throwing, because a broken sidebar is worse than a forgotten watermark. A
 * future schema is preserved (see {@link ReadSnapshot.writable}).
 *
 * @param text - the raw localStorage value, or null when nothing is stored.
 * @returns the normalized record and whether it may be overwritten.
 */
export function parseRead(text: string | null): ReadSnapshot {
  if (text === null || text.trim() === '') return { state: EMPTY_READ, writable: true }
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return { state: EMPTY_READ, writable: true }
  }
  if (typeof parsed !== 'object' || parsed === null) return { state: EMPTY_READ, writable: true }
  const record = parsed as Record<string, unknown>
  const version = record['version']
  if (typeof version === 'number' && version > 1) return { state: EMPTY_READ, writable: false }
  // Version 1 stores `seenAt`; the legacy spellings are read so a rename cannot
  // silently drop everyone's history. Both are normalized to the same shape.
  const source = record['seenAt'] ?? record['seen']
  return { state: normalizeSeen(source), writable: true }
}

/**
 * Normalize one id→timestamp map, dropping anything that is not a usable entry.
 * @param source - the raw stored field.
 * @returns a v1 record holding only finite, non-negative timestamps.
 */
function normalizeSeen(source: unknown): ReadState {
  if (typeof source !== 'object' || source === null) return EMPTY_READ
  const seenAt: Record<string, number> = {}
  let any = false
  for (const [id, value] of Object.entries(source as Record<string, unknown>)) {
    if (id === '') continue
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue
    seenAt[id] = value
    any = true
  }
  return any ? { version: 1, seenAt } : EMPTY_READ
}

/**
 * Serialize the record for storage.
 * @param state - the record to keep.
 * @returns the JSON text to write.
 */
export function serializeRead(state: ReadState): string {
  return JSON.stringify({ version: 1, seenAt: state.seenAt })
}

/**
 * Record that the operator has seen one session up to `updatedAt`.
 *
 * Monotonic: a timestamp never moves backwards, and the unchanged case returns
 * the same reference so React can skip the re-render (the page ticks once a
 * second while a session is open).
 *
 * @param state - the current record.
 * @param sessionId - the session that was seen.
 * @param updatedAt - its last update at the moment of seeing it.
 * @returns the next record, or `state` when nothing advanced.
 */
export function markSeen(state: ReadState, sessionId: string, updatedAt: number): ReadState {
  if (sessionId === '' || !Number.isFinite(updatedAt) || updatedAt <= 0) return state
  const previous = state.seenAt[sessionId]
  if (previous !== undefined && previous >= updatedAt) return state
  return { version: 1, seenAt: { ...state.seenAt, [sessionId]: updatedAt } }
}

/**
 * Whether a session's newest turn arrived after the operator last saw it.
 * A session this build has never recorded is not unread — it is simply new.
 * @param state - the current record.
 * @param sessionId - the session to test.
 * @param updatedAt - its last update.
 * @returns true when there is something unseen to read.
 */
export function isUnread(state: ReadState, sessionId: string, updatedAt: number): boolean {
  const stored = state.seenAt[sessionId]
  if (stored === undefined || !Number.isFinite(updatedAt)) return false
  return updatedAt > stored
}

/**
 * Record every session this build has not seen before.
 *
 * Called on each session snapshot, so a session that appears after the page
 * loaded is known from then on rather than reading as unread forever. A session
 * the host already reports as unread is recorded with the zero watermark, which
 * keeps it unread until opened and survives a Host restart.
 *
 * @param state - the current record.
 * @param entries - the sessions currently listed.
 * @returns the next record, or `state` when nothing was new.
 */
export function observeRead(state: ReadState, entries: readonly ObservedEntry[]): ReadState {
  let seenAt: Record<string, number> | undefined
  for (const entry of entries) {
    if (entry.sessionId === '' || entry.updatedAt <= 0) continue
    if (state.seenAt[entry.sessionId] !== undefined) continue
    seenAt ??= { ...state.seenAt }
    seenAt[entry.sessionId] = entry.unread ? 0 : entry.updatedAt
  }
  return seenAt === undefined ? state : { version: 1, seenAt }
}

/**
 * Drop watermarks for sessions that no longer exist.
 *
 * The live list always keeps its ids; everything else survives only as the
 * most recent `KEEP_RECENT` entries, which keeps the record bounded without
 * forgetting a session that is merely filtered out of view right now.
 *
 * @param state - the current record.
 * @param live - ids present in the current session list.
 * @returns the next record, or `state` when nothing was dropped.
 */
export function pruneRead(state: ReadState, live: ReadonlySet<string>): ReadState {
  const stale = Object.keys(state.seenAt).filter((id) => !live.has(id))
  if (stale.length === 0) return state
  if (stale.length <= KEEP_RECENT) {
    // Keep every watermark that still has a live session; only prune when the
    // overflow is real, so a filtered-out session keeps its record.
    return state
  }
  const seenAt: Record<string, number> = {}
  for (const id of live) {
    const value = state.seenAt[id]
    if (value !== undefined) seenAt[id] = value
  }
  const recent = stale
    .map((id) => [id, state.seenAt[id]!] as const)
    .sort((left, right) => right[1] - left[1])
    .slice(0, KEEP_RECENT)
  for (const [id, value] of recent) seenAt[id] = value
  return { version: 1, seenAt }
}
