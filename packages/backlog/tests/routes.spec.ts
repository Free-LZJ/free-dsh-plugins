/**
 * The HTTP surface the panel speaks to, driven handler by handler.
 *
 * `dsh-host-webserver` adds no middleware, body parsing or origin policy, so
 * this module owns all three decisions — and these tests check exactly those:
 * who may read, who may write, and what a body may contain.
 *
 * @module @free-lzj/dsh-backlog/tests/routes
 */

import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable, Writable } from 'node:stream'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BacklogHost } from '../src/host.ts'
import {
  ITEM_PATH,
  MAX_BODY_BYTES,
  MUTATION_HEADER,
  STATE_PATH,
  type BacklogDocument,
} from '../src/protocol.ts'
import { registerRoutes } from '../src/routes.ts'

type Handler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>

/** A response that records status, headers, and everything written. */
class RecordedResponse extends Writable {
  status = 0
  headers: Record<string, string> = {}
  headersSent = false
  private readonly chunks: Buffer[] = []

  setHeader(name: string, value: unknown): void {
    this.headers[name.toLowerCase()] = String(value)
  }

  writeHead(status: number, headers?: Record<string, unknown>): void {
    this.status = status
    this.headersSent = true
    for (const [name, value] of Object.entries(headers ?? {})) this.headers[name.toLowerCase()] = String(value)
  }

  override _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    callback()
  }

  get text(): string {
    return Buffer.concat(this.chunks).toString('utf8')
  }

  get json(): unknown {
    return JSON.parse(this.text)
  }
}

/** A request that streams the given body with the headers a browser would send. */
function request(options: {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
}): IncomingMessage {
  const stream = Readable.from(options.body === undefined ? [] : [Buffer.from(options.body)])
  return Object.assign(stream, {
    method: options.method ?? 'GET',
    url: options.url,
    headers: { host: '127.0.0.1:10928', ...options.headers },
  }) as unknown as IncomingMessage
}

let home = ''

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'dsh-backlog-routes-'))
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

/** What one bench recorded. */
interface Bench {
  call(path: string, req: IncomingMessage): Promise<RecordedResponse>
  host: BacklogHost
  warnings: string[]
}

/**
 * Mount the routes on a stand-in context, keeping the handlers.
 * @param host - the backlog to serve, default a fresh one in the temp home.
 * @returns how to drive one request.
 */
