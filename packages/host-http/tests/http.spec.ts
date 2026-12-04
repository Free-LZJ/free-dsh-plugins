/**
 * The safety decisions every Host route shares.
 *
 * @module @free-lzj/dsh-host-http/tests/http
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { isMutationRequest, isSameOrigin, readJsonBody, respondJson, respondJsonText } from '../src/index.ts'

/** A request stub shaped only like the fields these helpers read. */
function request(options: {
  headers?: Record<string, string>
  body?: string
  fail?: Error
  resumed?: { count: number }
} = {}): IncomingMessage {
  const chunks = options.body === undefined ? [] : [Buffer.from(options.body)]
  return {
    headers: options.headers ?? {},
    resume(): void {
      if (options.resumed !== undefined) options.resumed.count += 1
    },
    async *[Symbol.asyncIterator](): AsyncGenerator<Buffer> {
      if (options.fail !== undefined) throw options.fail
      for (const chunk of chunks) yield chunk
    },
  } as unknown as IncomingMessage
}

/** A response stub that records the answer. */
function response(): {
  res: ServerResponse
  answer: () => { status: number; headers: Record<string, unknown>; body: string | undefined }
} {
  let status = 0
  let headers: Record<string, unknown> = {}
  let body: string | undefined
  const res = {
    writeHead(next: number, nextHeaders: Record<string, unknown>): void {
      status = next
      headers = nextHeaders
    },
    end(next?: string): void {
      body = next
    },
  } as unknown as ServerResponse
  return { res, answer: () => ({ status, headers, body }) }
}

describe('isSameOrigin', () => {
  it('accepts a direct or same-origin request', () => {
    expect(isSameOrigin(request())).toBe(true)
    expect(isSameOrigin(request({ headers: { 'sec-fetch-site': 'none' } }))).toBe(true)
    expect(isSameOrigin(request({
      headers: { 'sec-fetch-site': 'same-origin', origin: 'http://127.0.0.1:3080', host: '127.0.0.1:3080' },
    }))).toBe(true)
  })

  it('refuses a cross-site hint, a mismatched origin and an invalid origin', () => {
    expect(isSameOrigin(request({ headers: { 'sec-fetch-site': 'cross-site' } }))).toBe(false)
    expect(isSameOrigin(request({ headers: { origin: 'https://evil.example', host: '127.0.0.1:3080' } }))).toBe(false)
    expect(isSameOrigin(request({ headers: { origin: 'not a url', host: '127.0.0.1:3080' } }))).toBe(false)
  })
})

describe('isMutationRequest', () => {
  it('requires both the plugin header and a JSON content type', () => {
    expect(isMutationRequest(request({ headers: { 'x-dsh-example': '1', 'content-type': 'application/json' } }), 'x-dsh-example')).toBe(true)
    expect(isMutationRequest(request({ headers: { 'x-dsh-example': '1', 'content-type': 'application/json; charset=utf-8' } }), 'x-dsh-example')).toBe(true)
    expect(isMutationRequest(request({ headers: { 'content-type': 'application/json' } }), 'x-dsh-example')).toBe(false)
    expect(isMutationRequest(request({ headers: { 'x-dsh-example': '1' } }), 'x-dsh-example')).toBe(false)
    expect(isMutationRequest(request({ headers: { 'x-dsh-example': '1', 'content-type': 'text/plain' } }), 'x-dsh-example')).toBe(false)
  })
})

describe('readJsonBody', () => {
  it('parses one JSON object within the cap', async () => {
    await expect(readJsonBody(request({ body: '{"a":1}' }), { maxBytes: 64 }))
      .resolves.toEqual({ ok: true, value: { a: 1 } })
  })

  it('keeps the empty-body policies explicit', async () => {
    await expect(readJsonBody(request(), { maxBytes: 64 }))
      .resolves.toEqual({ ok: false, status: 400, error: 'request body must be JSON' })
    await expect(readJsonBody(request(), { maxBytes: 64, empty: 'undefined' }))
      .resolves.toEqual({ ok: true, value: undefined })
  })

  it('reports malformed JSON with route-specific wording', async () => {
    await expect(readJsonBody(request({ body: 'not json' }), {
      maxBytes: 64,
      messages: { invalid: 'body is not valid JSON' },
    })).resolves.toEqual({ ok: false, status: 400, error: 'body is not valid JSON' })
  })

  it('stops at the byte limit and drains only when asked', async () => {
    const drained = { count: 0 }
    await expect(readJsonBody(request({ body: '12345', resumed: drained }), {
      maxBytes: 4,
      drainOnTooLarge: true,
    })).resolves.toEqual({ ok: false, status: 413, error: 'request body too large' })
    expect(drained.count).toBe(1)
  })

  it('returns or rethrows an iterator failure according to the route policy', async () => {
    const failure = new Error('socket gone')
    await expect(readJsonBody(request({ fail: failure }), { maxBytes: 64 }))
      .resolves.toEqual({ ok: false, status: 400, error: 'unreadable request body: socket gone' })
    await expect(readJsonBody(request({ fail: failure }), { maxBytes: 64, onReadError: 'throw' }))
      .rejects.toBe(failure)
  })
})

describe('respondJson', () => {
  it('writes a no-store JSON answer with its length', () => {
    const { res, answer } = response()
    respondJson(res, 201, { ok: true })
    expect(answer()).toMatchObject({
      status: 201,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength('{"ok":true}'),
      },
      body: '{"ok":true}',
    })
  })

  it('can keep the headers and omit the body of a HEAD answer', () => {
    const { res, answer } = response()
    respondJson(res, 200, { ok: true }, { includeBody: false })
    const value = answer()
    expect(value.status).toBe(200)
    expect(value.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(value.body).toBeUndefined()
  })

  it('can send text a caller serialized beside its own fallback', () => {
    const { res, answer } = response()
    respondJsonText(res, 500, '{"code":"unserializable"}')
    expect(answer()).toMatchObject({
      status: 500,
      body: '{"code":"unserializable"}',
      headers: { 'content-type': 'application/json; charset=utf-8' },
    })
  })
})
