/**
 * The backlog document: reading it, writing it, and the four edits a page or a
 * tool may make.
 *
 * Every edit is a pure function over an immutable document `->` a new document,
 * so the route layer, the tools and the tests all exercise the same rules. The
 * file write is the only side effect, and it goes through a temporary name and a
 * rename: a crash mid-write must not leave half a document behind.
 *
 * @module @free-lzj/dsh-backlog/store
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BACKLOG_KINDS,
  MAX_ITEMS,
  MAX_LINE_LENGTH,
  MAX_LINES,
  MAX_TEXT_LENGTH,
  MAX_TITLE_LENGTH,
  SCHEMA_VERSION,
  STATE_DIR,
  STATE_FILE,
  BacklogInputError,
  type BacklogAddInput,
  type BacklogCloseInput,
  type BacklogDocument,
  type BacklogEditInput,
  type BacklogItem,
  type BacklogKind,
  type BacklogOrigin,
} from './protocol.ts'

/** Result of adding one item. */
export interface AddResult {
  /** The document after the call (unchanged when `duplicate`). */
  readonly document: BacklogDocument
  /** The new item, or the open one the dedupe key pointed at. */
  readonly item: BacklogItem
  /** True when nothing was written because that dedupe key is still open. */
  readonly duplicate: boolean
}

/** Result of editing one existing item. */
export interface EditResult {
  /** The document after the call. */
  readonly document: BacklogDocument
  /** The item as it now stands. */
  readonly item: BacklogItem
}

/** An empty document: what a missing or unreadable file resolves to. */
export function emptyDocument(): BacklogDocument {
  return { version: SCHEMA_VERSION, items: [] }
}

/**
 * The first eight characters of an id, which is what the tools and the panel
 * show; long enough to stay distinct in a list of hundreds.
 * @param id - the full id.
 * @returns the short form.
 */
export function shortId(id: string): string {
  return id.slice(0, 8)
}

/**
 * Read the document.
 * @param home - the harness home directory (`$DSH_HOME`).
 * @returns the saved document, or an empty one when it is missing or malformed.
 */
export async function readDocument(home: string): Promise<BacklogDocument> {
  let text: string
  try {
    text = await readFile(join(home, STATE_DIR, STATE_FILE), 'utf8')
  } catch {
    return emptyDocument()
  }
  try {
    return normalizeDocument(JSON.parse(text) as unknown)
  } catch {
    return emptyDocument()
  }
}

/**
 * Replace the document, atomically.
 * @param home - the harness home directory (`$DSH_HOME`).
 * @param document - what to persist.
 */
