/**
 * The HTTP surface the browser's `@` menu reads.
 *
 * One read-only route. `dsh-host-webserver` adds no middleware, body parsing or
 * origin policy of its own, so the same-origin guard is stated here by hand, and
 * the method is pinned: a menu lookup has no business writing anything.
 *
 * @module @free-lzj/dsh-browser-use/routes
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { isSameOrigin, respondJson as respond } from '@free-lzj/dsh-host-http'
// Type-only: the `ctx.webServer` service merge this route registers on.
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { MentionRegistry } from './mention.ts'
import { MENTIONS_PATH, type FailureResult, type MentionsResult } from './protocol.ts'

export { isSameOrigin, respond }

/**
 * Mount the mention route.
 * @param ctx - the Host plugin context.
 * @param registry - providers to collect from.
 */
export function registerRoutes(ctx: Context, registry: MentionRegistry): void {
  ctx.inject(['webServer'], (inner) => {
    inner.effect(() => inner.webServer.register({
      kind: 'exact',
      path: MENTIONS_PATH,
      handler: (req, res) => handleMentions(ctx, registry, req, res),
    }), 'browser-use.mentions-route')
  })
}

/**
 * Answer one candidate request.
 * @param ctx - the Host plugin context, for logging.
 * @param registry - providers to collect from.
 * @param req - the incoming request.
 * @param res - the response to write.
 */
async function handleMentions(
  ctx: Context,
  registry: MentionRegistry,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!isSameOrigin(req)) {
    respond(res, 403, { error: 'cross-origin request refused' } satisfies FailureResult)
    return
  }
  if (req.method !== 'GET') {
    res.setHeader('allow', 'GET')
    respond(res, 405, { error: 'method not allowed' } satisfies FailureResult)
    return
  }
  const query = new URL(req.url ?? '/', 'http://localhost').searchParams.get('q') ?? ''
  // The menu keeps typing while this is in flight; a superseded lookup should
  // stop its own browser work rather than finish into a discarded answer.
  const abort = new AbortController()
  res.on('close', () => { abort.abort() })
  try {
    const collected = await registry.collect(query, abort.signal)
    for (const failure of collected.failures) ctx.logger.warn(`browser-use: provider failed: ${failure}`)
    if (abort.signal.aborted) return
    respond(res, 200, {
      groups: collected.groups,
      // An empty menu is indistinguishable from a broken `bsk` without this,
      // and the menu is the only surface where the person would notice.
      ...collected.failures.length === 0 ? {} : { failures: collected.failures },
    } satisfies MentionsResult)
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    ctx.logger.warn(`browser-use: mention lookup failed: ${message}`)
    respond(res, 400, { error: message } satisfies FailureResult)
  }
}
