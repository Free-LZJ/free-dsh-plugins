/**
 * 能力目录对浏览器暴露的 HTTP 面。
 *
 * 一条只读路由。`dsh-host-webserver` 自己不带中间件、body 解析与来源策略，
 * 所以 same-origin 守卫要在这里手写；方法也钉死——查目录不该写任何东西。
 *
 * @module @free-lzj/dsh-workbench/abilities/routes
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
// Type-only: the `ctx.webServer` service merge this route registers on.
import type {} from '@deepseek-ai/dsh-host-webserver'
import { buildCatalog } from './catalog/index.ts'
import type { ToolsLike } from './catalog/tools.ts'
import { CATALOG_PATH, type CatalogResult } from './protocol.ts'

/**
 * Whether a request came from the page this server sent, so a document on
 * another origin cannot enumerate the user's host services through their browser.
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
    // An unparseable Origin is not this server's own page.
    return false
  }
}

/**
 * Answer one request with a JSON document.
 * @param res - the response to write.
 * @param status - HTTP status.
 * @param body - the document.
 */
export function respond(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  })
  res.end(text)
}

/** 取宿主服务：可见性与可用性都靠它。 */
export type ServiceLookup = (name: string) => unknown

/**
 * Mount the catalog route.
 * @param ctx - the Host plugin context.
 * @param get - 取宿主服务；没有这个服务时返回 undefined。
 */
export function registerRoutes(ctx: Context, get: ServiceLookup): void {
  ctx.inject(['webServer'], (inner) => {
    inner.effect(() => inner.webServer.register({
      kind: 'exact',
      path: CATALOG_PATH,
      handler: (req, res) => handleCatalog(ctx, get, req, res),
    }), 'abilities.catalog-route')
  })
}

/**
 * 回答一次目录查询。
 * @param ctx - the Host plugin context, for logging.
 * @param get - 取宿主服务。
 * @param req - the incoming request.
 * @param res - the response to write.
 */
function handleCatalog(ctx: Context, get: ServiceLookup, req: IncomingMessage, res: ServerResponse): void {
  if (!isSameOrigin(req)) {
    respond(res, 403, { error: 'cross-origin request refused' })
    return
  }
  if (req.method !== 'GET') {
    res.setHeader('allow', 'GET')
    respond(res, 405, { error: 'method not allowed' })
    return
  }
  try {
    const catalog: CatalogResult = buildCatalog({ tools: get('tools') as ToolsLike | undefined, get })
    for (const failure of catalog.failures ?? []) ctx.logger.warn(`abilities: 目录有一层没读到：${failure}`)
    respond(res, 200, catalog)
  } catch (error: unknown) {
    // 目录本身炸了：这是实现错误，不是「没有能力」，要留日志。
    const message = error instanceof Error ? error.message : String(error)
    ctx.logger.warn(`abilities: 目录合成失败：${message}`)
    respond(res, 500, { error: message })
  }
}
