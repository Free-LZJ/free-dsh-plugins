/**
 * 侧边栏的可见性：工作台说要藏起来的，一行都不许剩。
 *
 * 这里钉的是「藏」的三条边界：
 *
 * 1. 藏一个会话 —— 它不出现在任何组里，包括「未分组」。
 * 2. 藏一个工作区 —— 整组消失，**并且它的会话不会被挤进未分组**（曾经会）。
 * 3. 宿主自己判掉的行（subagent、已归档）不受这套逻辑影响，仍然不显示。
 *
 * @module @free-dsh-plugins/workspace-sidebar/tests/browser
 */

import { describe, expect, it } from 'vitest'
import { buildFlat, buildGroups, followParents, groupTree, owningParentFolder, viewMenu, watermarkRows } from '../src/client/browser.tsx'
import type { HiddenSnapshot } from '../src/client/visibility.ts'

/** 两个快照的形参类型，直接从被测函数取，免得依赖某一份契约副本。 */
type Sessions = Parameters<typeof buildGroups>[0]
type Workspaces = Parameters<typeof buildGroups>[1]

/** 一份只填了被读字段的会话行。 */
interface RowSpec {
  readonly id: string
  readonly title?: string
  readonly cwd?: string
  readonly updatedAt?: number
  readonly origin?: 'subagent'
  readonly archived?: boolean
  readonly blank?: boolean
}

/**
 * 造会话快照。
 * @param rows - 行的规格。
 * @returns 一个可直接喂给 buildGroups 的快照。
 */
function sessionsOf(rows: readonly RowSpec[]): Sessions {
  const byId: Record<string, unknown> = {}
  for (const row of rows) {
    byId[row.id] = {
      id: row.id,
      displayTitle: row.title ?? row.id,
      title: row.title,
      cwd: row.cwd,
      origin: row.origin,
      running: false,
      blank: row.blank ?? false,
      retainedBy: { kind: 'manual' },
      updatedAt: row.updatedAt ?? 0,
    }
  }
  return {
    ids: rows.map((row) => row.id),
    byId,
    phase: 'ready',
    projectionsBySession: {},
  } as unknown as Sessions
}

/**
 * 造工作区快照。
 * @param groups - 每组「工作区 id + 成员 id」。
 * @param archived - 已归档的会话 id。
 * @returns 一个可直接喂给 buildGroups 的快照。
 */
function workspacesOf(groups: readonly { readonly id: string; readonly members: readonly string[] }[], archived: readonly string[] = [], pinned: readonly string[] = []): Workspaces {
  return {
    items: groups.map((group) => ({
      workspaceId: group.id,
      path: `C:\\work\\${group.id}`,
      title: group.id,
      sessionIds: group.members,
      createdAt: 0,
      updatedAt: 0,
    })),
    archivedSessionIds: archived,
    pinnedSessionIds: pinned,
    state: 'idle',
    phase: 'ready',
    error: null,
  } as unknown as Workspaces
}

/**
 * 取下标的元素，缺了就当成测试自己写错。
 * @param value - 取到的值。
 * @returns 同一个值，非空。
 */
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('this group should exist')
  return value
}

/**
 * 一份什么都不藏的隐藏集合。
 * @param sessions - 要藏的会话 id。
 * @param workspaces - 要藏的工作区 id。
 * @returns 快照。
 */
function hiding(sessions: readonly string[] = [], workspaces: readonly string[] = []): HiddenSnapshot {
  return { sessions: new Set(sessions), workspaces: new Set(workspaces) }
}