function bench(host = new BacklogHost(home)): Bench {
  const routes = new Map<string, Handler>()
  const warnings: string[] = []
  const inner = {
    effect: (body: () => unknown) => body(),
    webServer: {
      register: (route: { path: string; handler: Handler }) => {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
    },
  }
  const ctx = {
    inject: (_deps: readonly string[], body: (scope: typeof inner) => unknown) => body(inner),
    logger: { warn: (message: string) => warnings.push(message), info: () => undefined },
  } as unknown as Context
  registerRoutes(ctx, host)
  return {
    host,
    warnings,
    async call(path, req) {
      const handler = routes.get(path)
      if (handler === undefined) throw new Error(`no route for ${path}`)
      const res = new RecordedResponse()
      await handler(req, res as unknown as ServerResponse)
      await new Promise((resolve) => setImmediate(resolve))
      return res
    },
  }
}

/** A POST the panel would make. */
function mutation(body: unknown, extra: Record<string, string> = {}): IncomingMessage {
  return request({
    url: ITEM_PATH,
    method: 'POST',
    headers: { [MUTATION_HEADER]: '1', 'content-type': 'application/json', ...extra },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

/** The document out of a state answer. */
function documentOf(res: RecordedResponse): BacklogDocument {
  return res.json as BacklogDocument
}

describe('GET /dsh-backlog/state', () => {
  it('answers the sorted backlog to its own page', async () => {
    const suite = bench()
    await suite.host.add({ title: '后记的' })
    const first = await suite.host.add({ title: '先记的' })
    await suite.host.close(first.item.id, { outcome: 'done' })
    const res = await suite.call(STATE_PATH, request({ url: STATE_PATH }))
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('application/json')
    expect(res.headers['cache-control']).toBe('no-store')
    const document = documentOf(res)
    expect(document.items.map((item) => item.title)).toEqual(['后记的', '先记的'])
    expect(document.items[1]?.status).toBe('done')
  })

  it('refuses another site', async () => {
    const suite = bench()
    const res = await suite.call(
      STATE_PATH,
      request({ url: STATE_PATH, headers: { origin: 'https://evil.example' } }),
    )
    expect(res.status).toBe(403)
    expect(res.headers['cache-control']).toBe('no-store')
  })

  it('refuses a browser-issued cross-site request even without an origin', async () => {
    const suite = bench()
    const res = await suite.call(STATE_PATH, request({ url: STATE_PATH, headers: { 'sec-fetch-site': 'cross-site' } }))
    expect(res.status).toBe(403)
  })

  it('allows same-origin and address-bar reads', async () => {
    const suite = bench()
    for (const headers of [
      { origin: 'http://127.0.0.1:10928' },
      { 'sec-fetch-site': 'same-origin' },
      { 'sec-fetch-site': 'none' },
    ]) {
      const res = await suite.call(STATE_PATH, request({ url: STATE_PATH, headers }))
      expect(res.status).toBe(200)
    }
  })

  it('answers 405 to a write on the read path', async () => {
    const suite = bench()
    const res = await suite.call(STATE_PATH, request({ url: STATE_PATH, method: 'POST', body: '{}' }))
    expect(res.status).toBe(405)
    expect(res.headers['allow']).toBe('GET, HEAD')
  })
})

describe('POST /dsh-backlog/item', () => {
  it('needs the mutation header and a JSON content type', async () => {
    const suite = bench()
    const noHeader = await suite.call(
      ITEM_PATH,
      request({ url: ITEM_PATH, method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"op":"add","title":"x"}' }),
    )
    expect(noHeader.status).toBe(403)

    const wrongType = await suite.call(
      ITEM_PATH,
      request({
        url: ITEM_PATH,
        method: 'POST',
        headers: { [MUTATION_HEADER]: '1', 'content-type': 'text/plain' },
        body: '{"op":"add","title":"x"}',
      }),
    )
    expect(wrongType.status).toBe(403)
  })

  it('answers 405 to a read on the write path', async () => {
    const suite = bench()
    const res = await suite.call(ITEM_PATH, request({ url: ITEM_PATH }))
    expect(res.status).toBe(405)
    expect(res.headers['allow']).toBe('POST')
  })

  it('rejects a malformed or oversized body', async () => {
    const suite = bench()
    const broken = await suite.call(ITEM_PATH, mutation('{ not json'))
    expect(broken.status).toBe(400)

    const huge = await suite.call(ITEM_PATH, mutation(`{"op":"add","title":"${'x'.repeat(MAX_BODY_BYTES)}"}`))
    expect(huge.status).toBe(413)
  })

  it('adds an item and answers the whole document', async () => {
    const suite = bench()
    const res = await suite.call(
      ITEM_PATH,
      mutation({ op: 'add', title: '删除临时目录', kind: 'cleanup', paths: ['C:\\tmp\\a'], acceptance: '目录为空' }),
    )
    expect(res.status).toBe(200)
    const document = (res.json as { document: BacklogDocument }).document
    expect(document.items).toHaveLength(1)
    expect(document.items[0]?.title).toBe('删除临时目录')
    expect(document.items[0]?.kind).toBe('cleanup')
    expect(document.items[0]?.paths).toEqual(['C:\\tmp\\a'])
    // 面板写的东西记成 panel 来源，不是 tool。
    expect(document.items[0]?.origin).toEqual({ source: 'panel' })
  })

  it('refuses an add without a title, or with an unknown kind', async () => {
    const suite = bench()
    expect((await suite.call(ITEM_PATH, mutation({ op: 'add', title: '  ' }))).status).toBe(400)
    expect((await suite.call(ITEM_PATH, mutation({ op: 'add', title: 'x', kind: 'someday' }))).status).toBe(400)
  })

  it('closes, reopens and edits through one document', async () => {
    const suite = bench()
    const added = await suite.host.add({ title: '验收后删除' })
    const id = added.item.id

    const closed = await suite.call(ITEM_PATH, mutation({ op: 'close', id, outcome: 'done', note: '已删' }))
    expect(closed.status).toBe(200)
    expect((closed.json as { document: BacklogDocument }).document.items[0]?.status).toBe('done')
    expect((closed.json as { document: BacklogDocument }).document.items[0]?.closedBy).toBe('user')

    const reopened = await suite.call(ITEM_PATH, mutation({ op: 'reopen', id }))
    expect(reopened.status).toBe(200)
    expect((reopened.json as { document: BacklogDocument }).document.items[0]?.status).toBe('open')

    const updated = await suite.call(ITEM_PATH, mutation({ op: 'update', id, title: '改个标题' }))
    expect(updated.status).toBe(200)
    expect((updated.json as { document: BacklogDocument }).document.items[0]?.title).toBe('改个标题')
  })

  it('answers 404 for an id that is not there', async () => {
    const suite = bench()
    const res = await suite.call(ITEM_PATH, mutation({ op: 'close', id: 'missing', outcome: 'done' }))
    expect(res.status).toBe(404)
    expect(String((res.json as { error: string }).error)).toContain('找不到')
  })

  it('refuses an unknown op, a close without an outcome, and an empty update', async () => {
    const suite = bench()
    expect((await suite.call(ITEM_PATH, mutation({ op: 'delete', id: 'x' }))).status).toBe(400)
    expect((await suite.call(ITEM_PATH, mutation({ op: 'close', id: 'x' }))).status).toBe(400)
    expect((await suite.call(ITEM_PATH, mutation({ op: 'update', id: 'x' }))).status).toBe(400)
    expect((await suite.call(ITEM_PATH, mutation({ op: 'reopen' }))).status).toBe(400)
  })

  it('answers 500 and logs when the host fails for an unexpected reason', async () => {
    const broken = {
      sorted: async () => { throw new Error('disk gone') },
      add: async () => { throw new Error('disk gone') },
      close: async () => { throw new Error('disk gone') },
      reopen: async () => { throw new Error('disk gone') },
      update: async () => { throw new Error('disk gone') },
    } as unknown as BacklogHost
    const suite = bench(broken)
    const res = await suite.call(ITEM_PATH, mutation({ op: 'add', title: 'x' }))
    expect(res.status).toBe(500)
    expect(suite.warnings.join('\n')).toContain('disk gone')
  })
})
