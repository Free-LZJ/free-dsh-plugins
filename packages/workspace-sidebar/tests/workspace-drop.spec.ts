import { describe, expect, it } from 'vitest'
import { planWorkspaceDrop } from '../src/client/official/tree.ts'

/**
 * The forked tree leads every Workspace level with its folder rows and keeps
 * Host order inside each segment. These specs pin the drag resolution that
 * keeps manual sorting usable across that segmentation: same-segment drags keep
 * the official before/after insertion, and a drag that crosses the boundary
 * snaps to the edge it entered instead of being undone by the segmentation on
 * the next render.
 */
type Id = Parameters<typeof planWorkspaceDrop>[0][number]
const ids = (...names: string[]): Id[] => names as unknown as Id[]
const id = (name: string): Id => name as unknown as Id
const folders = (...names: string[]): ((workspace: Id) => boolean) => {
  const set = new Set(names)
  return (workspace: Id) => set.has(String(workspace))
}

describe('工作区树里的落点（planWorkspaceDrop）', () => {
  it('同段叶子按半区插入', () => {
    const plan = planWorkspaceDrop(ids('f1', 'f2', 'a', 'b'), folders('f1', 'f2'), id('b'), id('a'), 'before')
    expect(plan).toEqual({ markerId: 'a', markerHalf: 'before', anchor: 'a' })
  })

  it('把行拖到紧邻下一行的上半区是原地不动', () => {
    const plan = planWorkspaceDrop(ids('f1', 'f2', 'a', 'b'), folders('f1', 'f2'), id('a'), id('b'), 'before')
    expect(plan).toBeUndefined()
  })

  it('同段 after 越过段末的普通行追加到末尾', () => {
    const plan = planWorkspaceDrop(ids('f1', 'f2', 'a', 'b'), folders('f1', 'f2'), id('b'), id('a'), 'after')
    expect(plan).toBeUndefined()
  })

  it('普通行拖到文件夹行：吸附到普通段首位', () => {
    const plan = planWorkspaceDrop(ids('f1', 'f2', 'a', 'b', 'c'), folders('f1', 'f2'), id('c'), id('f2'), 'after')
    expect(plan).toEqual({ markerId: 'a', markerHalf: 'before', anchor: 'a' })
  })

  it('已在普通段首位的行拖到文件夹行仍是不动', () => {
    const plan = planWorkspaceDrop(ids('f1', 'f2', 'a', 'b'), folders('f1', 'f2'), id('a'), id('f1'), 'before')
    expect(plan).toBeUndefined()
  })

  it('文件夹拖到普通行：吸附到文件夹段末尾', () => {
    const plan = planWorkspaceDrop(ids('f1', 'f2', 'a', 'b'), folders('f1', 'f2'), id('f1'), id('b'), 'after')
    expect(plan).toEqual({ markerId: 'a', markerHalf: 'before', anchor: 'a' })
  })

  it('已在文件夹段末尾的文件夹拖到普通行仍是不动', () => {
    const plan = planWorkspaceDrop(ids('f1', 'f2', 'a', 'b'), folders('f1', 'f2'), id('f2'), id('a'), 'before')
    expect(plan).toBeUndefined()
  })

  it('文件夹之间按 after 换位，越过段末吸附到普通段首', () => {
    const plan = planWorkspaceDrop(ids('f1', 'f2', 'a'), folders('f1', 'f2'), id('f1'), id('f2'), 'after')
    expect(plan).toEqual({ markerId: 'a', markerHalf: 'before', anchor: 'a' })
  })

  it('没有文件夹的层按普通顺序插入', () => {
    const plan = planWorkspaceDrop(ids('a', 'b', 'c'), folders(), id('c'), id('a'), 'before')
    expect(plan).toEqual({ markerId: 'a', markerHalf: 'before', anchor: 'a' })
  })

  it('拖到自己身上或不在本层时不动', () => {
    expect(planWorkspaceDrop(ids('a', 'b'), folders(), id('a'), id('a'), 'before')).toBeUndefined()
    expect(planWorkspaceDrop(ids('a', 'b'), folders(), id('x'), id('a'), 'before')).toBeUndefined()
  })
})
