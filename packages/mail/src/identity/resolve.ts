/**
 * Turning an identity into a place, and reading the message once it is located.
 *
 * Two lookups live here and they answer different questions. `locate` answers
 * "where is this message now" for an action that needs a coordinate; `read`
 * answers "give me the body" and has to survive the message moving between the
 * two commands. Both are written against `MailConnection`, so neither knows how
 * IMAP is spoken, and both keep the identity store as the fast path: a scan has
 * already recorded every message it saw, so the common case costs one SEARCH.
 *
 * The one rule that shapes the code: an empty answer and an unanswered question
 * are different. "Searched every folder and found nothing" is `gone`; "could
 * not ask" is `unreachable`. Collapsing the two is what made the old code tell
 * the user a moved message had been deleted.
 *
 * @module @free-lzj/dsh-mail/identity/resolve
 */

import type { MailDetail, MailIdentity, MailLocator, MailRead, MailResolution } from '../types.ts'
import type { MailConnection } from '../imap.ts'
import type { IdentityStore } from './store.ts'

/** What the resolver needs: the ledger, and a way to reach an account. */
export interface ResolverOptions {
  readonly identities: IdentityStore
  readonly connectionOf: (accountId: string) => MailConnection | undefined
  readonly log?: (line: string) => void
}

export interface Resolver {
  locate(identity: MailIdentity): Promise<MailResolution>
  read(identity: MailIdentity): Promise<MailRead>
}

/** Why an account cannot be reached at all; the panel shows this verbatim. */
const OFFLINE = '这个账号当前没有连接'

export function createResolver(options: ResolverOptions): Resolver {
  const { identities, connectionOf } = options
  const log = options.log ?? ((): void => {})

  const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
  const unreachable = (reason: string): MailResolution => ({ state: 'unreachable', reason })
  const samePlace = (left: MailLocator, right: MailLocator): boolean => left.folder === right.folder && left.uid === right.uid

  /**
   * Which of several hits is the message the caller means.
   *
   * The same message can sit in more than one folder (a label beside an
   * archive), so the previous folder wins when it is among the hits: that is
   * the same mail in the same place, not a second copy.
   */
  const pick = (hits: readonly MailLocator[], previous: MailLocator | undefined): MailLocator | undefined => {
    if (previous !== undefined) {
      const stayed = hits.find(hit => hit.folder === previous.folder)
      if (stayed !== undefined) return stayed
    }
    return hits[0]
  }

  /** Look the Message-ID up in every folder and record where it is. */
  const search = async (
    identity: MailIdentity,
    connection: MailConnection,
    previous: MailLocator | undefined,
  ): Promise<MailResolution> => {
    let hits: readonly MailLocator[]
    try {
      hits = await connection.searchByMessageId(identity.value)
    } catch (error: unknown) {
      return unreachable(reasonOf(error))
    }
    const locator = pick(hits, previous)
    if (locator === undefined) {
      await identities.markGone(identity)
      log(`mail: ${identity.accountId} ${identity.value} is in no folder`)
      return { state: 'gone', reason: 'deleted' }
    }
    await identities.remember(identity, locator, 'search')
    return previous !== undefined && !samePlace(previous, locator)
      ? { state: 'moved', via: 'search', previous, locator }
      : { state: 'found', via: 'search', locator }
  }

  const locate = async (identity: MailIdentity): Promise<MailResolution> => {
    const connection = connectionOf(identity.accountId)
    if (connection === undefined) return unreachable(OFFLINE)
    const record = await identities.locate(identity)
    const cached = record !== undefined && record.state === 'present' ? record.locator : undefined
    if (record !== undefined && record.state === 'present' && cached !== undefined) {
      let alive: number[] | undefined
      try {
        alive = await connection.uidsAlive(cached.folder, [cached.uid])
      } catch (error: unknown) {
        return unreachable(reasonOf(error))
      }
      // A server that will not answer a SEARCH is not evidence of a move:
      // report the cached place, and let a failing fetch retry the lookup.
      if (alive === undefined || alive.length === 1) {
        return { state: 'found', via: record.via, locator: cached }
      }
    }
    // A weak identity is a hash of header fields; nothing on the server can be
    // asked for it, so once the recorded place is gone the message is lost.
    if (identity.kind === 'weak') {
      await identities.markGone(identity)
      return { state: 'gone', reason: 'weak' }
    }
    return search(identity, connection, cached)
  }

  const fetchAt = async (connection: MailConnection, locator: MailLocator): Promise<MailDetail | undefined> => {
    try {
      return await connection.fetchDetail(locator.folder, locator.uid)
    } catch (error: unknown) {
      throw new Error(reasonOf(error))
    }
  }

  /** The same answer as {@link unreachable}, in the shape `read` promises. */
  const readUnreachable = (reason: string): MailRead => ({ state: 'unreachable', reason })

  const read = async (identity: MailIdentity): Promise<MailRead> => {
    const located = await locate(identity)
    if (located.state === 'unreachable') return located
    if (located.state === 'gone') return located
    const connection = connectionOf(identity.accountId)
    if (connection === undefined) return readUnreachable(OFFLINE)
    let detail: MailDetail | undefined
    try {
      detail = await fetchAt(connection, located.locator)
    } catch (error: unknown) {
      return readUnreachable(reasonOf(error))
    }
    if (detail !== undefined) return { ...located, detail }
    // The place was verified one command ago, so a fetch that finds nothing
    // means the message moved in between: look once more before saying so.
    if (identity.kind === 'weak') return { state: 'gone', reason: 'weak' }
    const again = await search(identity, connection, located.locator)
    if (again.state === 'unreachable' || again.state === 'gone') return again
    try {
      detail = await fetchAt(connection, again.locator)
    } catch (error: unknown) {
      return readUnreachable(reasonOf(error))
    }
    if (detail === undefined) {
      await identities.markGone(identity)
      return { state: 'gone', reason: 'deleted' }
    }
    return { ...again, detail }
  }

  return { locate, read }
}
