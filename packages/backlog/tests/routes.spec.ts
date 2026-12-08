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
  DISPATCH_PATH,
  ITEM_PATH,
  MAX_BODY_BYTES,
  MAX_DISPATCH_LENGTH,
  MUTATION_HEADER,
  SCHEMA_VERSION,
  START_PATH,
  STATE_PATH,
  type BacklogDocument,
} from '../src/protocol.ts'
import { registerRoutes } from '../src/routes.ts'
import { writeDocument } from '../src/store.ts'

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
 * @param services - the host services the session adapters read; none by default.
 * @returns how to drive one request.
 */
function bench(host = new BacklogHost(home), services: ReadonlyMap<string, unknown> = new Map()): Bench {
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
    get: (name: string) => services.get(name),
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

/** A dispatch the panel would send. */
function dispatch(body: unknown, extra: Record<string, string> = {}): IncomingMessage {
  return request({
    url: DISPATCH_PATH,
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

  it('answers a write in the order the next read will answer', async () => {
    // 页面把写响应直接铺到列表上，下一次轮询换成读的顺序；两处不一致就会先倒序再跳回去。
    await writeDocument(home, {
      version: SCHEMA_VERSION,
      // 落盘顺序是新记的在前，与读顺序相反 —— 另一台进程留下的文件就是这样。
      items: [
        {
          id: 'late',
          title: '后记的',
          kind: 'cleanup',
          status: 'open',
          createdAt: '2026-03-02T00:00:00.000Z',
          updatedAt: '2026-03-02T00:00:00.000Z',
        },
        {
          id: 'early',
          title: '先记的',
          kind: 'cleanup',
          status: 'open',
          createdAt: '2026-03-01T00:00:00.000Z',
          updatedAt: '2026-03-01T00:00:00.000Z',
        },
      ],
    })
    const suite = bench(new BacklogHost(home))
    const written = await suite.call(ITEM_PATH, mutation({ op: 'add', title: '刚记的' }))
    expect(written.status).toBe(200)
    const writeOrder = (written.json as { document: BacklogDocument }).document.items.map((item) => item.id)
    const read = await suite.call(STATE_PATH, request({ url: STATE_PATH }))
    expect(writeOrder).toEqual(documentOf(read).items.map((item) => item.id))
    // 等待最久的在前：刚记的排在最后，而不是落盘顺序里的最前。
    expect(writeOrder.slice(0, 2)).toEqual(['early', 'late'])

    // 关闭之后写响应仍然与随后的读一致：完成项按最近结束在前，排在未完成之后。
    const closed = await suite.call(ITEM_PATH, mutation({ op: 'close', id: 'early', outcome: 'done' }))
    expect(closed.status).toBe(200)
    const closeOrder = (closed.json as { document: BacklogDocument }).document.items.map((item) => item.id)
    const reread = await suite.call(STATE_PATH, request({ url: STATE_PATH }))
    expect(closeOrder).toEqual(documentOf(reread).items.map((item) => item.id))
    expect(closeOrder.at(-1)).toBe('early')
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

describe('sessions in the state answer', () => {
  it('describes the running sessions the open items came from', async () => {
    const agents = {
      list: () => [{ id: 'sess-1', isActive: () => true, followup: () => undefined }],
    }
    const suite = bench(new BacklogHost(home), new Map([['agents', agents]]))
    await suite.host.add({ title: '要人删的目录', origin: { source: 'tool', sessionId: 'sess-1' } })
    const res = await suite.call(STATE_PATH, request({ url: STATE_PATH }))
    expect(res.status).toBe(200)
    expect((res.json as { sessions: unknown }).sessions).toEqual([
      { sessionId: 'sess-1', running: true },
    ])
  })

  it('summarizes a session by its first human message', async () => {
    const sessions = {
      get: (id: string) => (id === 'sess-2'
        ? {
            snapshotEvents: () => [
              {
                type: 'user/message',
                data: { source: { kind: 'user' }, content: [{ type: 'text', text: '  重做遗留项台账的样式  ' }] },
              },
            ],
          }
        : undefined),
    }
    const suite = bench(new BacklogHost(home), new Map([['sessions', sessions]]))
    await suite.host.add({ title: '重做面板', origin: { source: 'tool', sessionId: 'sess-2' } })
    const res = await suite.call(STATE_PATH, request({ url: STATE_PATH }))
    expect((res.json as { sessions: { title?: string }[] }).sessions[0]?.title).toBe('重做遗留项台账的样式')
  })

  it('reads the index when the store has not loaded the session', async () => {
    const sessions = {
      list: () => [{ id: 'session-sess-3', title: '  索引里的标题  ' }],
    }
    const suite = bench(new BacklogHost(home), new Map([['sessions', sessions]]))
    await suite.host.add({ title: '索引标题', origin: { source: 'tool', sessionId: 'session-sess-3' } })
    const res = await suite.call(STATE_PATH, request({ url: STATE_PATH }))
    expect((res.json as { sessions: { title?: string }[] }).sessions[0]?.title).toBe('索引里的标题')
  })

  it('accepts a store that answers with promises', async () => {
    const sessions = { get: async () => ({ snapshotEvents: () => [] }) }
    const suite = bench(new BacklogHost(home), new Map([['sessions', sessions]]))
    await suite.host.add({ title: '异步存储', origin: { source: 'tool', sessionId: 'sess-4' } })
    const res = await suite.call(STATE_PATH, request({ url: STATE_PATH }))
    expect((res.json as { sessions: unknown }).sessions).toEqual([{ sessionId: 'sess-4', running: false }])
  })

  it('reports a session the store has not loaded, without claiming a title', async () => {
    // The store only knows what this process entered; an empty answer means
    // "nothing to say here", not "the session is gone" — so the entry stands.
    const sessions = { get: () => undefined, list: () => [] }
    const suite = bench(new BacklogHost(home), new Map([['sessions', sessions]]))
    await suite.host.add({ title: '没加载的会话', origin: { source: 'tool', sessionId: 'sess-cold' } })
    const res = await suite.call(STATE_PATH, request({ url: STATE_PATH }))
    expect((res.json as { sessions: unknown }).sessions).toEqual([{ sessionId: 'sess-cold', running: false }])
  })

  it('describes the workspace a session sits in', async () => {
    // 工作区是读活的服务：这里只回答它现在归谁，不写进 backlog.json。
    const sessions = { get: () => undefined, list: () => [] }
    const workspaceRegistry = {
      list: () => [{
        id: 'ws-1',
        title: 'free-dsh-plugins',
        path: 'D:\\open\\free-dsh-plugins',
        sessionIds: ['sess-1'],
      }],
    }
    const suite = bench(new BacklogHost(home), new Map<string, unknown>([['sessions', sessions], ['workspaceRegistry', workspaceRegistry]]))
    await suite.host.add({ title: '工作区里的条目', origin: { source: 'tool', sessionId: 'sess-1' } })
    const res = await suite.call(STATE_PATH, request({ url: STATE_PATH }))
    expect((res.json as { sessions: unknown }).sessions).toEqual([
      {
        sessionId: 'sess-1',
        running: false,
        workspace: { id: 'ws-1', title: 'free-dsh-plugins', path: 'D:\\open\\free-dsh-plugins' },
      },
    ])
  })

  it('finds the workspace of a session named with its prefix, and of one with a bare title', async () => {
    const sessions = { get: () => undefined, list: () => [] }
    const workspaceRegistry = {
      list: () => [{ id: 'ws-2', title: '', path: '/tmp/bare', sessionIds: ['sess-9'] }],
    }
    const suite = bench(new BacklogHost(home), new Map<string, unknown>([['sessions', sessions], ['workspaceRegistry', workspaceRegistry]]))
    await suite.host.add({ title: '前缀会话', origin: { source: 'tool', sessionId: 'session-sess-9' } })
    const res = await suite.call(STATE_PATH, request({ url: STATE_PATH }))
    // 空标题照原样回答：Host 不替工作区编名字，页面自己用路径兜底。
    expect((res.json as { sessions: unknown }).sessions).toEqual([
      { sessionId: 'session-sess-9', running: false, workspace: { id: 'ws-2', title: '', path: '/tmp/bare' } },
    ])
  })

  it('leaves the workspace out when no workspace holds the session', async () => {
    const sessions = { get: () => undefined, list: () => [] }
    const workspaceRegistry = { list: () => [{ id: 'ws-1', title: '别的', path: '/tmp/other', sessionIds: ['sess-1'] }] }
    const suite = bench(new BacklogHost(home), new Map<string, unknown>([['sessions', sessions], ['workspaceRegistry', workspaceRegistry]]))
    await suite.host.add({ title: '没归工作区', origin: { source: 'tool', sessionId: 'sess-orphan' } })
    const res = await suite.call(STATE_PATH, request({ url: STATE_PATH }))
    expect((res.json as { sessions: unknown }).sessions).toEqual([{ sessionId: 'sess-orphan', running: false }])
  })

  it('describes nothing when no open item came from a session', async () => {
    const suite = bench()
    await suite.host.add({ title: '手动记的' })
    const res = await suite.call(STATE_PATH, request({ url: STATE_PATH }))
    expect((res.json as { sessions: unknown }).sessions).toEqual([])
  })
})

describe('POST /dsh-backlog/dispatch', () => {
  /** A session service that records what was delivered to it. */
  function delivering(delivered: unknown[]): Map<string, unknown> {
    return new Map([['agents', {
      list: () => [{ id: 'sess-1', isActive: () => false, followup: (message: unknown) => delivered.push(message) }],
    }]])
  }

  it('delivers one message into the session that recorded the item', async () => {
    const delivered: unknown[] = []
    const suite = bench(new BacklogHost(home), delivering(delivered))
    const { item } = await suite.host.add({ title: '删掉临时目录', origin: { source: 'tool', sessionId: 'sess-1' } })
    const res = await suite.call(DISPATCH_PATH, dispatch({ id: item.id, message: '处理一下吧' }))
    expect(res.status).toBe(200)
    expect(res.json).toEqual({ ok: true, sessionId: 'sess-1' })
    expect(delivered).toHaveLength(1)
    const message = delivered[0] as {
      id: string
      role: string
      content: { type: string; text: string }[]
      source: { kind: string }
    }
    expect(message.role).toBe('user')
    expect(message.id).toMatch(/\w/)
    expect(message.content).toEqual([{ type: 'text', text: '处理一下吧' }])
    expect(message.source.kind).toBe('plugin:dsh-backlog')
  })

  it('revives a cold session through the controller', async () => {
    const delivered: unknown[] = []
    const services = new Map<string, unknown>([['sessionController', {
      resolveAgent: async (sessionId: string) => ({
        agent: { id: sessionId, followup: (message: unknown) => delivered.push(message) },
      }),
    }]])
    const suite = bench(new BacklogHost(home), services)
    const { item } = await suite.host.add({ title: '冷会话里的', origin: { source: 'tool', sessionId: 'sess-cold' } })
    const res = await suite.call(DISPATCH_PATH, dispatch({ id: item.id, message: '做吧' }))
    expect(res.status).toBe(200)
    expect(delivered).toHaveLength(1)
  })

  it('needs the mutation header', async () => {
    const suite = bench()
    const { item } = await suite.host.add({ title: 'x', origin: { source: 'tool', sessionId: 'sess-1' } })
    const res = await suite.call(
      DISPATCH_PATH,
      request({ url: DISPATCH_PATH, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: item.id, message: 'y' }) }),
    )
    expect(res.status).toBe(403)
  })

  it('refuses another site', async () => {
    const suite = bench()
    const res = await suite.call(DISPATCH_PATH, dispatch({ id: 'x', message: 'y' }, { origin: 'https://evil.example' }))
    expect(res.status).toBe(403)
  })

  it('answers 405 to a read', async () => {
    const suite = bench()
    const res = await suite.call(DISPATCH_PATH, request({ url: DISPATCH_PATH }))
    expect(res.status).toBe(405)
    expect(res.headers['allow']).toBe('POST')
  })

  it('refuses an empty id or message, and an over-long message', async () => {
    const suite = bench()
    expect((await suite.call(DISPATCH_PATH, dispatch({ id: ' ', message: 'y' }))).status).toBe(400)
    expect((await suite.call(DISPATCH_PATH, dispatch({ id: 'x', message: '   ' }))).status).toBe(400)
    const long = await suite.call(DISPATCH_PATH, dispatch({ id: 'x', message: 'x'.repeat(MAX_DISPATCH_LENGTH + 1) }))
    expect(long.status).toBe(400)
  })

  it('answers 404 for an item that is not there', async () => {
    const suite = bench()
    const res = await suite.call(DISPATCH_PATH, dispatch({ id: 'missing', message: 'y' }))
    expect(res.status).toBe(404)
    expect(String((res.json as { error: string }).error)).toContain('找不到')
  })

  it('refuses an item recorded without a source session', async () => {
    const suite = bench()
    const { item } = await suite.host.add({ title: '手动记的', origin: { source: 'panel' } })
    const res = await suite.call(DISPATCH_PATH, dispatch({ id: item.id, message: 'y' }))
    expect(res.status).toBe(409)
  })

  it('answers 502 when this deployment has no session service', async () => {
    const suite = bench()
    const { item } = await suite.host.add({ title: 'x', origin: { source: 'tool', sessionId: 'sess-1' } })
    const res = await suite.call(DISPATCH_PATH, dispatch({ id: item.id, message: 'y' }))
    expect(res.status).toBe(502)
    expect(String((res.json as { error: string }).error)).toContain('会话服务')
  })

  it('answers 502 when the session is gone', async () => {
    const services = new Map<string, unknown>([['sessionController', {
      resolveAgent: async () => ({ error: new Error('no such session') }),
    }]])
    const suite = bench(new BacklogHost(home), services)
    const { item } = await suite.host.add({ title: 'x', origin: { source: 'tool', sessionId: 'sess-gone' } })
    const res = await suite.call(DISPATCH_PATH, dispatch({ id: item.id, message: 'y' }))
    expect(res.status).toBe(502)
    expect(String((res.json as { error: string }).error)).toContain('投不进去')
  })

  it('translates a session another process holds, and names it without its prefix', async () => {
    const services = new Map<string, unknown>([['sessionController', {
      resolveAgent: async () => ({
        error: new Error('session "session-56604715-ec16-4ed9-a16d-d6ddc52411c3" is already owned by an active write handle'),
      }),
    }]])
    const suite = bench(new BacklogHost(home), services)
    const { item } = await suite.host.add({
      title: 'x',
      origin: { source: 'tool', sessionId: 'session-56604715-ec16-4ed9-a16d-d6ddc52411c3' },
    })
    const res = await suite.call(DISPATCH_PATH, dispatch({ id: item.id, message: 'y' }))
    expect(res.status).toBe(502)
    const error = String((res.json as { error: string }).error)
    expect(error).toContain('会话 56604715')
    expect(error).toContain('另一个 DSH 进程')
    expect(error).not.toContain('write handle')
  })

describe('POST /dsh-backlog/start', () => {
  it('opens a new session on the given directory and delivers the item', async () => {
    const created: { cwd?: string }[] = []
    const renamed: { sessionId: string; title: string }[] = []
    const delivered: unknown[] = []
    const services = new Map<string, unknown>([['sessionController', {
      create: async (request: { cwd?: string }) => {
        created.push(request)
        return { sessionId: 'sess-new' }
      },
      rename: async (request: { sessionId: string; title: string }) => { renamed.push(request) },
      resolveAgent: async (sessionId: string) => ({
        agent: { id: sessionId, followup: (message: unknown) => delivered.push(message) },
      }),
    }]])
    const suite = bench(new BacklogHost(home), services)
    const { item } = await suite.host.add({ title: '删掉临时目录', origin: { source: 'panel' } })
    const cwd = join(home, 'repo')
    const res = await suite.call(
      START_PATH,
      request({
        url: START_PATH,
        method: 'POST',
        headers: { [MUTATION_HEADER]: '1', 'content-type': 'application/json' },
        body: JSON.stringify({ id: item.id, message: '在上面做吧', cwd }),
      }),
    )
    expect(res.status).toBe(200)
    expect(res.json).toEqual({ ok: true, sessionId: 'sess-new' })
    expect(created).toEqual([{ cwd }])
    expect(renamed).toEqual([{ sessionId: 'sess-new', title: '删掉临时目录' }])
    expect(delivered).toHaveLength(1)
    expect((delivered[0] as { content: { text: string }[] }).content[0]?.text).toBe('在上面做吧')
  })

  it('names the directory as a Workspace when the registry owns it, and as a cwd otherwise', async () => {
    const created: { cwd?: string; workspaceId?: string }[] = []
    const repo = join(home, 'repo')
    const services = new Map<string, unknown>([
      ['sessionController', {
        create: async (request: { cwd?: string; workspaceId?: string }) => {
          created.push(request)
          return { sessionId: 'sess-new' }
        },
        resolveAgent: async (sessionId: string) => ({
          agent: { id: sessionId, followup: () => { /* delivered and forgotten */ } },
        }),
      }],
      ['workspaceRegistry', {
        resolveByPath: async (path: string) => (path === repo ? { id: 'ws-1' } : undefined),
      }],
    ])
    const suite = bench(new BacklogHost(home), services)
    const { item } = await suite.host.add({ title: 'x', origin: { source: 'panel' } })
    for (const cwd of [repo, join(home, 'loose')]) {
      const res = await suite.call(
        START_PATH,
        request({
          url: START_PATH,
          method: 'POST',
          headers: { [MUTATION_HEADER]: '1', 'content-type': 'application/json' },
          body: JSON.stringify({ id: item.id, message: 'y', cwd }),
        }),
      )
      expect(res.status).toBe(200)
    }
    // A Workspace is named as one so the Host attaches the session to it; a bare
    // directory stays a cwd, which is all this panel did before.
    expect(created).toEqual([{ workspaceId: 'ws-1' }, { cwd: join(home, 'loose') }])
  })

  it('needs a directory that is an absolute path', async () => {
    const suite = bench()
    const { item } = await suite.host.add({ title: 'x', origin: { source: 'panel' } })
    for (const cwd of ['', '   ', 'relative/dir']) {
      const res = await suite.call(
        START_PATH,
        request({
          url: START_PATH,
          method: 'POST',
          headers: { [MUTATION_HEADER]: '1', 'content-type': 'application/json' },
          body: JSON.stringify({ id: item.id, message: 'y', cwd }),
        }),
      )
      expect(res.status).toBe(400)
    }
  })

  it('answers 404 for an item that is not there, and 405 to a read', async () => {
    const suite = bench()
    const missing = await suite.call(
      START_PATH,
      request({
        url: START_PATH,
        method: 'POST',
        headers: { [MUTATION_HEADER]: '1', 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'missing', message: 'y', cwd: join(home, 'repo') }),
      }),
    )
    expect(missing.status).toBe(404)
    const read = await suite.call(START_PATH, request({ url: START_PATH }))
    expect(read.status).toBe(405)
    expect(read.headers['allow']).toBe('POST')
  })

  it('answers 502 when this deployment has no session service', async () => {
    const suite = bench()
    const { item } = await suite.host.add({ title: 'x', origin: { source: 'panel' } })
    const res = await suite.call(
      START_PATH,
      request({
        url: START_PATH,
        method: 'POST',
        headers: { [MUTATION_HEADER]: '1', 'content-type': 'application/json' },
        body: JSON.stringify({ id: item.id, message: 'y', cwd: join(home, 'repo') }),
      }),
    )
    expect(res.status).toBe(502)
    expect(String((res.json as { error: string }).error)).toContain('会话服务')
  })
})
})
