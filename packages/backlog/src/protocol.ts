/**
 * What both halves of the backlog agree on: the shapes, the limits, and every
 * pathname this package serves.
 *
 * **No runtime import**: the browser bundle inlines this module, and the page's
 * module table seeds only the shell's own platform packages. It also carries no
 * Node.js import, so the client half can read the same constants.
 *
 * @module @free-lzj/dsh-backlog/protocol
 */

/** Root of every path this plugin serves. */
export const ROUTE_PREFIX = '/dsh-backlog'

/** The whole backlog, newest decisions included. */
export const STATE_PATH = `${ROUTE_PREFIX}/state`

/** The one write entrance: add, close, reopen, or edit one item. */
export const ITEM_PATH = `${ROUTE_PREFIX}/item`

/** Hand one item to the session that recorded it. */
export const DISPATCH_PATH = `${ROUTE_PREFIX}/dispatch`

/** Start an item in a session opened on a directory the reader names. */
export const START_PATH = `${ROUTE_PREFIX}/start`

/** Header a mutating request must carry, together with a JSON content type. */
export const MUTATION_HEADER = 'x-dsh-backlog'

/** Largest request body a route reads; every payload here is a small object. */
export const MAX_BODY_BYTES = 16 * 1024

/** The directory below `$DSH_HOME` this package's document lives in. */
export const STATE_DIR = 'dsh-backlog'

/** The one document this package owns. */
export const STATE_FILE = 'backlog.json'

/** Shape version of that document. */
export const SCHEMA_VERSION = 1

/** How many items are kept; the oldest closed rows fall off first. */
export const MAX_ITEMS = 500

/** Longest title this document stores, in characters. */
export const MAX_TITLE_LENGTH = 200

/** Longest free-text field (`detail`, `acceptance`, `note`), in characters. */
export const MAX_TEXT_LENGTH = 2000

/** How many path or command lines one item may carry. */
export const MAX_LINES = 20

/** Longest single path or command line, in characters. */
export const MAX_LINE_LENGTH = 500

/** Panel id: the `main` key this panel occupies and the workbench's row key. */
export const PANEL_ID = 'backlog'

/** Dictionary namespace owned by this plugin. */
export const NS = 'panel.backlog'

/** Ascending position of this panel in the workbench app list. */
export const PANEL_ORDER = 25

/** How often an open page re-reads the document while nothing else happens. */
export const POLL_MS = 15_000

/** Longest message one dispatch may carry to a session, in characters. */
export const MAX_DISPATCH_LENGTH = 4000

/** What kind of leftover this is; a label for the reader, not a workflow. */
export const BACKLOG_KINDS = ['cleanup', 'verify', 'fix', 'followup', 'decision'] as const

/** One of {@link BACKLOG_KINDS}. */
export type BacklogKind = (typeof BACKLOG_KINDS)[number]

/** `open` still needs doing; `done` and `dropped` are both finished, differently. */
export const BACKLOG_STATUSES = ['open', 'done', 'dropped'] as const

/** One of {@link BACKLOG_STATUSES}. */
export type BacklogStatus = (typeof BACKLOG_STATUSES)[number]

/** Who recorded the item, and (when a tool did) which session it was. */
export interface BacklogOrigin {
  /** The session whose agent recorded it, when one did. */
  readonly sessionId?: string
  /** Which entrance recorded it. */
  readonly source: 'tool' | 'panel' | 'api'
}

/** One leftover. */
export interface BacklogItem {
  /** Stable identity; what every mutation names. */
  readonly id: string
  /** One line saying what has to happen. */
  readonly title: string
  /** What kind of leftover this is. */
  readonly kind: BacklogKind
  /** Whether it still needs doing. */
  readonly status: BacklogStatus
  /** When it was recorded (ISO 8601). */
  readonly createdAt: string
  /** When it last changed (ISO 8601). */
  readonly updatedAt: string
  /** What exactly is left undone. */
  readonly detail?: string
  /** How to tell it is finished. */
  readonly acceptance?: string
  /** Files or directories to look at; shown and copied, never opened for you. */
  readonly paths?: readonly string[]
  /** Commands to run by hand; shown and copied, **never executed** by this plugin. */
  readonly commands?: readonly string[]
  /** Where it came from. */
  readonly origin?: BacklogOrigin
  /** Collapses repeats: adding an open item with the same key returns the existing one. */
  readonly dedupeKey?: string
  /** When it stopped being open (ISO 8601). */
  readonly closedAt?: string
  /** Who finished it. */
  readonly closedBy?: 'user' | 'agent'
  /** Why it was closed, or what was found while doing it. */
  readonly note?: string
}

/** The one document this package keeps. */
export interface BacklogDocument {
  /** Shape version, for a future migration. */
  readonly version: number
  /** Every item this build renders. */
  readonly items: readonly BacklogItem[]
}

/** The workspace a session belongs to, named the way the sidebar names it. */
export interface BacklogSessionWorkspace {
  /** Stable id; the panel groups by this, not by the title. */
  readonly id: string
  /** The title the GUI shows for the workspace; empty when it has none yet. */
  readonly title: string
  /** The directory the workspace points at. */
  readonly path: string
}

/** What a source session looks like to the panel: read live, never stored. */
export interface BacklogSessionInfo {
  /** The session's id. */
  readonly sessionId: string
  /** The title the GUI shows for it, when one could be read. */
  readonly title?: string
  /** Whether an agent is driving a turn right now (a delivery would queue behind it). */
  readonly running: boolean
  /** The workspace holding the session, when one does. */
  readonly workspace?: BacklogSessionWorkspace
}

/** What dispatching one item needs: which item, and what to say. */
export interface BacklogDispatchInput {
  /** The item's id (full or unique prefix). */
  readonly id: string
  /** The message to deliver. */
  readonly message: string
}

/** What adding one item needs. */
export interface BacklogAddInput {
  /** One line saying what has to happen. */
  readonly title: string
  /** Defaults to `followup`. */
  readonly kind?: BacklogKind
  /** What exactly is left undone. */
  readonly detail?: string
  /** How to tell it is finished. */
  readonly acceptance?: string
  /** Files or directories to look at. */
  readonly paths?: readonly string[]
  /** Commands to run by hand. */
  readonly commands?: readonly string[]
  /** Collapses repeats. */
  readonly dedupeKey?: string
  /** Where it came from. */
  readonly origin?: BacklogOrigin
}

/** What closing one item needs. */
export interface BacklogCloseInput {
  /** `done` when it was finished, `dropped` when it no longer matters. */
  readonly outcome: 'done' | 'dropped'
  /** Who finished it; defaults to `user` at the panel and `agent` from a tool. */
  readonly by?: 'user' | 'agent'
  /** Why it was closed, or what was found while doing it. */
  readonly note?: string
}

/** What editing one item may change. Status is not editable: that is `close`/`reopen`. */
export interface BacklogEditInput {
  /** Replacement title. */
  readonly title?: string
  /** Replacement body. */
  readonly detail?: string
  /** Replacement acceptance line. */
  readonly acceptance?: string
  /** Replacement kind. */
  readonly kind?: BacklogKind
}

/** What went wrong with a value the reader handed in. */
export class BacklogInputError extends Error {
  /**
   * @param message - what is wrong, in a sentence the panel can show.
   */
  constructor(message: string) {
    super(message)
    this.name = 'BacklogInputError'
  }
}
