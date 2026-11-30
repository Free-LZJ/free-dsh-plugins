/**
 * 会话行的四态投影与单列状态筛选。
 *
 * 官方 0.2.2 只区分「进行中 / 待确认 / 已完成」三态：宿主的
 * `completionUnread` 一旦被打开清除，行就回到 idle，历史里"跑完了但我还没看"
 * 的信息随 Host 重启一起丢失。本模块把 `read-state.ts` 的本地水位并入投影，
 * 得到第四态「未读」，并据此提供单列模式的四档筛选。
 *
 * 优先级与官方一致，只是把 completed 拆成 unread/completed：
 * running → pending → blank → unread（宿主 completionUnread 或本地水位落后）
 * → completed（有水位记录且已读）→ idle（从未见过）。
 *
 * @module @free-lzj/dsh-workspace-sidebar/client/row-status
 */
import { isUnread, type ReadState } from './read-state.ts'

/** 一行会话在界面上的状态。 */
export type RowState = 'running' | 'pending' | 'unread' | 'completed' | 'blank' | 'idle'

/** 单列模式顶部的状态标签。 */
export type StatusTab = 'all' | 'running' | 'unread' | 'completed'

/** 标签顺序（也是渲染顺序）。 */
export const STATUS_TABS: readonly StatusTab[] = ['all', 'running', 'unread', 'completed']

/** 投影一行状态所需的会话事实（`SessionNode` 的子集）。 */
export interface RowStatusFacts {
  readonly id: string
  readonly blank: boolean
  readonly running: boolean
  /** 有待用户处理的交互（审批 / 计划确认 / 提问）。 */
  readonly pendingInteraction?: unknown
  /** 宿主判定「跑完了但没人看」。 */
  readonly completed: boolean
  readonly updatedAt: number
}

/**
 * 投影一行的四态。
 *
 * 水的语义是「看到过的最新 updatedAt」：宿主已经报未读的行，水位记 0，
 * 所以打开前一直算未读；打开后写回真实时间，行转为已完成。没有任何水位
 * 记录的会话算 idle（新会话不算未读，也不显示已完成点）。
 *
 * @param node - 该行的会话事实。
 * @param read - 本地已读水位。
 * @returns 行状态。
 */
export function rowStateOf(node: RowStatusFacts, read: ReadState): RowState {
  if (node.running) return 'running'
  if (node.pendingInteraction !== undefined) return 'pending'
  if (node.blank) return 'blank'
  const key = node.id
  if (node.completed || isUnread(read, key, node.updatedAt)) return 'unread'
  return read.seenAt[key] === undefined ? 'idle' : 'completed'
}

/**
 * 按状态标签过滤行。
 *
 * 归档行不参与状态筛选：它们已经在原位灰显、不可打开，再被筛掉只会让人
 * 以为记录消失了。「全部」不过滤。
 *
 * @param rows - 已派生的行。
 * @param read - 本地已读水位。
 * @param tab - 选中的状态标签。
 * @returns 保留的行（保持原顺序）。
 */
export function filterByStatus<T extends RowStatusFacts & { readonly archived: boolean }>(
  rows: readonly T[],
  read: ReadState,
  tab: StatusTab,
): readonly T[] {
  if (tab === 'all') return rows
  return rows.filter(row => row.archived || rowStateOf(row, read) === tab)
}
