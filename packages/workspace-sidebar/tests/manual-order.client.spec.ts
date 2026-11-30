/**
 * 手动排序必须压过「工作树跟着仓库走」的自动排布。
 *
 * 这里钉三件事，都是遗留缺陷「工作区手动排序无效」的直接成因：
 *
 * 1. 手动排序展示的就是宿主那串 `workspaceIds` —— 拖拽写进去的顺序下次渲染要原样出现，
 *    不能被 followParents 拽回仓库上方（否则拖了等于没拖）。
 * 2. 「最近更新」是派生顺序，没有用户放置可丢，此时仍可把工作树排在仓库旁边。
 * 3. 平铺列表里每个子工作区只能出现一次：`groups` 已经含子组，再嵌套渲染就是两遍。
 * 4. 工作区树里落点必须同级：树把工作树嵌在仓库里面，跨父的 drop 只能冒泡；
 *    跨过「文件夹 / 普通工作区」分界时吸附到分界，否则下次渲染就被重排回去。
 *
 * @module @free-dsh-plugins/workspace-sidebar/tests/manual-order.client
 */

import { describe, expect, it } from 'vitest'
import { arrangeGroups, groupTree, nestedChildren, reorderBlocked, workspaceDrop } from '../src/client/browser.tsx'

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
    expect(reorderBlocked({ groupBy: 'workspace-tree', orderBy: 'updated' })).toBe('orderNeedsManual')
    expect(reorderBlocked({ groupBy: 'flat', orderBy: 'manual' })).toBe('orderFixedFlat')
    expect(reorderBlocked({ groupBy: 'flat', orderBy: 'updated' })).toBe('orderFixedFlat')
  })

  it('工作区树在手动排序下可以拖', () => {
    expect(reorderBlocked({ groupBy: 'workspace-tree', orderBy: 'manual' })).toBeUndefined()
  })
})

describe('工作区树里的落点', () => {
  /** 两个仓库各带一个工作树，另有两个独立工作区：树里是「文件夹段 + 普通段」两部分。 */
  const foldedParents = new Map<string, string | undefined>([
    ['wt-a', 'repo-a'],
    ['wt-b', 'repo-b'],
    ['repo-a', undefined],
    ['repo-b', undefined],
    ['solo', undefined],
    ['solo2', undefined],
  ])
  const folded = groupTree(
    [
      groupOf('repo-a', 'D:/a'),
      groupOf('wt-a', 'D:/a/.agents/worktrees/EXEPD-1'),
      groupOf('repo-b', 'D:/b'),
      groupOf('wt-b', 'D:/b/.agents/worktrees/EXEPD-2'),
      groupOf('solo', 'D:/solo'),
      groupOf('solo2', 'D:/solo2'),
    ],
    foldedParents,
  )
  // 根层是 [repo-a, repo-b, solo, solo2]：两个仓库各有子工作区，算文件夹。

  it('同级按上下半区落点，末尾追加带 undefined 锚点', () => {
    expect(workspaceDrop(folded, foldedParents, 'solo2', 'solo', 'before')).toEqual({
      slot: { key: 'solo', half: 'before' },
      anchor: 'solo',
    })
    // solo 拖到末项 solo2 下方：没有更后一项，交给宿主追加。
    expect(workspaceDrop(folded, foldedParents, 'solo', 'solo2', 'after')).toEqual({
      slot: { key: 'solo2', half: 'after' },
      anchor: undefined,
    })
  })

  it('跨父的工作区拒收，让事件冒泡到真正持有拖动项的祖先', () => {
    expect(workspaceDrop(folded, foldedParents, 'solo', 'wt-a', 'before')).toBeUndefined()
    expect(workspaceDrop(folded, foldedParents, 'wt-a', 'wt-b', 'after')).toBeUndefined()
  })

  it('普通工作区拖到文件夹行上，吸附到普通段首位', () => {
    // solo2 落到文件夹段之后：接缝是普通段首个工作区 solo。
    expect(workspaceDrop(folded, foldedParents, 'solo2', 'repo-a', 'before')).toEqual({
      slot: { key: 'solo', half: 'before' },
      anchor: 'solo',
    })
  })

  it('文件夹拖到普通行上，吸附到文件夹段末尾', () => {
    // repo-a 落到普通段之前：文件夹段最后一位是 repo-b。
    expect(workspaceDrop(folded, foldedParents, 'repo-a', 'solo2', 'before')).toEqual({
      slot: { key: 'solo', half: 'before' },
      anchor: 'solo',
    })
  })

  it('已经在分界上的拖动不再写宿主顺序', () => {
    // repo-b 紧贴普通段首位 solo；solo 已经是普通段首位。
    expect(workspaceDrop(folded, foldedParents, 'repo-b', 'solo2', 'before')).toBeUndefined()
    expect(workspaceDrop(folded, foldedParents, 'solo', 'repo-a', 'before')).toBeUndefined()
  })
})
