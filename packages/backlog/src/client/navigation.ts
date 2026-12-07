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

/** Initial text a fresh session accepts; the shell owns where the session lands. */
export interface SessionStartOptions {
  /** Text to put in the new session's input box; the person still sends it. */
  readonly prompt?: string
  /** What to do when that input already has text; this panel appends rather than overwrites. */
  readonly whenDraftExists?: 'replace' | 'append' | 'keep'
}

/** The slice of `uiWorkspace` this panel uses. */
interface SessionNavigationLike {
  /** Open one session by id; throws when the workspace refuses. */
  openSession?(target: string): void
  /**
   * Open or reuse a blank session — in the current workspace when none is named —
   * and leave the prompt in its input box. Throws when the shell refuses.
   */
  startSession?(workspaceId: string | undefined, options?: SessionStartOptions): void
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
 * Whether a fresh session can be started at all.
 * @returns true when a workspace is bound and exposes `startSession`.
 */
export function canStartSession(): boolean {
  return typeof navigation?.startSession === 'function'
}

/**
 * Start a fresh session with the item already in its input box.
 *
 * No workspace id is named: the shell puts the session in the current or most
 * recent workspace, which is the only sane answer for a leftover that never had
 * one. The text is appended to whatever the reader already had typed, so
 * nothing they wrote is thrown away.
 * @param prompt - the text to leave in the new session's input box.
 * @returns whether it started, and why not.
 */
export function startSession(prompt: string): { readonly ok: boolean; readonly message?: string } {
  if (navigation?.startSession === undefined) return { ok: false }
  try {
    navigation.startSession(undefined, { prompt, whenDraftExists: 'append' })
    return { ok: true }
  } catch (error: unknown) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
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
