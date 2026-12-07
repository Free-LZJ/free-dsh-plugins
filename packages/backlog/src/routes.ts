/**
 * The HTTP surface the panel speaks to.
 *
 * `dsh-host-webserver` adds no middleware, body parsing or origin policy of its
 * own, so every guard is stated here: a read must come from the page this server
 * sent, and a write must additionally carry a header a cross-site form cannot
 * set. The same arrangement the workbench's own routes use — deliberately, so
 * the two plugins are audited the same way.
 *
 * @module @free-lzj/dsh-backlog/routes
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import {
  isMutationRequest as sharedMutationRequest,
  isSameOrigin,
  readJsonBody as readBoundedJsonBody,
  respondJson as respond,
} from '@free-lzj/dsh-host-http'
// Merges ctx.webServer into the Context interface.
import type {} from '@deepseek-ai/dsh-host-webserver'
import {
  BACKLOG_KINDS,
  DISPATCH_PATH,
  ITEM_PATH,
  MAX_BODY_BYTES,
  MAX_DISPATCH_LENGTH,
  MAX_LINE_LENGTH,
  MUTATION_HEADER,
  START_PATH,
  STATE_PATH,
  BacklogInputError,
  type BacklogAddInput,
  type BacklogCloseInput,
  type BacklogDocument,
  type BacklogEditInput,
  type BacklogKind,
} from './protocol.ts'
import { readerOrder, type BacklogHost } from './host.ts'
import { findItem } from './store.ts'
import { dispatchToSession, sessionInfos, startInNewSession } from './sessions.ts'

export { MUTATION_HEADER, MAX_BODY_BYTES }
export type { BodyResult } from '@free-lzj/dsh-host-http'
export { isSameOrigin, respond }

/**
 * Whether a mutating request carries the marks only this page makes.
 * @param req - the incoming request.
 * @returns true when the request may change the backlog.
 */
export function isMutationRequest(req: IncomingMessage): boolean {
  return sharedMutationRequest(req, MUTATION_HEADER)
}

/**
 * Read a bounded JSON body.
 * @param req - the incoming request.
 * @returns the parsed value, or the status and message to answer with.
 */
export function readJsonBody(req: IncomingMessage) {
  return readBoundedJsonBody(req, {
    maxBytes: MAX_BODY_BYTES,
    empty: 'undefined',
    onReadError: 'throw',
    messages: { invalid: 'body is not valid JSON' },
  })
}

/** One accepted item command, already validated. */
type ItemCommand =
  | { readonly ok: true; apply(host: BacklogHost): Promise<BacklogDocument> }
  | { readonly ok: false; readonly status: number; readonly error: string }

/**
 * Read a free-form string field.
 * @param body - the parsed body.
 * @param key - the field name.
 * @returns the string, or undefined when absent or not a string.
 */
function readString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key]
  return typeof value === 'string' ? value : undefined
}

/**
 * Read a field that may be a string or an array of strings.
 * @param body - the parsed body.
 * @param key - the field name.
 * @returns the lines, or undefined.
 */
function readLines(body: Record<string, unknown>, key: string): readonly string[] | undefined {
  const value = body[key]
  if (typeof value === 'string') return [value]
  if (Array.isArray(value) && value.every((entry) => typeof entry === 'string')) return value as string[]
  return undefined
}

/**
 * Validate one item payload.
 * @param value - the parsed JSON body.
 * @returns the command, or why it was refused.
 */
