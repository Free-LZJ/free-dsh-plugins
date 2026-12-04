/**
 * Host-side HTTP guards shared by plugins that register routes beside the
 * harness API.
 *
 * The webserver adds no origin policy or body parser, so every route must make
 * the same decisions itself: who may read, who may mutate, how large a JSON
 * body may be, and how a JSON answer is written.
 *
 * @module @free-lzj/dsh-host-http
 */

import type { IncomingMessage, ServerResponse } from 'node:http'

/** What reading a bounded request body produced. */
export type BodyResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly status: number; readonly error: string }

/** Error text callers may override without changing the guard itself. */
export interface JsonBodyMessages {
  /** Answer when an empty body is rejected. */
  readonly empty?: string
  /** Answer when the body is not valid JSON. */
  readonly invalid?: string
  /** Answer when the body exceeds the byte cap. */
  readonly tooLarge?: string
  /** Prefix before an iterator failure's message. */
  readonly unreadablePrefix?: string
}

/** How one route reads its bounded JSON body. */
export interface JsonBodyOptions {
  /** Largest body accepted, in bytes. */
  readonly maxBytes: number
  /** Whether an empty body is `undefined` or a 400 refusal. */
  readonly empty?: 'undefined' | 'error'
  /** Whether an iterator failure is returned as a 400 or rethrown. */
  readonly onReadError?: 'result' | 'throw'
  /** Whether to drain the request after rejecting an oversized body. */
  readonly drainOnTooLarge?: boolean
  /** Package-specific wording for each refusal. */
  readonly messages?: JsonBodyMessages
}

/** How one JSON response is written. */
export interface JsonResponseOptions {
  /** Whether to write the body; a HEAD response sets this false. */
  readonly includeBody?: boolean
}

const DEFAULT_MESSAGES = {
  empty: 'request body must be JSON',
  invalid: 'request body must be JSON',
  tooLarge: 'request body too large',
  unreadablePrefix: 'unreadable request body: ',
} satisfies Required<JsonBodyMessages>

/**
 * Whether a request came from the page this server sent.
 *
 * A missing `Sec-Fetch-Site` is a local client or an older browser. A stated
 * `Origin` must still name the host the request was addressed to.
 * @param req - the incoming request.
 * @returns true when the request comes from this server's own page.
 */
export function isSameOrigin(req: IncomingMessage): boolean {
  const site = req.headers['sec-fetch-site']
  if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') return false
  const origin = req.headers.origin
  if (typeof origin !== 'string') return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

/**
 * Whether a mutating request carries the marks only the plugin's own page makes.
 * @param req - the incoming request.
 * @param mutationHeader - the lower-case header name for this plugin.
 * @returns true when the header is `1` and the content type declares JSON.
 */
export function isMutationRequest(req: IncomingMessage, mutationHeader: string): boolean {
  if (req.headers[mutationHeader] !== '1') return false
  const type = req.headers['content-type']
  return typeof type === 'string' && type.toLowerCase().startsWith('application/json')
}

/**
 * Read one JSON request body, bounded by a route-specific byte limit.
 * @param req - the incoming request.
 * @param options - the limit, empty-body policy, error policy and wording.
 * @returns the parsed value, or the status and message to answer with.
 */
export async function readJsonBody(req: IncomingMessage, options: JsonBodyOptions): Promise<BodyResult> {
  const messages = { ...DEFAULT_MESSAGES, ...options.messages }
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      size += buffer.byteLength
      if (size > options.maxBytes) {
        if (options.drainOnTooLarge === true) req.resume()
        return { ok: false, status: 413, error: messages.tooLarge }
      }
      chunks.push(buffer)
    }
  } catch (error: unknown) {
    if (options.onReadError === 'throw') throw error
    return { ok: false, status: 400, error: `${messages.unreadablePrefix}${describe(error)}` }
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  if (raw.trim().length === 0) {
    return options.empty === 'undefined'
      ? { ok: true, value: undefined }
      : { ok: false, status: 400, error: messages.empty }
  }
  try {
    return { ok: true, value: JSON.parse(raw) as unknown }
  } catch {
    return { ok: false, status: 400, error: messages.invalid }
  }
}

/**
 * Answer one request with a JSON body and no caching.
 * @param res - the response to own.
 * @param status - HTTP status to answer with.
 * @param payload - value to serialize.
 * @param options - whether to omit the body for a HEAD answer.
 */
export function respondJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  options: JsonResponseOptions = {},
): void {
  const body = JSON.stringify(payload)
  respondJsonText(res, status, body, options)
}

/**
 * Answer one request with an already-serialized JSON body and no caching.
 * @param res - the response to own.
 * @param status - HTTP status to answer with.
 * @param body - the serialized JSON document.
 * @param options - whether to omit the body for a HEAD answer.
 */
export function respondJsonText(
  res: ServerResponse,
  status: number,
  body: string,
  options: JsonResponseOptions = {},
): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(options.includeBody === false ? undefined : body)
}

/** Describe any thrown value for a response body. */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
