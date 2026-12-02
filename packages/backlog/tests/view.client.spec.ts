/**
 * The order and the grouping the page draws with, computed from one document.
 *
 * These are the two questions the panel answers on every render: which row comes
 * first, and which rows share a heading. They are pure functions of the document
 * the Host sent plus the reader's stored choice, so they are tested here without
 * a DOM: the page itself only wires them to buttons.
 *
 * @module @free-lzj/dsh-backlog/tests/view
 */

import { describe, expect, it } from 'vitest'
import type { BacklogItem, BacklogSessionInfo } from '../src/protocol.ts'
import {
  DEFAULT_PREFS,
  PREFS_STORAGE_KEY,
  buildGroups,
  orderItems,
  readPrefs,
  writePrefs,
  type BacklogViewPrefs,
  type StorageLike,
} from '../src/client/view.ts'

/** One item with the fields the view functions read. */
function item(overrides: Partial<BacklogItem> = {}): BacklogItem {
  return {
    id: 'item-1',
    title: '删除临时目录',
    kind: 'cleanup',
    status: 'open',
    createdAt: '2026-03-01T10:00:00.000Z',
    updatedAt: '2026-03-01T10:00:00.000Z',
    ...overrides,
  }
}

/** What the Host says about one source session, with a workspace when it has one. */
function session(sessionId: string, workspace?: { id: string; title: string; path: string }): [string, BacklogSessionInfo] {
  return [sessionId, {
    sessionId,
    title: `会话 ${sessionId}`,
    running: false,
    ...(workspace === undefined ? {} : { workspace }),
  }]
}

/** A storage that keeps what it is given, so a write can be read back. */
function storage(initial?: string): StorageLike & { readonly writes: string[] } {
  let value = initial ?? null
  const writes: string[] = []
  return {
    getItem: (key) => (key === PREFS_STORAGE_KEY ? value : null),
    setItem: (key, next) => {
      if (key !== PREFS_STORAGE_KEY) return
      value = next
      writes.push(next)
    },
    writes,
  }
}

/** The ids of a list, in order. */
function ids(items: readonly BacklogItem[]): string[] {
  return items.map((entry) => entry.id)
}

describe('orderItems', () => {
  const openEarly = item({ id: 'open-early', createdAt: '2026-03-01T00:00:00.000Z', updatedAt: '2026-03-05T00:00:00.000Z' })
  const openLate = item({ id: 'open-late', createdAt: '2026-03-02T00:00:00.000Z', updatedAt: '2026-03-03T00:00:00.000Z' })
  const doneNew = item({ id: 'done-new', status: 'done', createdAt: '2026-02-01T00:00:00.000Z', updatedAt: '2026-03-06T00:00:00.000Z', closedAt: '2026-03-06T00:00:00.000Z' })
  const doneOld = item({ id: 'done-old', status: 'done', createdAt: '2026-02-02T00:00:00.000Z', updatedAt: '2026-03-04T00:00:00.000Z', closedAt: '2026-03-04T00:00:00.000Z' })
  const all = [doneOld, openLate, doneNew, openEarly]

  it('keeps the Host order under the default sort', () => {
    // 未完成按等待时间升序、已完成按关闭时间降序，与 Host 的读顺序同一条规则。
    expect(ids(orderItems(all, 'oldest'))).toEqual(['open-early', 'open-late', 'done-new', 'done-old'])
  })

  it('puts the newest creation first under every half under the newest sort', () => {
    expect(ids(orderItems(all, 'newest'))).toEqual(['open-late', 'open-early', 'done-old', 'done-new'])
  })

  it('puts the most recently changed row first under the updated sort', () => {
    expect(ids(orderItems(all, 'updated'))).toEqual(['open-early', 'open-late', 'done-new', 'done-old'])
  })

  it('keeps open rows ahead of finished ones under every sort', () => {
    for (const sort of ['oldest', 'newest', 'updated'] as const) {
      const ordered = orderItems(all, sort)
      const firstDone = ordered.findIndex((entry) => entry.status !== 'open')
      const lastOpen = ordered.map((entry) => entry.status).lastIndexOf('open')
      expect(lastOpen).toBeLessThan(firstDone)
    }
  })

  it('leaves the list it was given alone', () => {
    const before = ids(all)
    orderItems(all, 'newest')
    expect(ids(all)).toEqual(before)
  })
})