describe('侧边栏分组', () => {
  const sessions = sessionsOf([
    { id: 's-mine', title: '我的会话', updatedAt: 30 },
    { id: 's-work', title: '派单会话', updatedAt: 20 },
    { id: 's-other', title: '另一个派单', updatedAt: 10 },
    { id: 's-loose', title: '散会话', updatedAt: 5 },
  ])
  const workspaces = workspacesOf([
    { id: 'w-mine', members: ['s-mine'] },
    { id: 'w-work', members: ['s-work', 's-other'] },
  ])

  it('没被藏的行按工作区归组，剩下的进未分组', () => {
    const groups = buildGroups(sessions, workspaces, hiding(), '', 'default')
    expect(groups.map((group) => group.key)).toEqual(['w-mine', 'w-work', ''])
    expect(must(groups[2]).rows.map((row) => String(row.session.id))).toEqual(['s-loose'])
  })

  it('藏一个会话：任何组里都不剩它', () => {
    const groups = buildGroups(sessions, workspaces, hiding(['s-work']), '', 'default')
    const shown = groups.flatMap((group) => group.rows.map((row) => String(row.session.id)))
    expect(shown).not.toContain('s-work')
    expect(shown).toContain('s-other')
  })

  it('藏一个工作区：整组消失，成员不会被挤进未分组', () => {
    const groups = buildGroups(sessions, workspaces, hiding([], ['w-work']), '', 'default')
    expect(groups.map((group) => group.key)).toEqual(['w-mine', ''])
    const loose = must(groups[groups.length - 1]).rows.map((row) => String(row.session.id))
    expect(loose).toEqual(['s-loose'])
  })

  it('藏掉最后一个工作区时，未分组里也不会冒出它的会话', () => {
    const groups = buildGroups(sessions, workspaces, hiding([], ['w-mine', 'w-work']), '', 'default')
    expect(groups.map((group) => group.key)).toEqual([''])
    expect(must(groups[0]).rows.map((row) => String(row.session.id))).toEqual(['s-loose'])
  })

  it('宿主判掉的行照旧不显示：subagent、已归档', () => {
    const withHost = sessionsOf([
      { id: 's-sub', title: '子代理', origin: 'subagent', updatedAt: 3 },
      { id: 's-arch', title: '归档了', updatedAt: 2 },
      { id: 's-live', title: '在的', updatedAt: 1 },
    ])
    const host = workspacesOf([{ id: 'w-1', members: ['s-sub', 's-arch', 's-live'] }], ['s-arch'])
    const groups = buildGroups(withHost, host, hiding(), '', 'default')
    expect(groups.flatMap((group) => group.rows.map((row) => String(row.session.id)))).toEqual(['s-live'])
  })

  it('组内按最近更新排序', () => {
    const groups = buildGroups(sessions, workspaces, hiding(), '', 'default')
    expect(must(groups[1]).rows.map((row) => String(row.session.id))).toEqual(['s-work', 's-other'])
  })

  it('搜索只留下命中的行', () => {
    const groups = buildGroups(sessions, workspaces, hiding(), '派单', 'default')
    const shown = groups.flatMap((group) => group.rows.map((row) => String(row.session.id)))
    expect(shown.sort()).toEqual(['s-other', 's-work'])
  })
})

describe('展示形式', () => {
  const sessions = sessionsOf([
    { id: 's-a', title: 'A', updatedAt: 30 },
    { id: 's-b', title: 'B', updatedAt: 20 },
    { id: 's-c', title: 'C', updatedAt: 10 },
  ])
  const workspaces = workspacesOf([
    { id: 'w-1', members: ['s-a'] },
    { id: 'w-2', members: ['s-b'] },
  ])

  it('单列模式把所有可见行合成一组，按最近更新排序', () => {
    const groups = buildFlat(sessions, workspaces, hiding(), '', 'default')
    expect(groups.map((group) => group.key)).toEqual(['flat'])
    expect(must(groups[0]).rows.map((row) => String(row.session.id))).toEqual(['s-a', 's-b', 's-c'])
  })

  it('单列模式下搜索不到就一组也不给', () => {
    expect(buildFlat(sessions, workspaces, hiding(), '不存在', 'default')).toEqual([])
  })

  it('工作区树取最长前缀的祖先目录，父目录本身不算自己的祖先', () => {
    const parents = ['D:/work', 'D:/work/sub', 'D:/other']
    expect(owningParentFolder('D:\\work\\sub\\repo', parents)).toBe('D:/work/sub')
    expect(owningParentFolder('D:/work/another', parents)).toBe('D:/work')
    expect(owningParentFolder('D:/work', parents)).toBeUndefined()
    expect(owningParentFolder('D:/unrelated', parents)).toBeUndefined()
  })

  it('归档过滤：显示归档时带上归档行，只看归档时只剩它', () => {
    const archived = workspacesOf([{ id: 'w-1', members: ['s-a', 's-b', 's-c'] }], ['s-b'])
    const shown = buildGroups(sessions, archived, hiding(), '', 'show')
    expect(shown.flatMap((group) => group.rows.map((row) => String(row.session.id))).sort()).toEqual([
      's-a',
      's-b',
      's-c',
    ])
    const only = buildGroups(sessions, archived, hiding(), '', 'only')
    expect(only.flatMap((group) => group.rows.map((row) => String(row.session.id)))).toEqual(['s-b'])
  })
})

