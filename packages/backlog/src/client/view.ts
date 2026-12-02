/**
 * The order and the grouping the page draws with.
 *
 * The Host answers one canonical order (waiting longest first, finished newest
 * first) and every reader gets it. Sorting and grouping are preferences of this
 * page, not rules of the ledger: they are computed here from the document the
 * Host sent, so tools, other readers and `backlog.json` keep the one Host order
 * instead of growing a second, competing one.
 *
 * @module @free-lzj/dsh-backlog/client/view
 */

import type {
  BacklogItem,
  BacklogKind,
  BacklogSessionInfo,
  BacklogSessionWorkspace,
} from '../protocol.ts'

/** How rows are ordered. `oldest` is the Host's own order. */
export const BACKLOG_SORTS = ['oldest', 'newest', 'updated'] as const

/** One of {@link BACKLOG_SORTS}. */
export type BacklogSort = (typeof BACKLOG_SORTS)[number]

/** What rows are grouped by. */
export const BACKLOG_GROUPS = ['none', 'workspace', 'session', 'kind'] as const

/** One of {@link BACKLOG_GROUPS}. */
export type BacklogGroupBy = (typeof BACKLOG_GROUPS)[number]

/** The two choices the page remembers between visits. */
export interface BacklogViewPrefs {
  /** Row order inside a group. */
  readonly sort: BacklogSort
  /** What the rows are grouped by. */
  readonly group: BacklogGroupBy
}

/** The Host's order, one list: what a reader sees before choosing anything. */
export const DEFAULT_PREFS: BacklogViewPrefs = { sort: 'oldest', group: 'none' }

/** Where the page remembers the choice. */
export const PREFS_STORAGE_KEY = 'dsh-backlog.view'

/** The part of `Storage` this module uses; a page has one, a test may not. */
export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** One group of rows, in the order the page draws them. */
export interface BacklogGroupView {
  /** Stable key; also what the list keys on across renders. */
  readonly key: string
  /** What the group is; `none` is the single ungrouped list. */
  readonly by: BacklogGroupBy
  /** The workspace, when grouping by workspace and this group has one. */
  readonly workspace?: BacklogSessionWorkspace
  /** The source session, when grouping by session and this group has one. */
  readonly sessionId?: string
  /** The kind, when grouping by kind. */
  readonly kind?: BacklogKind
  /** Rows in this group, already ordered. */
  readonly items: readonly BacklogItem[]
}

/** A group before its rows are attached. */
type GroupIdentity = Omit<BacklogGroupView, 'items'>

/**
 * The page's storage, when there is a page.
 * @returns localStorage, or undefined outside a browser and in privacy modes that throw on access.
 */
export function pageStorage(): StorageLike | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

/**
 * Read the remembered choice, falling back field by field.
 *
 * Storage is user-editable and survives upgrades, so each field is validated on
 * its own: an unknown sort keeps the last good group rather than resetting both.
 * @param storage - the page's storage, when it has one.
 * @returns the preferences to draw with.
 */
export function readPrefs(storage: StorageLike | undefined): BacklogViewPrefs {
  if (storage === undefined) return DEFAULT_PREFS
  let raw: string | null
  try {
    raw = storage.getItem(PREFS_STORAGE_KEY)
  } catch {
    return DEFAULT_PREFS
  }
  if (raw === null) return DEFAULT_PREFS
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    return DEFAULT_PREFS
  }
  const record = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as {
    readonly sort?: unknown
    readonly group?: unknown
  }
  return {
    sort: isSort(record.sort) ? record.sort : DEFAULT_PREFS.sort,
    group: isGroupBy(record.group) ? record.group : DEFAULT_PREFS.group,
  }
}

/**
 * Remember the choice. A page that cannot store it still draws with it.
 * @param storage - the page's storage, when it has one.
 * @param prefs - what the reader chose.
 */
export function writePrefs(storage: StorageLike | undefined, prefs: BacklogViewPrefs): void {
  if (storage === undefined) return
  try {
    storage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ sort: prefs.sort, group: prefs.group }))
  } catch {
    // Private mode or a full quota: not remembering the choice does not break the panel.
  }
}

