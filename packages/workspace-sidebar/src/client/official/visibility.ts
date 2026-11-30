/**
 * Visibility filter: the slices of the sidebar the workbench and dsh-sidenote
 * asked this plugin to keep out of the list.
 *
 * The fork renders the list itself, so it also has to apply the two hidden
 * sets the shipped component was rewritten to hide: the workbench marks
 * dispatched sessions and their workspaces, and dsh-sidenote records its side
 * chats in localStorage. Both arrive as one {@link HiddenSnapshot}.
 *
 * @module @free-lzj/dsh-workspace-sidebar/client/official/visibility
 */

import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { HiddenSnapshot } from '../visibility.ts'

/**
 * Drop the Workspaces the hidden set names.
 * @param workspaces - the authoritative Workspace list, in display order.
 * @param hidden - the hidden sets.
 * @returns the same array when nothing is hidden, so callers keep identity.
 */
export function visibleWorkspaces(
  workspaces: readonly WorkspaceView[],
  hidden: HiddenSnapshot,
): readonly WorkspaceView[] {
  if (hidden.workspaces.size === 0) return workspaces
  const kept = workspaces.filter(workspace => !hidden.workspaces.has(workspace.workspaceId))
  return kept.length === workspaces.length ? workspaces : kept
}

/**
 * Drop hidden Sessions, and every Session of a hidden Workspace.
 *
 * A hidden Workspace must take its members with it: left in the list they
 * would fall through to Ungrouped, because the group that accounted for them
 * is gone.
 * @param list - the raw Session list from the controller hook.
 * @param workspaces - the authoritative Workspace list (before filtering).
 * @param hidden - the hidden sets.
 * @returns the same object when nothing is hidden, so callers keep identity.
 */
export function visibleSessionList(
  list: SessionListState,
  workspaces: readonly WorkspaceView[],
  hidden: HiddenSnapshot,
): SessionListState {
  if (hidden.sessions.size === 0 && hidden.workspaces.size === 0) return list
  const dropped = new Set<string>(hidden.sessions)
  for (const workspace of workspaces) {
    if (!hidden.workspaces.has(workspace.workspaceId)) continue
    for (const sessionId of workspace.sessionIds) dropped.add(sessionId)
  }
  if (dropped.size === 0) return list
  const ids = list.ids.filter(id => !dropped.has(id))
  if (ids.length === list.ids.length) return list
  const byId = {} as SessionListState["byId"]
  for (const [id, summary] of Object.entries(list.byId)) {
    if (!dropped.has(id)) (byId as Record<string, unknown>)[id] = summary
  }
  return { ...list, ids, byId }
}

/**
 * How the sidebar treats dsh-sidenote's side chats: hidden like the shipped
 * browser, shown like any other Session, or shown alone.
 */
export type SideChatFilter = 'hide' | 'show' | 'only'

/** The filter that is actually in force, or undefined when side chats are shown normally. */
export interface SideChatView {
  readonly mode: 'hide' | 'only'
  readonly ids: ReadonlySet<string>
}

/**
 * Resolve the presentation switch against what is installed.
 *
 * 'show' needs no filter, and a deployment without dsh-sidenote looks the same
 * as 'show': its record is empty and its switch has nothing to act on.
 * @param filter - the persisted presentation choice.
 * @param hasSideChats - whether dsh-sidenote's client half is loaded.
 * @param ids - the side-chat ids dsh-sidenote recorded.
 * @returns the filter in force, or undefined.
 */
export function sideChatView(
  filter: SideChatFilter,
  hasSideChats: boolean,
  ids: ReadonlySet<string>,
): SideChatView | undefined {
  if (filter === 'show' || !hasSideChats) return undefined
  return { mode: filter, ids }
}

/**
 * Apply the side-chat filter to the Session list.
 * @param list - the already-visible Session list.
 * @param view - the side-chat filter in force, or undefined.
 * @returns the same object when nothing is filtered, so callers keep identity.
 */
export function filterSideChatList(
  list: SessionListState,
  view: SideChatView | undefined,
): SessionListState {
  if (view === undefined) return list
  const keep = view.mode === 'only'
    ? (id: string): boolean => view.ids.has(id)
    : (id: string): boolean => !view.ids.has(id)
  const ids = list.ids.filter(keep)
  if (ids.length === list.ids.length) return list
  const byId = {} as SessionListState["byId"]
  for (const id of ids) {
    const summary = list.byId[id as keyof SessionListState["byId"]]
    if (summary !== undefined) (byId as Record<string, unknown>)[id] = summary
  }
  return { ...list, ids, byId }
}

/**
 * Apply the side-chat filter to the Workspace list.
 *
 * 'hide' keeps every Workspace: hiding a side chat must not hide the repository
 * it lives in. 'only' keeps just the Workspaces that still hold a side chat,
 * because the Session list has already been narrowed to those.
 * @param workspaces - the already-visible Workspace list, in display order.
 * @param view - the side-chat filter in force, or undefined.
 * @returns the same array when nothing is filtered, so callers keep identity.
 */
export function filterSideChatWorkspaces(
  workspaces: readonly WorkspaceView[],
  view: SideChatView | undefined,
): readonly WorkspaceView[] {
  if (view === undefined || view.mode === 'hide') return workspaces
  const kept = workspaces.filter(workspace => workspace.sessionIds.some(id => view.ids.has(id)))
  return kept.length === workspaces.length ? workspaces : kept
}