describe('工作区树', () => {
  /** 建树只读 key/path/children，其余字段给最小合法值。 */
  type TreeGroup = Parameters<typeof groupTree>[0][number]

  /** 造一层的组。 */
  function groupOf(key: string, path?: string): TreeGroup {
    return {
      key,
      workspaceId: key,
      title: key,
      createdAt: '0',
      rows: [],
      ...(path === undefined ? {} : { path }),
    }
  }

  it('文件夹排在叶子前面，且各自保持原有顺序', () => {
    // 平铺顺序：叶子、文件夹、叶子、文件夹。
    const groups = [
      groupOf('leaf-a'),
      groupOf('folder-a', 'D:/work/folder-a'),
      groupOf('leaf-b'),
      groupOf('folder-b', 'D:/work/folder-b'),
      groupOf('leaf-c'),
    ]
    const parents = new Map<string, string | undefined>([
      ['leaf-a', undefined],
      ['folder-a', undefined],
      ['leaf-b', undefined],
      ['folder-b', undefined],
      ['leaf-c', undefined],
      ['folder-a/child', 'folder-a'],
      ['folder-b/child', 'folder-b'],
    ])
    const tree = groupTree([...groups, groupOf('folder-a/child', 'D:/work/folder-a/child'), groupOf('folder-b/child', 'D:/work/folder-b/child')], parents)
    expect(tree.roots.map((group) => group.key)).toEqual(['folder-a', 'folder-b', 'leaf-a', 'leaf-b', 'leaf-c'])
    expect(tree.children.get('folder-a')?.map((group) => group.key)).toEqual(['folder-a/child'])
  })

  it('子层同样文件夹在前，嵌套的孙子也排在其余叶子前', () => {
    const groups = [
      groupOf('root', 'D:/root'),
      groupOf('root/leaf', 'D:/root/leaf'),
      groupOf('root/mid', 'D:/root/mid'),
      groupOf('root/mid/deep', 'D:/root/mid/deep'),
    ]
    const parents = new Map<string, string | undefined>([
      ['root', undefined],
      ['root/leaf', 'root'],
      ['root/mid', 'root'],
      ['root/mid/deep', 'root/mid'],
    ])
    const tree = groupTree(groups, parents)
    expect(tree.roots.map((group) => group.key)).toEqual(['root'])
    expect(tree.children.get('root')?.map((group) => group.key)).toEqual(['root/mid', 'root/leaf'])
    expect(tree.children.get('root/mid')?.map((group) => group.key)).toEqual(['root/mid/deep'])
  })

  it('未分组永远没有子节点，因此留在叶子那一半', () => {
    const groups = [groupOf('', undefined), groupOf('folder', 'D:/w/folder')]
    const parents = new Map<string, string | undefined>([
      ['', undefined],
      ['folder', undefined],
      ['folder/child', 'folder'],
    ])
    const tree = groupTree([...groups, groupOf('folder/child', 'D:/w/folder/child')], parents)
    expect(tree.roots.map((group) => group.key)).toEqual(['folder', ''])
  })

  it('按工作区平铺时，工作树排在它的仓库上面，而不是掉到最末', () => {
    // 活动顺序：工作树最新，仓库在中间，另一个无关工作区夹在两者之间。
    const groups = [
      groupOf('worktree', 'D:/repo/.agents/worktrees/EXEPD-1'),
      groupOf('other', 'D:/other'),
      groupOf('repo', 'D:/repo'),
    ]
    const parents = new Map<string, string | undefined>([
      ['worktree', 'repo'],
      ['other', undefined],
      ['repo', undefined],
    ])
    expect(followParents(groups, parents).map((group) => group.key)).toEqual(['other', 'worktree', 'repo'])
  })

  it('没有父的行保持原有顺序，一棵子树整体跟着父走', () => {
    const groups = [
      groupOf('repo', 'D:/repo'),
      groupOf('deep', 'D:/repo/.agents/worktrees/a/b'),
      groupOf('mid', 'D:/repo/.agents/worktrees/a'),
      groupOf('solo', 'D:/solo'),
    ]
    const parents = new Map<string, string | undefined>([
      ['repo', undefined],
      ['mid', 'repo'],
      ['deep', 'mid'],
      ['solo', undefined],
    ])
    expect(followParents(groups, parents).map((group) => group.key)).toEqual(['deep', 'mid', 'repo', 'solo'])
  })

  it('父不在列表里时子行仍会出现，且只出现一次', () => {
    const groups = [groupOf('orphan', 'D:/gone/child'), groupOf('solo', 'D:/solo')]
    const parents = new Map<string, string | undefined>([['orphan', 'gone'], ['solo', undefined]])
    expect(followParents(groups, parents).map((group) => group.key)).toEqual(['orphan', 'solo'])
  })
})

