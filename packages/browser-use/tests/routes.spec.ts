/**
 * The mention route enumerates the user's open tabs, so the origin guard is the
 * only thing standing between a page on another site and that list. These are
 * the four cases `dsh-host-webserver` leaves to the route itself.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { MentionRegistry } from '../src/mention.ts'
import { MENTIONS_PATH } from '../src/protocol.ts'
import { isSameOrigin, registerRoutes } from '../src/routes.ts'

/**
 * Build the header view one request needs.
 * @param headers - the headers under test.
 * @returns the request-shaped value.
 */
function request(headers: Record<string, string>): IncomingMessage {
  return { headers } as unknown as IncomingMessage
}

describe('isSameOrigin', () => {
  it('accepts a request with no Origin at all', () => {
    expect(isSameOrigin(request({}))).toBe(true)
  })

  it('accepts the page this server sent', () => {
    expect(isSameOrigin(request({ origin: 'http://127.0.0.1:2350', host: '127.0.0.1:2350' }))).toBe(true)
  })

  it('refuses another site reaching through the user browser', () => {
    expect(isSameOrigin(request({
      'sec-fetch-site': 'cross-site',
      origin: 'https://evil.example',
      host: '127.0.0.1:2350',
    }))).toBe(false)
  })

  it('refuses a mismatched Origin even without a fetch hint', () => {
    expect(isSameOrigin(request({ origin: 'https://evil.example', host: '127.0.0.1:2350' }))).toBe(false)
  })

  it('refuses an unparseable Origin', () => {
    expect(isSameOrigin(request({ origin: 'not a url', host: '127.0.0.1:2350' }))).toBe(false)
  })
})

describe('the mention route', () => {
  it('refuses another site before asking a provider', async () => {
    let calls = 0
    const registry = new MentionRegistry()
    registry.register({
      id: 'tabs',
      label: 'Tabs',
      candidates: async () => {
        calls += 1
        return []
      },
    })
    let handler: ((req: IncomingMessage, res: ServerResponse) => void | Promise<void>) | undefined
    const ctx = {
      logger: { warn: () => undefined },
      inject: (_services: readonly string[], callback: (scope: unknown) => void): void => {
        callback({
          effect: (body: () => unknown) => body(),
          webServer: {
            register: (route: { handler: typeof handler }) => {
              handler = route.handler
              return () => undefined
            },
          },
        })
      },
    }
    registerRoutes(ctx as never, registry)
    if (handler === undefined) throw new Error('the mention route was not registered')

    let status = 0
    let body = ''
    const req = Object.assign(request({
      'sec-fetch-site': 'cross-site',
      origin: 'https://evil.example',
    }), { method: 'GET', url: MENTIONS_PATH })
    const res = {
      setHeader: () => res,
      writeHead: (next: number) => {
        status = next
        return res
      },
      end: (chunk?: string) => {
        body = chunk ?? ''
        return res
      },
    } as unknown as ServerResponse

    await handler(req, res)
    expect(status).toBe(403)
    expect(JSON.parse(body)).toEqual({ error: 'cross-origin request refused' })
    expect(calls).toBe(0)
  })
})
