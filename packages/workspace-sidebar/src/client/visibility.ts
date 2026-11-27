/**
 * The set of sessions and workspaces the sidebar must not list.
 *
 * The workbench owns this knowledge: it is the only place that knows a session
 * was created by a dispatch rule or a model call, and it publishes the answer
 * on its own state route. This module consumes that route read-only — no import
 * from the workbench package, so the two plugins stay independently installable
 * and a workbench that is absent simply hides nothing.
 *
 * @module @free-lzj/dsh-workspace-sidebar/client/visibility
 */

import { WORKBENCH_EVENTS_PATH, WORKBENCH_STATE_PATH } from '../protocol.ts'

/** Immutable view of what the sidebar must keep out of its list. */
export interface HiddenSnapshot {
  readonly sessions: ReadonlySet<string>
  readonly workspaces: ReadonlySet<string>
}

const EMPTY: HiddenSnapshot = { sessions: new Set(), workspaces: new Set() }

/** Transport seams, so the polling and streaming paths are testable without a page. */
export interface HiddenSourceDeps {
  /** HTTP fetch used for the one-shot read; the page global by default. */
  readonly fetch?: typeof fetch
  /** Event-stream factory; the page EventSource by default, undefined to disable. */
  readonly openStream?: (path: string, onState: (payload: unknown) => void) => { close(): void } | undefined
}

/** Polling fallback when the event stream is unavailable. */
const POLL_MS = 30_000

/**
 * Read the workbench's hidden sets, keeping them live through its event stream.
 *
 * The source is lazy: nothing is fetched until the first subscriber arrives,
 * so a collapsed sidebar costs no requests.
 */
export class WorkbenchHiddenSource {
  private readonly fetchImpl: typeof fetch | undefined
  private readonly openStreamImpl: HiddenSourceDeps['openStream']

  /**
   * @param deps - transport seams; production passes none and uses page globals.
   */
  constructor(deps: HiddenSourceDeps = {}) {
    this.fetchImpl = deps.fetch ?? (typeof fetch === 'function' ? fetch : undefined)
    this.openStreamImpl = deps.openStream ?? defaultStream()
  }

  private snapshot: HiddenSnapshot = EMPTY
  private readonly listeners = new Set<() => void>()
  private stream: { close(): void } | undefined
  private timer: ReturnType<typeof setInterval> | undefined
  private inflight: AbortController | undefined

  /** @returns the current snapshot; stable between changes. */
  getSnapshot = (): HiddenSnapshot => this.snapshot

  /**
   * Subscribe to hidden-set changes, opening the live feed on first use.
   * @param listener - called after every change.
   * @returns the unsubscribe function.
   */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1) this.open()
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) this.close()
    }
  }

  /** Release the feed and any pending request. */
  dispose(): void {
    this.listeners.clear()
    this.close()
  }

  private open(): void {
    void this.refresh()
    const stream = this.openStreamImpl?.(WORKBENCH_EVENTS_PATH, (payload) => {
      this.accept(payload)
    })
    this.stream = stream
    this.timer = setInterval(() => {
      void this.refresh()
    }, POLL_MS)
    // Node keeps a live timer from exiting; in the page this is a no-op.
    ;(this.timer as { unref?: () => void } | undefined)?.unref?.()
  }

  private close(): void {
    this.stream?.close()
    this.stream = undefined
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    this.inflight?.abort()
    this.inflight = undefined
  }

  private async refresh(): Promise<void> {
    if (this.fetchImpl === undefined) return
    this.inflight?.abort()
    const controller = new AbortController()
    this.inflight = controller
    try {
      const response = await this.fetchImpl!(WORKBENCH_STATE_PATH, {
        signal: controller.signal,
        headers: { accept: 'application/json' },
      })
      if (!response.ok) return
      this.accept(await response.json())
    } catch {
      // No workbench installed, or it is still starting: keep the last answer.
    } finally {
      if (this.inflight === controller) this.inflight = undefined
    }
  }

  private accept(payload: unknown): void {
    if (typeof payload !== 'object' || payload === null) return
    const record = payload as Record<string, unknown>
    const next: HiddenSnapshot = {
      sessions: toSet(record['hiddenSessionIds']),
      workspaces: toSet(record['hiddenWorkspaceIds']),
    }
    if (same(next, this.snapshot)) return
    this.snapshot = next
    for (const listener of [...this.listeners]) listener()
  }
}

/**
 * Interpret one wire field as a set of ids.
 * @param value - the raw field, expected to be an array of strings.
 * @returns the ids, or the empty set for anything else.
 */
function toSet(value: unknown): ReadonlySet<string> {
  if (!Array.isArray(value)) return EMPTY.sessions
  const ids = new Set<string>()
  for (const item of value) if (typeof item === 'string' && item !== '') ids.add(item)
  return ids
}

/**
 * Whether two hidden sets describe the same exclusions.
 * @param left - previous snapshot.
 * @param right - candidate snapshot.
 * @returns true when both sets hold the same ids.
 */
function same(left: HiddenSnapshot, right: HiddenSnapshot): boolean {
  if (left.sessions.size !== right.sessions.size) return false
  if (left.workspaces.size !== right.workspaces.size) return false
  for (const id of left.sessions) if (!right.sessions.has(id)) return false
  for (const id of left.workspaces) if (!right.workspaces.has(id)) return false
  return true
}

/**
 * The page's event stream, adapted to the seam.
 * @returns a factory, or undefined where `EventSource` is unavailable.
 */
function defaultStream(): HiddenSourceDeps['openStream'] {
  if (typeof EventSource === 'undefined') return undefined
  return (path, onState) => {
    const stream = new EventSource(path)
    stream.addEventListener('state', (event) => {
      const data = (event as MessageEvent<string>).data
      try {
        onState(JSON.parse(data) as unknown)
      } catch {
        // A malformed frame is dropped; the poll below still reconciles.
      }
    })
    return { close: () => { stream.close() } }
  }
}