function readItemCommand(value: unknown): ItemCommand {
  const body = (value ?? {}) as Record<string, unknown>
  const id = typeof body.id === 'string' ? body.id : ''
  switch (body.op) {
    case 'add': {
      const title = readString(body, 'title')
      if (title === undefined || title.trim() === '') {
        return { ok: false, status: 400, error: 'add needs a non-empty title' }
      }
      const kind = body.kind
      if (kind !== undefined && !BACKLOG_KINDS.includes(kind as BacklogKind)) {
        return { ok: false, status: 400, error: `kind must be one of ${BACKLOG_KINDS.join(', ')}` }
      }
      const input: BacklogAddInput = {
        title,
        ...(kind === undefined ? {} : { kind: kind as BacklogKind }),
        ...(readString(body, 'detail') === undefined ? {} : { detail: readString(body, 'detail') as string }),
        ...(readString(body, 'acceptance') === undefined ? {} : { acceptance: readString(body, 'acceptance') as string }),
        ...(readLines(body, 'paths') === undefined ? {} : { paths: readLines(body, 'paths') as readonly string[] }),
        ...(readLines(body, 'commands') === undefined ? {} : { commands: readLines(body, 'commands') as readonly string[] }),
        ...(readString(body, 'dedupeKey') === undefined ? {} : { dedupeKey: readString(body, 'dedupeKey') as string }),
        origin: { source: 'panel' },
      }
      return {
        ok: true,
        apply: async (host) => (await host.add(input)).document,
      }
    }
    case 'close':
    case 'reopen':
    case 'update': {
      if (id === '') return { ok: false, status: 400, error: `${String(body.op)} needs an id` }
      if (body.op === 'close') {
        const outcome = body.outcome
        if (outcome !== 'done' && outcome !== 'dropped') {
          return { ok: false, status: 400, error: 'close needs outcome done or dropped' }
        }
        const input: BacklogCloseInput = {
          outcome,
          by: 'user',
          ...(readString(body, 'note') === undefined ? {} : { note: readString(body, 'note') as string }),
        }
        return {
          ok: true,
          apply: async (host) => {
            const result = await host.close(id, input)
            if (result === undefined) throw new BacklogInputError(`找不到 #${id}`)
            return result.document
          },
        }
      }
      if (body.op === 'reopen') {
        return {
          ok: true,
          apply: async (host) => {
            const result = await host.reopen(id)
            if (result === undefined) throw new BacklogInputError(`找不到 #${id}`)
            return result.document
          },
        }
      }
      const input: BacklogEditInput = {
        ...(readString(body, 'title') === undefined ? {} : { title: readString(body, 'title') as string }),
        ...(readString(body, 'detail') === undefined ? {} : { detail: readString(body, 'detail') as string }),
        ...(readString(body, 'acceptance') === undefined ? {} : { acceptance: readString(body, 'acceptance') as string }),
      }
      if (Object.keys(input).length === 0) {
        return { ok: false, status: 400, error: 'update needs at least one field' }
      }
      return {
        ok: true,
        apply: async (host) => {
          const result = await host.update(id, input)
          if (result === undefined) throw new BacklogInputError(`找不到 #${id}`)
          return result.document
        },
      }
    }
    default:
      return { ok: false, status: 400, error: 'op must be add, close, reopen or update' }
  }
}

/**
 * The session ids the open items came from, without repeats.
 * @param document - the sorted backlog.
 * @returns the ids the panel needs described.
 */
function openSessionIds(document: BacklogDocument): readonly string[] {
  const ids: string[] = []
  for (const item of document.items) {
    if (item.status !== 'open') continue
    const sessionId = item.origin?.sessionId
    if (typeof sessionId === 'string' && sessionId !== '' && !ids.includes(sessionId)) ids.push(sessionId)
  }
  return ids
}

/**
 * Mount the routes the panel needs.
 * @param ctx - the Host plugin context.
 * @param host - the live backlog.
 */
