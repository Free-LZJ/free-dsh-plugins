/**
 * The sidebar replacement's two halves agree on these names.
 *
 * @module @free-lzj/dsh-workspace-sidebar/protocol
 */

/** Route prefix the Host half answers under. */
export const ROUTE_PREFIX = '/dsh-workspace-sidebar'

/** Liveness probe: proves the Host half mounted, and gives the package one route to test. */
export const HEALTH_PATH = `${ROUTE_PREFIX}/health`

/** Dictionary namespace owned by this plugin (also the Loader row id). */
export const NS = 'workspace-sidebar'

/**
 * The workbench's state route, read for the sessions and workspaces it asks
 * the sidebar to keep out of the list.
 *
 * Read-only and optional: a deployment without the workbench answers 404 and
 * the sidebar lists everything, which is the correct default.
 */
export const WORKBENCH_STATE_PATH = '/dsh-workbench/state'

/** The workbench's event stream, subscribed for live hidden-set updates. */
export const WORKBENCH_EVENTS_PATH = '/dsh-workbench/events'

/**
 * Slot priority this replacement registers with.
 *
 * `ui-slots` treats priority as a shadowing rank: the lowest non-negative rank
 * renders, and a lower rank shadows a higher one without throwing. The shipped
 * `sidebar.workspaces` registers at the default `0`, so `-1` wins while this
 * plugin is mounted and the shipped component returns the moment it is unmounted.
 */
export const SIDEBAR_PRIORITY = -1

/**
 * What a plugin tells this sidebar to keep out of the list.
 *
 * Registrations are released by calling the returned function; the service is
 * deliberately a set of predicates rather than a data filter, so the consumer
 * (the sidebar's renderer) keeps deriving groups, search hits and counts from
 * one place.
 */
export interface SidebarVisibility {
  /**
   * Keep one session out of every sidebar view until the returned function runs.
   * @param sessionId - the session to hide.
   * @param reason - short human-readable origin, useful in a future debug page.
   * @returns the release function (idempotent).
   */
  hideSession(sessionId: string, reason?: string): () => void
  /**
   * Keep one workspace's group out of the sidebar until the returned function runs.
   * @param workspaceId - the workspace whose group disappears.
   * @param reason - short human-readable origin, useful in a future debug page.
   * @returns the release function (idempotent).
   */
  hideWorkspace(workspaceId: string, reason?: string): () => void
  /**
   * @param sessionId - the session to ask about.
   * @returns whether any registrant hides it.
   */
  isSessionHidden(sessionId: string): boolean
  /**
   * @param workspaceId - the workspace to ask about.
   * @returns whether any registrant hides it.
   */
  isWorkspaceHidden(workspaceId: string): boolean
  /**
   * @param listener - called after any registration change.
   * @returns the unsubscribe function.
   */
  subscribe(listener: () => void): () => void
}

/** Wire shape of the liveness probe. */
export interface HealthResult {
  readonly ok: true
  readonly id: string
}
