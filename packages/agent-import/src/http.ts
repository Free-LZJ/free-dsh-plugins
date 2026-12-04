/**
 * This plugin's binding to the shared Host HTTP guards.
 *
 * The header, body cap and route semantics stay owned here; the same-origin,
 * mutation, body-reading and JSON-response mechanics live in
 * `@free-lzj/dsh-host-http`.
 *
 * @module @deepseek-ai/dsh-agent-import/http
 */

import type { IncomingMessage } from 'node:http'
import {
  isMutationRequest as sharedMutationRequest,
  readJsonBody as readBoundedJsonBody,
  respondJson,
} from '@free-lzj/dsh-host-http'

export type { BodyResult } from '@free-lzj/dsh-host-http'
export { isSameOrigin } from '@free-lzj/dsh-host-http'
export { respondJson as respond } from '@free-lzj/dsh-host-http'

/** Header a mutating request must carry, together with a JSON content type. */
export const MUTATION_HEADER = 'x-dsh-agent-import'

/** Largest request body a route reads; every payload here is a name or two. */
export const MAX_BODY_BYTES = 64 * 1024

/**
 * Whether a mutating request carries the marks only this page makes.
 * @param req - the incoming request.
 * @returns true when the request may change what is installed.
 */
export function isMutationRequest(req: IncomingMessage): boolean {
  return sharedMutationRequest(req, MUTATION_HEADER)
}

/**
 * Read one JSON request body, bounded.
 * @param req - the incoming request.
 * @returns the parsed value, or the status and message to answer with.
 */
export function readJsonBody(req: IncomingMessage) {
  return readBoundedJsonBody(req, { maxBytes: MAX_BODY_BYTES })
}

/** Keep this module's response helper name discoverable beside its peers. */
export { respondJson }