export function registerRoutes(ctx: Context, host: BacklogHost): void {
  ctx.inject(['webServer'], (inner) => {
    /**
     * Wrap a handler so a rejection answers instead of escaping into the server.
     * @param handler - the route body.
     * @param what - the operation named in logs.
     * @returns the guarded handler.
     */
    const guard = (
      handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
      what: string,
    ): ((req: IncomingMessage, res: ServerResponse) => Promise<void>) => {
      return async (req, res) => {
        if (!isSameOrigin(req)) {
          respond(res, 403, { error: 'cross-origin request refused' })
          return
        }
        try {
          await handler(req, res)
        } catch (error: unknown) {
          ctx.logger.warn(`backlog: ${what} failed: ${describe(error)}`)
          if (res.headersSent) {
            res.destroy()
            return
          }
          respond(res, 500, { error: `${what} failed` })
        }
      }
    }

    inner.effect(
      () => inner.webServer.register({
        kind: 'exact',
        path: STATE_PATH,
        handler: guard(async (req, res) => {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.setHeader('allow', 'GET, HEAD')
            respond(res, 405, { error: 'method not allowed' })
            return
          }
          // Sorted: the panel renders what the Host decided the order is, so a
          // refresh and a live poll never disagree.
          const document = await host.sorted()
          // Source sessions are read live and only for open items: a closed item
          // no longer needs to be handed back to the session that raised it, and
          // finished sessions are usually gone from memory by then.
          respond(res, 200, { ...document, sessions: await sessionInfos(ctx, openSessionIds(document)) })
        }, 'reading the backlog'),
      }),
      'backlog: state route',
    )

    inner.effect(
      () => inner.webServer.register({
        kind: 'exact',
        path: ITEM_PATH,
        handler: guard(async (req, res) => {
          if (req.method !== 'POST') {
            res.setHeader('allow', 'POST')
            respond(res, 405, { error: 'method not allowed' })
            return
          }
          if (!isMutationRequest(req)) {
            respond(res, 403, { error: `a mutating request needs ${MUTATION_HEADER}: 1 and a JSON content type` })
            return
          }
          const body = await readJsonBody(req)
          if (!body.ok) {
            respond(res, body.status, { error: body.error })
            return
          }
          const command = readItemCommand(body.value)
          if (!command.ok) {
            respond(res, command.status, { error: command.error })
            return
          }
          try {
            // The same exit as the poll: the panel paints this answer before it
            // polls again, so a different order here is a visible re-sort.
            respond(res, 200, { document: readerOrder(await command.apply(host)) })
          } catch (error: unknown) {
            // A missing id is the one expected refusal; anything else is a bug and
            // goes up to the guard, which answers 500 and logs it.
            if (error instanceof BacklogInputError) {
              respond(res, 404, { error: error.message })
              return
            }
            throw error
          }
        }, 'changing the backlog'),
      }),
      'backlog: item route',
    )

    inner.effect(
      () => inner.webServer.register({
        kind: 'exact',
        path: DISPATCH_PATH,
        handler: guard(async (req, res) => {
          if (req.method !== 'POST') {
            res.setHeader('allow', 'POST')
            respond(res, 405, { error: 'method not allowed' })
            return
          }
          if (!isMutationRequest(req)) {
            respond(res, 403, { error: `a mutating request needs ${MUTATION_HEADER}: 1 and a JSON content type` })
            return
          }
          const body = await readJsonBody(req)
          if (!body.ok) {
            respond(res, body.status, { error: body.error })
            return
          }
          const payload = (body.value ?? {}) as Record<string, unknown>
          const id = typeof payload.id === 'string' ? payload.id.trim() : ''
          const message = typeof payload.message === 'string' ? payload.message.trim() : ''
          if (id === '') {
            respond(res, 400, { error: 'dispatch needs an id' })
            return
          }
          if (message === '') {
            respond(res, 400, { error: 'dispatch needs a non-empty message' })
            return
          }
          if (message.length > MAX_DISPATCH_LENGTH) {
            respond(res, 400, { error: `dispatch message is longer than ${MAX_DISPATCH_LENGTH} characters` })
            return
          }
          const item = findItem(await host.sorted(), id)
          if (item === undefined) {
            respond(res, 404, { error: `找不到 #${id}` })
            return
          }
          const sessionId = item.origin?.sessionId
          if (sessionId === undefined || sessionId === '') {
            respond(res, 409, { error: '这条没有来源会话，无法投递' })
            return
          }
          try {
            await dispatchToSession(ctx, sessionId, message)
          } catch (error: unknown) {
            // Every refusal here is about the session, not about this server:
            // it is a readable 502 rather than the guard's generic 500.
            if (error instanceof BacklogInputError) {
              respond(res, 502, { error: error.message })
              return
            }
            throw error
          }
          respond(res, 200, { ok: true, sessionId })
        }, 'dispatching a backlog item'),
      }),
      'backlog: dispatch route',
    )

    inner.effect(
      () => inner.webServer.register({
        kind: 'exact',
        path: START_PATH,
        handler: guard(async (req, res) => {
          if (req.method !== 'POST') {
            res.setHeader('allow', 'POST')
            respond(res, 405, { error: 'method not allowed' })
            return
          }
          if (!isMutationRequest(req)) {
            respond(res, 403, { error: `a mutating request needs ${MUTATION_HEADER}: 1 and a JSON content type` })
            return
          }
          const body = await readJsonBody(req)
          if (!body.ok) {
            respond(res, body.status, { error: body.error })
            return
          }
          const payload = (body.value ?? {}) as Record<string, unknown>
          const id = typeof payload.id === 'string' ? payload.id.trim() : ''
          const message = typeof payload.message === 'string' ? payload.message.trim() : ''
          const cwd = typeof payload.cwd === 'string' ? payload.cwd.trim() : ''
          if (id === '') {
            respond(res, 400, { error: 'start needs an id' })
            return
          }
          if (message === '') {
            respond(res, 400, { error: 'start needs a non-empty message' })
            return
          }
          if (message.length > MAX_DISPATCH_LENGTH) {
            respond(res, 400, { error: `start message is longer than ${MAX_DISPATCH_LENGTH} characters` })
            return
          }
          // 宿主不替人猜目录：新会话落在一个必须已经存在的绝对路径上。
          if (cwd === '') {
            respond(res, 400, { error: 'start needs a cwd' })
            return
          }
          if (cwd.length > MAX_LINE_LENGTH) {
            respond(res, 400, { error: `cwd is longer than ${MAX_LINE_LENGTH} characters` })
            return
          }
          if (!isAbsolute(cwd)) {
            respond(res, 400, { error: `cwd must be an absolute path: ${cwd}` })
            return
          }
          const item = findItem(await host.sorted(), id)
          if (item === undefined) {
            respond(res, 404, { error: `找不到 #${id}` })
            return
          }
          try {
            const sessionId = await startInNewSession(ctx, cwd, item.title, message)
            respond(res, 200, { ok: true, sessionId })
          } catch (error: unknown) {
            if (error instanceof BacklogInputError) {
              respond(res, 502, { error: error.message })
              return
            }
            throw error
          }
        }, 'starting a backlog item in a new session'),
      }),
      'backlog: start route',
    )
  })
}

/**
 * A sentence for a log line.
 * @param error - whatever was thrown.
 * @returns its message.
 */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