describe('水位线与置顶', () => {
  const sessions = sessionsOf([
    { id: 's-old', title: '旧会话', updatedAt: 10 },
    { id: 's-new', title: '新会话', updatedAt: 90 },
    { id: 's-mid', title: '中间会话', updatedAt: 50 },
    { id: 's-blank', title: '新会话占位', updatedAt: 1, blank: true },
  ])
  const workspaces = workspacesOf([{ id: 'w-1', members: ['s-old', 's-new', 's-mid', 's-blank'] }])

  it('水位线只截非空行，草稿行永远留着', () => {
    const rows = must(buildGroups(sessions, workspaces, hiding(), '', 'default', undefined, 'updated')[0]).rows
    const sliced = watermarkRows(rows, 2)
    expect(sliced.rows.map((row) => String(row.session.id))).toEqual(['s-new', 's-mid', 's-blank'])
    expect(sliced.hidden).toBe(1)
  })

  it('手动排序保持宿主顺序，拖拽才能落得住', () => {
    // 宿主 sessionIds 刻意不按更新时间：manual 必须原样保留，否则
    // insertSessionBefore 写下的顺序会被「最近更新」立刻抹掉。
    const unordered = workspacesOf([{ id: 'w-1', members: ['s-old', 's-mid', 's-new', 's-blank'] }])
    const rows = must(buildGroups(sessions, unordered, hiding(), '', 'default')[0]).rows
    expect(rows.map((row) => String(row.session.id))).toEqual(['s-old', 's-mid', 's-new', 's-blank'])
  })

  it('手动排序里置顶仍然浮到最前', () => {
    const pinned = workspacesOf(
      [{ id: 'w-1', members: ['s-old', 's-mid', 's-new', 's-blank'] }],
      [],
      ['s-mid'],
    )
    const rows = must(buildGroups(sessions, pinned, hiding(), '', 'default')[0]).rows
    expect(rows.map((row) => String(row.session.id))).toEqual(['s-mid', 's-old', 's-new', 's-blank'])
  })

  it('置顶的行排在同组最前面，即使更新更早', () => {
    const pinned = workspacesOf(
      [{ id: 'w-1', members: ['s-old', 's-new', 's-mid', 's-blank'] }],
      [],
      ['s-old'],
    )
    const rows = must(buildGroups(sessions, pinned, hiding(), '', 'default')[0]).rows
    expect(rows.map((row) => String(row.session.id))[0]).toBe('s-old')
    expect(rows.map((row) => String(row.session.id)).slice(1)).toEqual(['s-new', 's-mid', 's-blank'])
  })

  it('单列模式同样把置顶行放前面', () => {
    const pinned = workspacesOf(
      [{ id: 'w-1', members: ['s-old', 's-new', 's-mid', 's-blank'] }],
      [],
      ['s-mid'],
    )
    const rows = must(buildFlat(sessions, pinned, hiding(), '', 'default')[0]).rows
    expect(rows.map((row) => String(row.session.id)).slice(0, 2)).toEqual(['s-mid', 's-new'])
  })

  it('每个工作区只留最新一条草稿行，废弃的不堆积', () => {
    const withBlanks = sessionsOf([
      { id: 's-live', title: '在用', updatedAt: 50 },
      { id: 's-blank-1', title: '旧空会话', updatedAt: 10, blank: true },
      { id: 's-blank-2', title: '新空会话', updatedAt: 40, blank: true },
      { id: 's-blank-3', title: '更旧空会话', updatedAt: 5, blank: true },
    ])
    const groups = buildGroups(withBlanks, workspacesOf([]), hiding(), '', 'default')
    const shown = groups.flatMap((group) => group.rows.map((row) => String(row.session.id)))
    expect(shown).toEqual(['s-live', 's-blank-2'])
  })

  it('同一工作区里草稿只留最新一条，与 cwd 无关', () => {
    const drafts = sessionsOf([
      { id: 's-a', title: '甲', cwd: 'C:\\work\\one', updatedAt: 10, blank: true },
      { id: 's-b', title: '乙', cwd: 'C:\\work\\one\\sub', updatedAt: 30, blank: true },
      { id: 's-c', title: '丙', cwd: '', updatedAt: 20, blank: true },
      { id: 's-live', title: '真会话', cwd: 'C:\\work\\one', updatedAt: 40 },
    ])
    const groups = buildGroups(
      drafts,
      workspacesOf([{ id: 'w-1', members: ['s-a', 's-b', 's-c', 's-live'] }]),
      hiding(),
      '',
      'default',
    )
    const shown = groups.flatMap((group) => group.rows.map((row) => String(row.session.id)))
    expect(shown).toEqual(['s-live', 's-b'])
  })

  it('每个工作区各留一条草稿，工作树也有自己的草稿位', () => {
    const drafts = sessionsOf([
      { id: 's-repo-1', cwd: 'C:\\repo', updatedAt: 10, blank: true },
      { id: 's-repo-2', cwd: 'C:\\repo', updatedAt: 20, blank: true },
      { id: 's-tree-1', cwd: 'C:\\repo\\wt', updatedAt: 5, blank: true },
    ])
    const groups = buildGroups(
      drafts,
      workspacesOf([
        { id: 'w-repo', members: ['s-repo-1', 's-repo-2'] },
        { id: 'w-tree', members: ['s-tree-1'] },
      ]),
      hiding(),
      '',
      'default',
    )
    const shown = groups.map((group) => group.rows.map((row) => String(row.session.id)))
    expect(shown).toEqual([['s-repo-2'], ['s-tree-1']])
  })
})

