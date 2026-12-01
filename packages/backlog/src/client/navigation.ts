/**
 * Session navigation, when the workspace offers it.
 *
 * The panel can hand an item back to the session that recorded it, but it does
 * not own the page that shows sessions: `uiWorkspace` does, and a deployment may
 * compose no workspace at all. This module is the seam — the workspace service
 * binds here when it appears, and every button reads through it, so a missing
 * service hides one action instead of breaking the panel
 * (`rules/design-patterns.md`: optional dependencies must degrade, not throw).
 *
 * @module @free-lzj/dsh-backlog/client/navigation
 */

/** The slice of `uiWorkspace` this panel uses. */
interface SessionNavigationLike {
  /** Open one session by id; throws when the workspace refuses. */
  openSession?(target: string): void
}

/** The bound service, or undefined when none is composed. */
let navigation: SessionNavigationLike | undefined

/**
 * Bind (or clear) the workspace service.
 * @param next - the service, or undefined on unload.
 */
export function bindSessionNavigation(next: SessionNavigationLike | undefined): void {
  navigation = next
}

/**
 * Whether the open-session action can be offered at all.
 * @returns true when a workspace is bound and exposes `openSession`.
 */
export function canOpenSession(): boolean {
  return typeof navigation?.openSession === 'function'
}

/**
 * Open one session.
 * @param sessionId - the session to open.
 * @returns whether it opened, and why not.
 */
export function openSession(sessionId: string): { readonly ok: boolean; readonly message?: string } {
  if (navigation?.openSession === undefined) return { ok: false }
  try {
    navigation.openSession(sessionId)
    return { ok: true }
  } catch (error: unknown) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}
