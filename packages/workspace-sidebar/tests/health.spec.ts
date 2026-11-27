/**
 * Host 半边的存活探针：「装上了没有」不该靠打开界面来回答。
 *
 * @module @free-dsh-plugins/workspace-sidebar/tests/health
 */

import { describe, expect, it } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { apply } from '../src/index.ts'
import { HEALTH_PATH } from '../src/protocol.ts'

/** 捕获注册路由的假 Host 上下文。 @returns 捕获到的注册表。 */
function fakeHost(): {
  ctx: never
  routes: { path: string; handler: (req: IncomingMessage, res: ServerResponse) => unknown }[]
} {
  const routes: { path: string; handler: (req: IncomingMessage, res: ServerResponse) => unknown }[] = []
  const ctx = {
    inject: (names: readonly string[], run: (inner: unknown) => void) => {
      expect(names).toEqual(['webServer'])
      run({
        effect: (fn: () => unknown) => {
          fn()
          return () => {}
        },
        webServer: {
          register: (route: { path: string; handler: (req: IncomingMessage, res: ServerResponse) => unknown }) => {
            routes.push(route)
            return () => {}
          },
        },
      })
    },
  }
  return { ctx: ctx as never, routes }
}

/** 一次假应答，记录状态码、头与应答体。 */
function fakeResponse(): {
  res: ServerResponse
  read: () => { status: number; headers: Record<string, string>; body: string }
} {
  const headers: Record<string, string> = {}
  let body = ''
  let status = 0
  const res = {
    setHeader: (name: string, value: string) => {
      headers[name.toLowerCase()] = value
    },
    get statusCode() {
      return status
    },
    set statusCode(value: number) {
      status = value
    },
    end: (chunk?: string) => {
      body = chunk ?? ''
    },
  }
  return { res: res as unknown as ServerResponse, read: () => ({ status, headers, body }) }
}

describe('存活探针', () => {
  it('GET 回 200 与插件 id', () => {
    const host = fakeHost()
    apply(host.ctx)
    expect(host.routes.map((route) => route.path)).toEqual([HEALTH_PATH])
    const answer = fakeResponse()
    host.routes[0]!.handler({ method: 'GET' } as IncomingMessage, answer.res)
    const { status, headers, body } = answer.read()
    expect(status).toBe(200)
    expect(headers['content-type']).toContain('application/json')
    expect(JSON.parse(body)).toEqual({ ok: true, id: 'workspace-sidebar' })
  })

  it('HEAD 也算活着，但不带应答体', () => {
    const host = fakeHost()
    apply(host.ctx)
    const answer = fakeResponse()
    host.routes[0]!.handler({ method: 'HEAD' } as IncomingMessage, answer.res)
    expect(answer.read().status).toBe(200)
  })

  it('别的动词一律 405，并说明允许什么', () => {
    const host = fakeHost()
    apply(host.ctx)
    const answer = fakeResponse()
    host.routes[0]!.handler({ method: 'POST' } as IncomingMessage, answer.res)
    const { status, headers } = answer.read()
    expect(status).toBe(405)
    expect(headers['allow']).toBe('GET, HEAD')
  })
})
