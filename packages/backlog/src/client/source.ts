/**
 * The panel's view of the backlog: one snapshot, one poll, one writer.
 *
 * The Host owns the file; this half never decides what an item *is*, it only
 * carries commands and the document the Host answered with. Every mutation
 * answers with the whole new document, so a click and a poll can never leave
 * the panel showing a stale list: whichever answer lands last wins, and both
 * came from the same writer.
 *
 * Polling stops when the last subscriber leaves. The panel unmounts on every
 * view switch, so an interval that outlived it would keep waking the machine
 * for a page nobody is looking at.
 *
 * @module @free-lzj/dsh-backlog/client/source
 */

import {
  ITEM_PATH,
  MUTATION_HEADER,
  POLL_MS,
  SCHEMA_VERSION,
  STATE_PATH,
  type BacklogDocument,
} from '../protocol.ts'

/** What the panel renders. */
export interface BacklogState {
  /** Loading until the first answer arrives. */
  readonly status: 'loading' | 'ready' | 'error'
  /** The newest document the Host sent; empty until then. */
  readonly document: BacklogDocument
  /** The last failure, in the user's language when it came from the Host. */
  readonly error?: string
}

/** Commands the routes accept. */
export type BacklogCommand =
  | { readonly op: 'add'; readonly title: string; readonly kind?: string; readonly acceptance?: string; readonly detail?: string }
  | { readonly op: 'close'; readonly id: string; readonly outcome: 'done' | 'dropped'; readonly note?: string }
  | { readonly op: 'reopen'; readonly id: string }

/** The document before anything has been read. */
const EMPTY: BacklogDocument = { version: SCHEMA_VERSION, items: [] }

/** Injected dependencies, so the class is testable without a browser. */
export interface BacklogSourceOptions {
  /** Fetch to use; defaults to the global one. */
  readonly fetchImpl?: typeof fetch
  /** Poll interval; defaults to {@link POLL_MS}. */
  readonly intervalMs?: number
}

/** Read the Host's backlog and write to it. */
export class BacklogSource {
  private snapshot: BacklogState = { status: 'loading', document: EMPTY }
  private readonly listeners = new Set<() => void>()
  private timer: ReturnType<typeof setInterval> | undefined
  private inflight: AbortController | undefined
  private started = false

  constructor(private readonly options: BacklogSourceOptions = {}) {}

  /**
   * The current snapshot, stable between changes.
   * @returns what the panel should render.
   */
  readonly getSnapshot = (): BacklogState => this.snapshot

  /**
   * Subscribe to changes; the first subscriber starts the poll.
   * @param listener - called after every snapshot change.
   * @returns the unsubscribe function.
   */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    if (!this.started) {
      this.started = true
      void this.refresh()
      this.timer = setInterval(() => { void this.refresh() }, this.options.intervalMs ?? POLL_MS)
    }
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) this.stopPolling()
    }
  }

  /**
   * Read the document once.
   * @returns a promise that settles after the snapshot changed or the read failed.
   */
  async refresh(): Promise<void> {
    const fetchImpl = this.options.fetchImpl ?? globalThis.fetch
    if (typeof fetchImpl !== 'function') return
    this.inflight?.abort()
    const controller = new AbortController()
    this.inflight = controller
    try {
      const response = await fetchImpl(STATE_PATH, { signal: controller.signal, headers: { accept: 'application/json' } })
      if (!response.ok) {
        this.publish({ status: 'error', document: this.snapshot.document, error: `HTTP ${response.status}` })
        return
      }
      const document = parseDocument(await response.json())
      if (document === undefined) {
        this.publish({ status: 'error', document: this.snapshot.document, error: 'unexpected document' })
        return
      }
      this.publish({ status: 'ready', document })
    } catch (error: unknown) {
      if (isAbort(error)) return
      this.publish({ status: 'error', document: this.snapshot.document, error: messageOf(error) })
    } finally {
      if (this.inflight === controller) this.inflight = undefined
    }
  }

  /**
   * Send one command and adopt the document it answers with.
   * @param command - what to change.
   * @returns undefined on success, or the sentence to show the user.
   */
  async send(command: BacklogCommand): Promise<string | undefined> {
    const fetchImpl = this.options.fetchImpl ?? globalThis.fetch
    if (typeof fetchImpl !== 'function') return 'no fetch'
    try {
      const response = await fetchImpl(ITEM_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [MUTATION_HEADER]: '1' },
        body: JSON.stringify(command),
      })
      const answer = (await response.json().catch(() => undefined)) as { document?: unknown; error?: unknown } | undefined
      if (!response.ok) {
        return typeof answer?.error === 'string' ? answer.error : `HTTP ${response.status}`
      }
      const document = parseDocument(answer?.document)
      if (document !== undefined) this.publish({ status: 'ready', document })
      return undefined
    } catch (error: unknown) {
      return messageOf(error)
    }
  }

  /**
   * Stop polling; called when the last subscriber leaves.
   * @returns nothing.
   */
  private stopPolling(): void {
    this.started = false
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    this.inflight?.abort()
    this.inflight = undefined
  }

  /**
   * Replace the snapshot and tell everyone.
   * @param next - the new snapshot.
   */
  private publish(next: BacklogState): void {
    this.snapshot = next
    for (const listener of this.listeners) listener()
  }
}

/**
 * Accept only a document shaped like the one this plugin writes.
 * @param value - the parsed body.
 * @returns the document, or undefined.
 */
function parseDocument(value: unknown): BacklogDocument | undefined {
  const record = value as { version?: unknown; items?: unknown } | undefined
  if (record === undefined || typeof record !== 'object') return undefined
  if (!Array.isArray(record.items)) return undefined
  return { version: typeof record.version === 'number' ? record.version : SCHEMA_VERSION, items: record.items as BacklogDocument['items'] }
}

/**
 * Whether a failure is the abort this class itself caused.
 * @param error - whatever was thrown.
 * @returns true for an abort.
 */
function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

/**
 * A sentence for a thrown value.
 * @param error - whatever was thrown.
 * @returns its message.
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
