import { describe, expect, it } from 'vitest'
import { planWorkspaceDrop } from '../src/client/workspace/tree.ts'

/**
 * Every Workspace level renders in Host order, so a drag resolves to a plain
 * before/after insertion: before the target row, after it (before the next
 * sibling), or after the whole level. Folder rows are ordinary rows here — a
 * directory that owns nested Workspaces can be dragged past its plain
 * neighbours instead of being pinned to a leading segment.
 */
type Id = Parameters<typeof planWorkspaceDrop>[0][number]
const ids = (...names: string[]): Id[] => names as unknown as Id[]
const id = (name: string): Id => name as unknown as Id

describe('工作区层里的落点（planWorkspaceDrop）', () => {
  it('落到目标行上半区：插到它前面', () => {
    const plan = planWorkspaceDrop(ids('repo', 'wt', 'solo', 'other'), id('solo'), id('repo'), 'before')
    expect(plan).toEqual({ markerId: 'repo', markerHalf: 'before', anchor: 'repo' })
  })

  it('落到目标行下半区：插到它的下一项之前', () => {
    const plan = planWorkspaceDrop(ids('repo', 'wt', 'solo', 'other'), id('repo'), id('solo'), 'after')
    expect(plan).toEqual({ markerId: 'other', markerHalf: 'before', anchor: 'other' })
  })

  it('落到末行下半区：追加到整层末尾', () => {
    const plan = planWorkspaceDrop(ids('repo', 'wt', 'solo', 'other'), id('repo'), id('other'), 'after')
    expect(plan).toEqual({ markerId: 'other', markerHalf: 'after', anchor: undefined })
  })

  it('落到紧邻下一行的上半区：原地不动', () => {
    expect(planWorkspaceDrop(ids('a', 'b', 'c'), id('a'), id('b'), 'before')).toBeUndefined()
  })

  it('落到紧邻上一行的下半区：原地不动', () => {
    expect(planWorkspaceDrop(ids('a', 'b', 'c'), id('b'), id('a'), 'after')).toBeUndefined()
  })

  it('拖到自己身上或目标不在本层时不动', () => {
    expect(planWorkspaceDrop(ids('a', 'b'), id('a'), id('a'), 'before')).toBeUndefined()
    expect(planWorkspaceDrop(ids('a', 'b'), id('a'), id('ghost'), 'before')).toBeUndefined()
    expect(planWorkspaceDrop(ids('a', 'b'), id('ghost'), id('a'), 'before')).toBeUndefined()
  })

  it('文件夹行与普通行可以自由换位，不再吸附回文件夹段', () => {
    // repo-a owns a nested Workspace (wt) but still lands after the plain row.
    const plan = planWorkspaceDrop(ids('repo-a', 'repo-b', 'solo'), id('repo-a'), id('solo'), 'after')
    expect(plan).toEqual({ markerId: 'solo', markerHalf: 'after', anchor: undefined })
  })

  it('普通行可以落到文件夹行前面', () => {
    const plan = planWorkspaceDrop(ids('repo', 'wt', 'solo'), id('solo'), id('repo'), 'before')
    expect(plan).toEqual({ markerId: 'repo', markerHalf: 'before', anchor: 'repo' })
  })
})
