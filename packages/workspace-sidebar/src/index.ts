/**
 * The sidebar replacement — Host half.
 *
 * The work happens in the browser half: the shipped `sidebar.workspaces` cell is
 * shadowed by a component that can filter its own data, which is the only way a
 * plugin can keep sessions out of the list (the shipped browser receives its
 * sessions through renderer-global hooks, so it cannot be wrapped).
 *
 * This half exists for two reasons, both about being a well-behaved bundle:
 *
 * - a `dsh.bundle` row mounts a Host plugin, and a package without one cannot be
 *   installed as a bundle;
 * - one route gives the install a liveness probe, so "is it mounted?" is
 *   answerable without opening the GUI.
 *
 * @module @free-lzj/dsh-workspace-sidebar
 */

import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
// Merges ctx.webServer into the Context interface.
import type {} from '@deepseek-ai/dsh-host-webserver'
import { HEALTH_PATH, NS, type HealthResult } from './protocol.ts'

export { NS, ROUTE_PREFIX } from './protocol.ts'
export type { HealthResult, SidebarVisibility } from './protocol.ts'

/**
 * Mount the Host half.
 * @param ctx - the Host plugin context.
 */
export function apply(ctx: Context): void {
  ctx.inject(['webServer'], (inner) => {
    inner.effect(() => inner.webServer.register({
      kind: 'exact',
      path: HEALTH_PATH,
      handler: (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.setHeader('allow', 'GET, HEAD')
          res.statusCode = 405
          res.setHeader('content-type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ error: 'method not allowed' }))
          return
        }
        const body: HealthResult = { ok: true, id: NS }
        res.statusCode = 200
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.setHeader('cache-control', 'no-store')
        res.end(JSON.stringify(body))
      },
    }), 'workspace-sidebar: health route')
  })
}
