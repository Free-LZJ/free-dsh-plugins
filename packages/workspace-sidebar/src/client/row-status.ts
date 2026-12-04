/**
 * Four-state Session row projection and flat-list status filtering.
 *
 * DSH reports running, pending, and completed states. Once the host clears
 * `completionUnread`, a completed row falls back to idle and the "finished but
 * unread" fact disappears. This module joins the local read watermark from
 * `read-state.ts` to add an unread state and the flat-list status tabs.
 *
 * Precedence:
 * running -> pending -> blank -> unread -> completed -> idle
 *
 * @module @free-lzj/dsh-workspace-sidebar/client/row-status
 */
import { isUnread, type ReadState } from './read-state.ts'

/** A Session row's visible state. */
export type RowState = 'running' | 'pending' | 'unread' | 'completed' | 'blank' | 'idle'

/** A status tab in flat-list mode. */
export type StatusTab = 'all' | 'running' | 'unread' | 'completed'

/** Tab order and render order. */
export const STATUS_TABS: readonly StatusTab[] = ['all', 'running', 'unread', 'completed']

/** Session facts needed to project one row. */
export interface RowStatusFacts {
  readonly id: string
  readonly blank: boolean
  readonly running: boolean
  /** A user-facing interaction is waiting: approval, plan review, or a question. */
  readonly pendingInteraction?: unknown
  /** The host marked the latest completion as unread. */
  readonly completed: boolean
  readonly updatedAt: number
}

/**
 * Project one Session row.
 *
 * The watermark records the latest `updatedAt` the operator has seen. A row
 * reported unread by the host starts at zero and stays unread until opened.
 * A Session with no watermark is idle.
 *
 * @param node - the row's Session facts.
 * @param read - local read watermarks.
 * @returns the projected row state.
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
 * Filter rows by status tab.
 *
 * Archived rows stay visible regardless of the tab: they are already muted and
 * cannot open, and hiding them makes the record appear lost.
 *
 * @param rows - derived rows.
 * @param read - local read watermarks.
 * @param tab - selected status tab.
 * @returns kept rows in their original order.
 */
export function filterByStatus<T extends RowStatusFacts & { readonly archived: boolean }>(
  rows: readonly T[],
  read: ReadState,
  tab: StatusTab,
): readonly T[] {
  if (tab === 'all') return rows
  return rows.filter(row => row.archived || rowStateOf(row, read) === tab)
}
