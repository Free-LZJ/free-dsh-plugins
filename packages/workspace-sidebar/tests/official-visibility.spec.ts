import { describe, expect, it } from 'vitest'
import { visibleSessionList, visibleWorkspaces } from '../src/client/official/visibility.ts'
import type { HiddenSnapshot } from '../src/client/visibility.ts'

const nothingHidden: HiddenSnapshot = { sessions: new Set(), workspaces: new Set() }

function hide(sessions: string[], workspaces: string[]): HiddenSnapshot {
  return { sessions: new Set(sessions), workspaces: new Set(workspaces) }
}

function workspace(id: string, sessionIds: string[] = []): never {
  return { workspaceId: id, title: id, path: 'D:/' + id, sessionIds, missing: false } as never
}

function sessionList(ids: string[]): never {
  return {
    ids,
    byId: Object.fromEntries(ids.map(id => [id, { id, title: id, updatedAt: 0 }])),
  } as never
}

describe('visibleWorkspaces', () => {
  it('keeps the array identity when nothing is hidden', () => {
    const workspaces = [workspace('a'), workspace('b')]
    expect(visibleWorkspaces(workspaces, nothingHidden)).toBe(workspaces)
  })

  it('drops the hidden Workspaces and keeps the rest in order', () => {
    const workspaces = [workspace('a'), workspace('b'), workspace('c')]
    const kept = visibleWorkspaces(workspaces, hide([], ['b']))
    expect(kept.map(entry => entry.workspaceId)).toEqual(['a', 'c'])
  })

  it('keeps the array identity when the hidden set names nothing present', () => {
    const workspaces = [workspace('a')]
    expect(visibleWorkspaces(workspaces, hide([], ['zzz']))).toBe(workspaces)
  })
})

describe('visibleSessionList', () => {
  it('keeps the object identity when nothing is hidden', () => {
    const list = sessionList(['s1', 's2'])
    expect(visibleSessionList(list, [], nothingHidden)).toBe(list)
  })

  it('drops a hidden Session from ids and byId', () => {
    const filtered = visibleSessionList(sessionList(['s1', 's2', 's3']), [], hide(['s2'], []))
    expect(filtered.ids).toEqual(['s1', 's3'])
    expect(Object.keys(filtered.byId)).toEqual(['s1', 's3'])
  })

  it('takes the Sessions of a hidden Workspace with it, so they do not fall into Ungrouped', () => {
    const workspaces = [workspace('a', ['s1', 's2']), workspace('b', ['s3'])]
    const filtered = visibleSessionList(sessionList(['s1', 's2', 's3']), workspaces, hide([], ['a']))
    expect(filtered.ids).toEqual(['s3'])
  })

  it('keeps the object identity when the hidden sets name nothing present', () => {
    const list = sessionList(['s1'])
    const workspaces = [workspace('a', ['s1'])]
    expect(visibleSessionList(list, workspaces, hide(['zzz'], ['zzz']))).toBe(list)
  })
})
