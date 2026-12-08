import { describe, expect, it } from 'vitest'
import { deriveGroups } from '../src/client/workspace/tree.ts'
import type { ReadState } from '../src/client/read-state.ts'

/**
 * The group header speaks for the whole group, folded or not: a running member
 * makes it breathe, an unread member lights a dot, and running wins. These
 * specs drive deriveGroups directly so the header facts stay pinned even
 * though a folded group renders no rows at all.
 */
const workspace = (id: string, sessionIds: string[]): never => ({
  workspaceId: id, title: id, path: 'D:/' + id, sessionIds, createdAt: '2026-01-01T00:00:00.000Z',
} as never)

function sessionList(id: string, updatedAt = 1000): never {
  return {
    ids: [id],
    byId: {
      [id]: { id, title: id, blank: false, running: false, updatedAt, retainedBy: {} },
    },
    phase: 'ready',
    projectionsBySession: {},
  } as never
}

function statuses(entries: Array<[string, unknown]>): never {
  return new Map(entries) as never
}

const rowState = { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' } as never
const showArchived = { pinnedSessionIds: [], archivedSessionIds: ['s1'], archivedFilter: 'show' } as never
/** Folded on purpose: the header must still report attention. */
const folded = { expandedGroups: [] as string[] }

function header(read?: ReadState, status?: unknown, state: never = rowState) {
  const groups = deriveGroups(
    sessionList('s1'),
    [workspace('ws', ['s1'])],
    state,
    statuses(status === undefined ? [] : [['s1', status]]),
    folded,
    read,
  )
  return groups[0]!
}

describe('组头状态点', () => {
  it('折叠组里有会话在跑时，组头呼吸', () => {
    const group = header(undefined, { running: true })
    expect(group.runningInside).toBe(true)
    expect(group.unreadInside).toBe(false)
    expect(group.sessions).toEqual([])
  })

  it('别的组在跑不影响本组', () => {
    const groups = deriveGroups(
      sessionList('s1'),
      [workspace('ws-a', []), workspace('ws-b', ['s1'])],
      rowState,
      statuses([['s1', { running: true }]]),
      folded,
    )
    expect(groups.map(group => [group.key, group.runningInside])).toEqual([['ws-a', false], ['ws-b', true]])
  })

  it('有成员在等你输入时，组头亮待确认点（不依赖已读水位）', () => {
    const group = header(undefined, { pendingInteraction: { kind: 'question' } })
    expect(group.pendingInside).toBe(true)
    expect(group.runningInside).toBe(false)
    expect(group.unreadInside).toBe(false)
  })

  it('等待输入优先于运行中与未读', () => {
    const group = header(
      { version: 1, seenAt: { s1: 0 } },
      { running: true, pendingInteraction: { kind: 'approval' } },
    )
    expect(group.pendingInside).toBe(true)
    expect(group.runningInside).toBe(false)
    expect(group.unreadInside).toBe(false)
  })

  it('归档成员的等待输入不点亮组头', () => {
    const group = header(
      { version: 1, seenAt: { s1: 0 } },
      { pendingInteraction: { kind: 'plan-review' } },
      showArchived,
    )
    expect(group.pendingInside).toBe(false)
  })

  it('有成员未读而无人运行时，组头亮未读点', () => {
    const group = header({ version: 1, seenAt: { s1: 0 } })
    expect(group.unreadInside).toBe(true)
    expect(group.runningInside).toBe(false)
  })

  it('没有任何已读水位时不猜未读（新会话不算未读）', () => {
    const group = header(undefined)
    expect(group.unreadInside).toBe(false)
  })

  it('运行中优先于未读', () => {
    const group = header({ version: 1, seenAt: { s1: 0 } }, { running: true })
    expect(group.runningInside).toBe(true)
    expect(group.unreadInside).toBe(false)
  })

  it('归档成员不点亮组头', () => {
    const group = header({ version: 1, seenAt: { s1: 0 } }, undefined, showArchived)
    expect(group.sessionCount).toBe(1)
    expect(group.runningInside).toBe(false)
    expect(group.unreadInside).toBe(false)
  })
})