describe('侧边对话', () => {
  const sessions = sessionsOf([
    { id: 's-main', title: '主线', updatedAt: 90 },
    { id: 's-side', title: '侧边', updatedAt: 80 },
    { id: 's-promoted', title: '已转正式', updatedAt: 70 },
  ])
  const workspaces = workspacesOf([{ id: 'w-1', members: ['s-main', 's-side', 's-promoted'] }])

  it('默认藏侧边对话：登记过的 id 不出现在任何组里', () => {
    const groups = buildGroups(sessions, workspaces, hiding(), '', 'default', {
      mode: 'hide',
      ids: new Set(['s-side']),
    })
    const shown = groups.flatMap((group) => group.rows.map((row) => String(row.session.id)))
    expect(shown).toEqual(['s-main', 's-promoted'])
  })

  it('开关打开后侧边对话照常列出，单列模式同样', () => {
    // dsh-sidenote 的「保存为正式会话」另 fork 出新 id，那条从来不在集合里。
    const grouped = buildGroups(sessions, workspaces, hiding(), '', 'default', undefined)
    expect(grouped.flatMap((group) => group.rows.map((row) => String(row.session.id))).sort()).toEqual([
      's-main',
      's-promoted',
      's-side',
    ])
    const flat = must(buildFlat(sessions, workspaces, hiding(), '', 'default', undefined)[0]).rows
    expect(flat.map((row) => String(row.session.id))).toContain('s-side')
  })

  it('只看侧边对话：只留登记过的 id', () => {
    const groups = buildGroups(sessions, workspaces, hiding(), '', 'default', {
      mode: 'only',
      ids: new Set(['s-side']),
    })
    const shown = groups.flatMap((group) => group.rows.map((row) => String(row.session.id)))
    expect(shown).toEqual(['s-side'])
  })

  it('只看侧边对话但没有登记时一条都不显示', () => {
    const groups = buildGroups(sessions, workspaces, hiding(), '', 'default', {
      mode: 'only',
      ids: new Set<string>(),
    })
    expect(groups).toEqual([])
  })

  it('搜索也不会把藏起来的侧边对话翻出来', () => {
    const groups = buildGroups(sessions, workspaces, hiding(), '侧边', 'default', {
      mode: 'hide',
      ids: new Set(['s-side']),
    })
    expect(groups).toEqual([])
  })
})


describe('展示方式菜单', () => {
  const copy = ((key: string) => key) as Parameters<typeof viewMenu>[0]

  it('装了侧边对话插件才出现那一组', () => {
    const ids = viewMenu(copy, true).map(entry => entry.id)
    expect(ids).toEqual(expect.arrayContaining(['sep-side', 'side-by', 'hide-side', 'show-side', 'only-side']))
  })

  it('没装就整组不出现，其它选项照旧', () => {
    const ids = viewMenu(copy, false).map(entry => entry.id)
    expect(ids).not.toContain('hide-side')
    expect(ids).not.toContain('only-side')
    expect(ids).not.toContain('sep-side')
    expect(ids).toEqual(expect.arrayContaining(['workspace', 'order-manual', 'only-archived']))
  })
})
