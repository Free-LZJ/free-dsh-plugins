/**
 * 手动排序必须压过「工作树跟着仓库走」的自动排布。
 *
 * 这里钉三件事，都是遗留缺陷「工作区手动排序无效」的直接成因：
 *
 * 1. 手动排序展示的就是宿主那串 `workspaceIds` —— 拖拽写进去的顺序下次渲染要原样出现，
 *    不能被 followParents 拽回仓库上方（否则拖了等于没拖）。
 * 2. 「最近更新」是派生顺序，没有用户放置可丢，此时仍可把工作树排在仓库旁边。
 * 3. 平铺列表里每个子工作区只能出现一次：`groups` 已经含子组，再嵌套渲染就是两遍。
 *
 * @module @free-dsh-plugins/workspace-sidebar/tests/manual-order.client
 */

import { describe, expect, it } from 'vitest'
import { arrangeGroups, nestedChildren, reorderBlocked } from '../src/client/browser.tsx'

/** 被测函数的组形态，直接从 arrangeGroups 取，免得依赖未导出的内部类型。 */
type Group = Parameters<typeof arrangeGroups>[0][number]

/** 造一个最小的工作区组。 */
function groupOf(key: string, path?: string): Group {
  return {
    key,
    workspaceId: key,
    title: key,
    createdAt: '0',
    rows: [],
    ...(path === undefined ? {} : { path }),
  }
}

/** 工作树在仓库里面，因此是它的子组。 */
const WORKTREE = 'worktree'
const REPO = 'repo'
const OTHER = 'other'

/** 宿主顺序：工作树在最前、无关工作区夹在中间、仓库在最后。 */
const hostOrder = [
  groupOf(WORKTREE, 'D:/repo/.agents/worktrees/EXEPD-1'),
  groupOf(OTHER, 'D:/other'),
  groupOf(REPO, 'D:/repo'),
]

/** 子组 → 父组的索引。 */
const parents = new Map<string, string | undefined>([
  [WORKTREE, REPO],
  [OTHER, undefined],
  [REPO, undefined],
])

describe('按工作区平铺时的顺序', () => {
  it('手动排序原样展示宿主顺序，拖到仓库下面的工作树不会再被拽回上方', () => {
    // 用户把工作树拖到了仓库后面：宿主顺序就是 [其它, 仓库, 工作树]。
    const dropped = [groupOf(OTHER, 'D:/other'), groupOf(REPO, 'D:/repo'), groupOf(WORKTREE, 'D:/repo/.agents/worktrees/EXEPD-1')]
    const arranged = arrangeGroups(dropped, parents, { groupBy: 'workspace', orderBy: 'manual' })
    expect(arranged.map((group) => group.key)).toEqual([OTHER, REPO, WORKTREE])
  })

  it('最近更新时才把工作树排到所属仓库上面', () => {
    const arranged = arrangeGroups(hostOrder, parents, { groupBy: 'workspace', orderBy: 'updated' })
    expect(arranged.map((group) => group.key)).toEqual([OTHER, WORKTREE, REPO])
  })

  it('工作区树与单列不经过这一层重排', () => {
    for (const groupBy of ['workspace-tree', 'flat'] as const) {
      const arranged = arrangeGroups(hostOrder, parents, { groupBy, orderBy: 'manual' })
      expect(arranged.map((group) => group.key)).toEqual([WORKTREE, OTHER, REPO])
    }
  })
})

describe('子工作区只渲染一次', () => {
  /** 一棵两层树：仓库带一个工作树子组。 */
  const tree = {
    roots: [groupOf(OTHER, 'D:/other'), groupOf(REPO, 'D:/repo')],
    children: new Map<string, readonly Group[]>([[REPO, [groupOf(WORKTREE, 'D:/repo/.agents/worktrees/EXEPD-1')]]]),
  }

  it('平铺列表不给任何组挂子组，否则同一个工作区会出现两遍', () => {
    for (const groupBy of ['workspace', 'flat'] as const) {
      expect(nestedChildren(groupBy, REPO, tree.children)).toEqual([])
      expect(nestedChildren(groupBy, OTHER, tree.children)).toEqual([])
    }
  })

  it('树模式仍然把子组嵌在所属工作区里', () => {
    expect(nestedChildren('workspace-tree', REPO, tree.children).map((group) => group.key)).toEqual([WORKTREE])
    expect(nestedChildren('workspace-tree', OTHER, tree.children)).toEqual([])
  })
})

describe('拖拽前的拦截', () => {
  it('手动排序下可以拖', () => {
    expect(reorderBlocked({ groupBy: 'workspace', orderBy: 'manual' })).toBeUndefined()
  })

  it('会被重排盖回去的视图给出说明，而不是静默接受再弹回', () => {
    expect(reorderBlocked({ groupBy: 'workspace', orderBy: 'updated' })).toBe('orderNeedsManual')
    expect(reorderBlocked({ groupBy: 'workspace-tree', orderBy: 'manual' })).toBe('orderFixedTree')
    expect(reorderBlocked({ groupBy: 'workspace-tree', orderBy: 'updated' })).toBe('orderFixedTree')
    expect(reorderBlocked({ groupBy: 'flat', orderBy: 'manual' })).toBe('orderFixedFlat')
    expect(reorderBlocked({ groupBy: 'flat', orderBy: 'updated' })).toBe('orderFixedFlat')
  })
})