export async function writeDocument(home: string, document: BacklogDocument): Promise<void> {
  const directory = join(home, STATE_DIR)
  const target = join(directory, STATE_FILE)
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`
  await mkdir(directory, { recursive: true })
  await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await rename(temporary, target)
}

/**
 * Keep only what this module can trust, so a hand-edited file cannot break the
 * page. Only the fields that decide whether a row can be drawn are required; a
 * newer build's extra field is dropped rather than the whole document.
 * @param value - the parsed document.
 * @returns the document this module can trust.
 */
export function normalizeDocument(value: unknown): BacklogDocument {
  const document = asRecord(value)
  const items = Array.isArray(document['items'])
    ? document['items'].map(normalizeItem).filter((item): item is BacklogItem => item !== undefined)
    : []
  return { version: SCHEMA_VERSION, items: capItems(items) }
}

/**
 * Find the item a reference names: an exact id, or the unique prefix a short id
 * is (the panel and the tools both print those).
 * @param document - the document to search.
 * @param reference - full id, or its unique prefix.
 * @returns the item, or undefined when nothing (or more than one) matches.
 */
export function findItem(document: BacklogDocument, reference: string): BacklogItem | undefined {
  const key = reference.trim()
  if (key === '') return undefined
  const exact = document.items.find((item) => item.id === key)
  if (exact !== undefined) return exact
  const matches = document.items.filter((item) => item.id.startsWith(key))
  return matches.length === 1 ? matches[0] : undefined
}

/**
 * Add one item, or return the open one an identical dedupe key names.
 * @param document - the document to extend.
 * @param input - what to record.
 * @returns the new document and the item.
 * @throws {@link BacklogInputError} when the title is empty.
 */
export function addItem(document: BacklogDocument, input: BacklogAddInput): AddResult {
  const title = cleanText(input.title, MAX_TITLE_LENGTH)
  if (title === undefined) throw new BacklogInputError('title must not be empty')
  const dedupeKey = cleanText(input.dedupeKey, MAX_TITLE_LENGTH)
  if (dedupeKey !== undefined) {
    const existing = document.items.find((item) => item.status === 'open' && item.dedupeKey === dedupeKey)
    if (existing !== undefined) return { document, item: existing, duplicate: true }
  }
  const now = new Date().toISOString()
  const detail = cleanText(input.detail, MAX_TEXT_LENGTH)
  const acceptance = cleanText(input.acceptance, MAX_TEXT_LENGTH)
  const paths = cleanLines(input.paths)
  const commands = cleanLines(input.commands)
  const origin = cleanOrigin(input.origin)
  const item: BacklogItem = {
    id: randomUUID(),
    title,
    kind: input.kind ?? 'followup',
    status: 'open',
    createdAt: now,
    updatedAt: now,
    ...(detail === undefined ? {} : { detail }),
    ...(acceptance === undefined ? {} : { acceptance }),
    ...(paths === undefined ? {} : { paths }),
    ...(commands === undefined ? {} : { commands }),
    ...(origin === undefined ? {} : { origin }),
    ...(dedupeKey === undefined ? {} : { dedupeKey }),
  }
  return { document: { version: SCHEMA_VERSION, items: capItems([item, ...document.items]) }, item, duplicate: false }
}

/**
 * Close one item.
 * @param document - the document to edit.
 * @param reference - full id or its unique prefix.
 * @param input - outcome, who, and why.
 * @returns the new document and item, or undefined when nothing matches.
 */
export function closeItem(
  document: BacklogDocument,
  reference: string,
  input: BacklogCloseInput,
): EditResult | undefined {
  const current = findItem(document, reference)
  if (current === undefined) return undefined
  const now = new Date().toISOString()
  const note = cleanText(input.note, MAX_TEXT_LENGTH) ?? current.note
  const item: BacklogItem = {
    ...current,
    status: input.outcome,
    updatedAt: now,
    closedAt: now,
    closedBy: input.by ?? 'user',
    ...(note === undefined ? {} : { note }),
  }
  const items = document.items.map((entry) => (entry.id === item.id ? item : entry))
  return { document: { version: SCHEMA_VERSION, items: capItems(items) }, item }
}

/**
 * Put a closed item back into the open list.
 * @param document - the document to edit.
 * @param reference - full id or its unique prefix.
 * @returns the new document and item, or undefined when nothing matches.
 */
export function reopenItem(document: BacklogDocument, reference: string): EditResult | undefined {
  const current = findItem(document, reference)
  if (current === undefined) return undefined
  const { closedAt: _closedAt, closedBy: _closedBy, ...rest } = current
  const item: BacklogItem = { ...rest, status: 'open', updatedAt: new Date().toISOString() }
  const items = document.items.map((entry) => (entry.id === item.id ? item : entry))
  return { document: { version: SCHEMA_VERSION, items }, item }
}

/**
 * Edit one open item's text. Status is not editable here on purpose: finishing
 * an item goes through {@link closeItem}, which records when and by whom.
 * @param document - the document to edit.
 * @param reference - full id or its unique prefix.
 * @param input - the fields to replace.
 * @returns the new document and item, or undefined when nothing matches.
 */
export function updateItem(
  document: BacklogDocument,
  reference: string,
  input: BacklogEditInput,
): EditResult | undefined {
  const current = findItem(document, reference)
  if (current === undefined) return undefined
  const title = input.title === undefined ? current.title : cleanText(input.title, MAX_TITLE_LENGTH)
  if (title === undefined) throw new BacklogInputError('title must not be empty')
  const detail = input.detail === undefined ? current.detail : cleanText(input.detail, MAX_TEXT_LENGTH)
  const acceptance = input.acceptance === undefined ? current.acceptance : cleanText(input.acceptance, MAX_TEXT_LENGTH)
  const kind: BacklogKind = input.kind ?? current.kind
  // 覆盖而非合并：传空串表示「删掉这个字段」，所以先把它从旧值里摘掉再补，
  // 否则展开 current 会把要被删的旧文案带回来。
  const { detail: _detail, acceptance: _acceptance, ...rest } = current
  const item: BacklogItem = {
    ...rest,
    title,
    kind,
    updatedAt: new Date().toISOString(),
    ...(detail === undefined ? {} : { detail }),
    ...(acceptance === undefined ? {} : { acceptance }),
  }
  const items = document.items.map((entry) => (entry.id === item.id ? item : entry))
  return { document: { version: SCHEMA_VERSION, items }, item }
}

/**
 * The order a reader wants: what still needs doing first, oldest first (the
 * thing waiting longest is the thing that has been forgotten longest), then the
 * finished ones newest first.
 * @param items - the stored items.
 * @returns a new sorted array.
 */
export function sortItems(items: readonly BacklogItem[]): BacklogItem[] {
  const open = items.filter((item) => item.status === 'open').sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const closed = items
    .filter((item) => item.status !== 'open')
    .sort((a, b) => (b.closedAt ?? b.updatedAt).localeCompare(a.closedAt ?? a.updatedAt))
  return [...open, ...closed]
}

/**
 * Trim the document to {@link MAX_ITEMS}, dropping the oldest finished rows.
 * Open rows are never dropped: a forgotten leftover is exactly what this plugin
 * exists to prevent.
 * @param items - the items to trim.
 * @returns the kept items, in their stored order.
 */
function capItems(items: readonly BacklogItem[]): BacklogItem[] {
  if (items.length <= MAX_ITEMS) return [...items]
  const closed = items.filter((item) => item.status !== 'open')
  const excess = items.length - MAX_ITEMS
  const doomed = new Set(
    [...closed]
      .sort((a, b) => (a.closedAt ?? a.updatedAt).localeCompare(b.closedAt ?? b.updatedAt))
      .slice(0, excess)
      .map((item) => item.id),
  )
  return items.filter((item) => !doomed.has(item.id))
}

/**
 * One stored item, keeping only fields this build can render.
 * @param value - the parsed element.
 * @returns the item, or undefined when it cannot be drawn.
 */
function normalizeItem(value: unknown): BacklogItem | undefined {
  const raw = asRecord(value)
  const id = cleanText(raw['id'], 100)
  const title = cleanText(raw['title'], MAX_TITLE_LENGTH)
  if (id === undefined || title === undefined) return undefined
  const kind = BACKLOG_KINDS.includes(raw['kind'] as BacklogKind) ? (raw['kind'] as BacklogKind) : 'followup'
  const status = raw['status'] === 'done' || raw['status'] === 'dropped' ? raw['status'] : 'open'
  const createdAt = cleanIso(raw['createdAt'])
  if (createdAt === undefined) return undefined
  const detail = cleanText(raw['detail'], MAX_TEXT_LENGTH)
  const acceptance = cleanText(raw['acceptance'], MAX_TEXT_LENGTH)
  const paths = cleanLines(raw['paths'])
  const commands = cleanLines(raw['commands'])
  const origin = cleanOrigin(raw['origin'])
  const dedupeKey = cleanText(raw['dedupeKey'], MAX_TITLE_LENGTH)
  const closedAt = cleanIso(raw['closedAt'])
  const closedBy = raw['closedBy'] === 'agent' ? 'agent' : raw['closedBy'] === 'user' ? 'user' : undefined
  const note = cleanText(raw['note'], MAX_TEXT_LENGTH)
  return {
    id,
    title,
    kind,
    status,
    createdAt,
    updatedAt: cleanIso(raw['updatedAt']) ?? createdAt,
    ...(detail === undefined ? {} : { detail }),
    ...(acceptance === undefined ? {} : { acceptance }),
    ...(paths === undefined ? {} : { paths }),
    ...(commands === undefined ? {} : { commands }),
    ...(origin === undefined ? {} : { origin }),
    ...(dedupeKey === undefined ? {} : { dedupeKey }),
    ...(closedAt === undefined ? {} : { closedAt }),
    ...(closedBy === undefined ? {} : { closedBy }),
    ...(note === undefined ? {} : { note }),
  }
}

/** A parsed object, or an empty one. */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

/**
 * Trimmed, length-capped text; undefined when nothing is left.
 * @param value - the candidate.
 * @param max - the cap in characters.
 * @returns the cleaned string, or undefined.
 */
function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text === '' ? undefined : text.slice(0, max)
}

/**
 * Newline-separated lines, each trimmed and capped; undefined when none survive.
 * @param value - an array of strings, or the newline-delimited string a tool takes.
 * @returns the cleaned lines, or undefined.
 */
export function cleanLines(value: unknown): string[] | undefined {
  const raw = typeof value === 'string' ? value.split(/\r?\n/) : Array.isArray(value) ? value : undefined
  if (raw === undefined) return undefined
  const lines = raw
    .filter((line): line is string => typeof line === 'string')
    .map((line) => line.trim().slice(0, MAX_LINE_LENGTH))
    .filter((line) => line !== '')
    .slice(0, MAX_LINES)
  return lines.length === 0 ? undefined : lines
}

/**
 * Where an item came from, with only the fields this build understands.
 * @param value - the candidate.
 * @returns the origin, or undefined.
 */
function cleanOrigin(value: unknown): BacklogOrigin | undefined {
  const raw = asRecord(value)
  const source = raw['source'] === 'tool' || raw['source'] === 'panel' || raw['source'] === 'api' ? raw['source'] : undefined
  if (source === undefined) return undefined
  const sessionId = cleanText(raw['sessionId'], 200)
  return { source, ...(sessionId === undefined ? {} : { sessionId }) }
}

/**
 * An ISO timestamp this build can print.
 * @param value - the candidate.
 * @returns the timestamp, or undefined.
 */
function cleanIso(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  return Number.isNaN(Date.parse(value)) ? undefined : value
}