describe('buildGroups', () => {
  const workspace = { id: 'ws-1', title: 'free-dsh-plugins', path: 'D:\\open\\free-dsh-plugins' }
  const sessions = new Map<string, BacklogSessionInfo>([
    session('sess-1', workspace),
    session('sess-2'),
  ])

  const inWorkspace = item({ id: 'in-workspace', origin: { sessionId: 'sess-1', source: 'tool' }, createdAt: '2026-03-01T00:00:00.000Z' })
  const noWorkspace = item({ id: 'no-workspace', origin: { sessionId: 'sess-2', source: 'tool' }, createdAt: '2026-03-02T00:00:00.000Z' })
  const noSource = item({ id: 'no-source', createdAt: '2026-03-03T00:00:00.000Z' })

  it('returns one ungrouped list when no grouping is chosen', () => {
    const groups = buildGroups([noSource, inWorkspace], DEFAULT_PREFS, sessions)
    expect(groups).toHaveLength(1)
    expect(groups[0]?.key).toBe('all')
    expect(groups[0]?.by).toBe('none')
    expect(ids(groups[0]?.items ?? [])).toEqual(['in-workspace', 'no-source'])
  })

  it('groups by the workspace its session sits in, with the unowned rows last', () => {
    const prefs: BacklogViewPrefs = { sort: 'oldest', group: 'workspace' }
    const groups = buildGroups([noSource, noWorkspace, inWorkspace], prefs, sessions)
    expect(groups.map((group) => group.key)).toEqual(['workspace:ws-1', 'workspace:none'])
    // 组序按组内最早一条的 createdAt：有工作区的那组先出现。
    expect(groups[0]?.workspace).toEqual(workspace)
    expect(groups[1]?.workspace).toBeUndefined()
    expect(ids(groups[1]?.items ?? [])).toEqual(['no-workspace', 'no-source'])
  })

  it('groups by source session and names the rows without one', () => {
    const prefs: BacklogViewPrefs = { sort: 'oldest', group: 'session' }
    const groups = buildGroups([noSource, inWorkspace], prefs, sessions)
    expect(groups.map((group) => group.key)).toEqual(['session:sess-1', 'session:none'])
    expect(groups[1]?.sessionId).toBeUndefined()
  })

  it('groups by kind, ordering the kinds by the oldest row they hold', () => {
    const prefs: BacklogViewPrefs = { sort: 'oldest', group: 'kind' }
    const groups = buildGroups([
      item({ id: 'fix-1', kind: 'fix', createdAt: '2026-03-04T00:00:00.000Z' }),
      item({ id: 'cleanup-1', kind: 'cleanup', createdAt: '2026-03-01T00:00:00.000Z' }),
    ], prefs, sessions)
    expect(groups.map((group) => group.key)).toEqual(['kind:cleanup', 'kind:fix'])
    expect(groups[0]?.kind).toBe('cleanup')
  })

  it('orders the rows inside a group with the chosen sort', () => {
    const oldest: BacklogViewPrefs = { sort: 'oldest', group: 'kind' }
    const newest: BacklogViewPrefs = { sort: 'newest', group: 'kind' }
    const rows = [
      item({ id: 'a', createdAt: '2026-03-01T00:00:00.000Z' }),
      item({ id: 'b', createdAt: '2026-03-02T00:00:00.000Z' }),
    ]
    expect(ids(buildGroups(rows, oldest, sessions)[0]?.items ?? [])).toEqual(['a', 'b'])
    expect(ids(buildGroups(rows, newest, sessions)[0]?.items ?? [])).toEqual(['b', 'a'])
  })
})

describe('preferences', () => {
  it('answers the defaults without a storage', () => {
    expect(readPrefs(undefined)).toEqual(DEFAULT_PREFS)
  })

  it('reads back what it wrote', () => {
    const store = storage()
    writePrefs(store, { sort: 'updated', group: 'workspace' })
    expect(JSON.parse(store.writes[0] ?? '{}')).toEqual({ sort: 'updated', group: 'workspace' })
    expect(readPrefs(store)).toEqual({ sort: 'updated', group: 'workspace' })
  })

  it('falls back to the defaults on unreadable storage', () => {
    expect(readPrefs(storage('{not json'))).toEqual(DEFAULT_PREFS)
  })

  it('falls back field by field on values this build does not know', () => {
    // 旧版本可能留下一个本版本没有的取值：只回落那一个字段，不重置另一个。
    expect(readPrefs(storage(JSON.stringify({ sort: 'sideways', group: 'kind' })))).toEqual({ sort: DEFAULT_PREFS.sort, group: 'kind' })
    expect(readPrefs(storage(JSON.stringify({ sort: 'newest', group: 'color' })))).toEqual({ sort: 'newest', group: DEFAULT_PREFS.group })
  })

  it('does not throw when the page refuses to store', () => {
    const store: StorageLike = {
      getItem: () => null,
      setItem: () => { throw new Error('quota') },
    }
    expect(() => { writePrefs(store, { sort: 'newest', group: 'none' }) }).not.toThrow()
  })
})
