/**
 * The live backlog: one document in memory, one write at a time on disk.
 *
 * The Host half owns the only writer. Tools, routes and the panel all read the
 * same in-memory snapshot, so a page that just wrote something sees its own
 * change immediately instead of waiting for the next poll.
 *
 * Every edit runs inside one queue, not just the write. Editing against the
 * snapshot `add` was called with would let two overlapping calls (a tool and a
 * click a second apart) each answer a document that does not contain the other —
 * the last write would quietly drop one of them. So the queue wraps "read the
 * current document, compute the next one, write it", and the in-memory snapshot
 * moves only after the file landed.
 *
 * @module @free-lzj/dsh-backlog/host
 */

import {
  addItem,
  closeItem,
  emptyDocument,
  readDocument,
  reopenItem,
  sortItems,
  updateItem,
  writeDocument,
  type AddResult,
  type EditResult,
} from './store.ts'
import {
  type BacklogAddInput,
  type BacklogCloseInput,
  type BacklogDocument,
  type BacklogEditInput,
} from './protocol.ts'

/** What one queued edit produced: the answer, and the document to persist (if any). */
interface Transaction<T> {
  readonly value: T
  /** Omitted when nothing changed on disk (a duplicate, or an unknown id). */
  readonly next?: BacklogDocument
}

/**
 * The order every reader sees.
 *
 * The panel paints a write's answer as-is and replaces it with the next poll, so
 * the two must be the same order: if the write answered the stored order and the
 * poll the reader's, rows visibly jump every time something changes.
 * @param document - the stored document.
 * @returns the document in reading order.
 */
export function readerOrder(document: BacklogDocument): BacklogDocument {
  return { version: document.version, items: sortItems(document.items) }
}

/** The backlog service every entry point of this plugin talks to. */
export class BacklogHost {
  private document: BacklogDocument = emptyDocument()
  private readonly ready: Promise<void>
  /** Edits are serialized: two overlapping files would let the older one win. */
  private queue: Promise<void> = Promise.resolve()

  /**
   * @param home - the harness home directory (`$DSH_HOME`).
   */
  constructor(private readonly home: string) {
    this.ready = this.load()
  }

  /**
   * Resolve once the document has been read from disk.
   * @returns a promise that settles when loading is done.
   */
  async loaded(): Promise<void> {
    await this.ready
  }

  /**
   * The current document, ready to answer a request.
   * @returns the whole backlog.
   */
  async state(): Promise<BacklogDocument> {
    await this.ready
    return this.document
  }

  /**
   * The reader's order: open first (oldest first), then finished (newest first).
   * @returns the sorted items of the current document.
   */
  async sorted(): Promise<BacklogDocument> {
    return readerOrder(await this.state())
  }

  /**
   * Record one item (or answer with the open one an identical dedupe key names).
   * @param input - what to record.
   * @returns the result, including whether a duplicate was found.
   */
  async add(input: BacklogAddInput): Promise<AddResult> {
    return this.lock(() => {
      const result = addItem(this.document, input)
      return result.duplicate ? { value: result } : { value: result, next: result.document }
    })
  }

  /**
   * Close one item.
   * @param reference - full id or its unique prefix.
   * @param input - outcome, who, and why.
   * @returns the edit result, or undefined when nothing matches.
   */
  async close(reference: string, input: BacklogCloseInput): Promise<EditResult | undefined> {
    return this.lock(() => {
      const result = closeItem(this.document, reference, input)
      return result === undefined ? { value: undefined } : { value: result, next: result.document }
    })
  }

  /**
   * Put a closed item back into the open list.
   * @param reference - full id or its unique prefix.
   * @returns the edit result, or undefined when nothing matches.
   */
  async reopen(reference: string): Promise<EditResult | undefined> {
    return this.lock(() => {
      const result = reopenItem(this.document, reference)
      return result === undefined ? { value: undefined } : { value: result, next: result.document }
    })
  }

  /**
   * Edit one item's text.
   * @param reference - full id or its unique prefix.
   * @param input - the fields to replace.
   * @returns the edit result, or undefined when nothing matches.
   */
  async update(reference: string, input: BacklogEditInput): Promise<EditResult | undefined> {
    return this.lock(() => {
      const result = updateItem(this.document, reference, input)
      return result === undefined ? { value: undefined } : { value: result, next: result.document }
    })
  }

  /**
   * Read the document once.
   * @returns a promise that settles after the file has been read.
   */
  private async load(): Promise<void> {
    this.document = await readDocument(this.home)
  }

  /**
   * Run one edit against the newest document, after every edit before it.
   *
   * The compute callback runs *inside* the queue on purpose: it must see the
   * document the previous edit produced, not the one this call captured.
   * @param compute - reads the current document and says what to persist.
   * @returns the answer it produced.
   */
  private async lock<T>(compute: () => Transaction<T>): Promise<T> {
    await this.ready
    const run = this.queue.then(async () => {
      const outcome = compute()
      if (outcome.next === undefined) return outcome.value
      await writeDocument(this.home, outcome.next)
      this.document = outcome.next
      return outcome.value
    })
    // Keep the queue alive after a failed write; the caller still sees the throw.
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }
}
