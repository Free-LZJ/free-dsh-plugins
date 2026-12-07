/**
 * Opening an archived Session unarchives it.
 *
 * Archiving is "put it away", not "make it unopenable". The Host's
 * `uiWorkspace.openSession` never looks at the archive set — it only swaps the
 * main selection — while every other opening entry point (backlog, workbench
 * task flows, notices) goes through it. So an archived Session opened from
 * anywhere stayed archived: greyed out in the sidebar, and dropped again by the
 * Host's `clearArchivedCurrent` on the next archive-set change.
 *
 * This module owns that one rule for both directions the browser needs it:
 * clicking an archived row (unarchive, then open) and any other entry point
 * (watch the main selection, unarchive what it lands on).
 *
 * @module @free-lzj/dsh-workspace-sidebar/client/workspace/open-archived
 */

import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** The two actions one click needs, injected so the rule stays testable. */
export interface OpenArchivedActions {
  /** Remove the Session from the registry-global archive set. */
  readonly unarchive: (sessionId: SessionId) => Promise<void>
  /** Show the Session's Conversation. */
  readonly open: (sessionId: SessionId) => void
  /** The unarchive was refused (permission, Host error); say why instead of opening. */
  readonly onUnarchiveFailed: () => void
}

/**
 * Open one Session, unarchiving it first when it is archived.
 * @param sessionId - the Session the user picked.
 * @param archived - the current registry-global archive set.
 * @param actions - unarchive, open, and the failure notice.
 */
export function openArchived(
  sessionId: SessionId,
  archived: readonly SessionId[],
  actions: OpenArchivedActions,
): void {
  if (!archived.includes(sessionId)) {
    actions.open(sessionId)
    return
  }
  actions.unarchive(sessionId).then(
    () => { actions.open(sessionId) },
    (reason: unknown) => {
      console.warn('session unarchive rejected:', reason)
      actions.onUnarchiveFailed()
    },
  )
}

/**
 * Unarchive the main selection when some other entry point opened an archived
 * Session, so the sidebar agrees with what is on screen.
 *
 * One Session is tried once until its unarchive succeeds (`tried` remembers it):
 * a refusal is almost always standing permission, and retrying it on every
 * snapshot change would be a loop. A success is forgotten, so archiving and
 * reopening the same Session later still unarchives it again.
 * @param mainSessionId - the Session the main view currently shows.
 * @param archived - the current registry-global archive set.
 * @param tried - Session ids this module already asked about; mutated here.
 * @param unarchive - removes one Session from the archive set.
 */
export function autoUnarchive(
  mainSessionId: SessionId | undefined,
  archived: readonly SessionId[],
  tried: Set<string>,
  unarchive: (sessionId: SessionId) => Promise<void>,
): void {
  if (mainSessionId === undefined || !archived.includes(mainSessionId)) return
  const key = String(mainSessionId)
  if (tried.has(key)) return
  tried.add(key)
  unarchive(mainSessionId).then(
    () => { tried.delete(key) },
    (reason: unknown) => { console.warn('session auto-unarchive rejected:', reason) },
  )
}