/**
 * Order rows the way the chosen sort says.
 *
 * Open rows stay ahead of finished ones under every sort: the `all` filter is
 * for checking on the ledger, and interleaving done rows into what is left would
 * hide exactly the thing this panel exists to show. The two halves are ordered
 * independently.
 * @param items - the rows to order.
 * @param sort - which order to use.
 * @returns a new array; the input is left alone.
 */
export function orderItems(items: readonly BacklogItem[], sort: BacklogSort): BacklogItem[] {
  const open = items.filter((item) => item.status === 'open')
  const closed = items.filter((item) => item.status !== 'open')
  if (sort === 'oldest') {
    open.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    // 与 Host 的读顺序同一条规则：完成项里最近结束的在前。
    closed.sort((a, b) => (b.closedAt ?? b.updatedAt).localeCompare(a.closedAt ?? a.updatedAt))
  } else if (sort === 'newest') {
    open.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    closed.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  } else {
    open.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    closed.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }
  return [...open, ...closed]
}

/**
 * Group rows, each group holding its rows in the chosen order.
 *
 * Groups are ordered by the oldest row they hold, so the group that has been
 * waiting longest comes first — the same question the default sort answers for
 * rows, asked one level up.
 * @param items - the rows to group.
 * @param prefs - the sort and the group to apply.
 * @param sessions - what the Host said about the source sessions, for workspace and session grouping.
 * @returns one group per bucket, in drawing order.
 */
export function buildGroups(
  items: readonly BacklogItem[],
  prefs: BacklogViewPrefs,
  sessions: ReadonlyMap<string, BacklogSessionInfo>,
): readonly BacklogGroupView[] {
  const ordered = orderItems(items, prefs.sort)
  if (prefs.group === 'none') return [{ key: 'all', by: 'none', items: ordered }]
  const by = prefs.group
  const buckets = new Map<string, { identity: GroupIdentity; items: BacklogItem[] }>()
  for (const item of ordered) {
    const identity = groupOf(item, by, sessions)
    const bucket = buckets.get(identity.key)
    if (bucket === undefined) buckets.set(identity.key, { identity, items: [item] })
    else bucket.items.push(item)
  }
  return [...buckets.values()]
    .map((bucket) => ({ ...bucket.identity, items: bucket.items }))
    .sort((a, b) => oldestCreatedAt(a.items).localeCompare(oldestCreatedAt(b.items)))
}

/**
 * Which group one row belongs to.
 * @param item - the row.
 * @param by - the grouping in effect, never `none`.
 * @param sessions - the source sessions, for the workspace a session sits in.
 * @returns the group's identity, without rows.
 */
function groupOf(
  item: BacklogItem,
  by: Exclude<BacklogGroupBy, 'none'>,
  sessions: ReadonlyMap<string, BacklogSessionInfo>,
): GroupIdentity {
  if (by === 'kind') return { key: `kind:${item.kind}`, by, kind: item.kind }
  const sessionId = item.origin?.sessionId
  if (by === 'session') {
    return sessionId === undefined
      ? { key: 'session:none', by }
      : { key: `session:${sessionId}`, by, sessionId }
  }
  const workspace = sessionId === undefined ? undefined : sessions.get(sessionId)?.workspace
  return workspace === undefined
    ? { key: 'workspace:none', by }
    : { key: `workspace:${workspace.id}`, by, workspace }
}

/**
 * The earliest `createdAt` in a group.
 * @param items - rows of one group, never empty.
 * @returns the oldest ISO timestamp.
 */
function oldestCreatedAt(items: readonly BacklogItem[]): string {
  let oldest = items[0]?.createdAt ?? ''
  for (const item of items) if (item.createdAt.localeCompare(oldest) < 0) oldest = item.createdAt
  return oldest
}

/** Whether a stored value is a sort this build knows. */
function isSort(value: unknown): value is BacklogSort {
  return typeof value === 'string' && (BACKLOG_SORTS as readonly string[]).includes(value)
}

/** Whether a stored value is a grouping this build knows. */
function isGroupBy(value: unknown): value is BacklogGroupBy {
  return typeof value === 'string' && (BACKLOG_GROUPS as readonly string[]).includes(value)
}
