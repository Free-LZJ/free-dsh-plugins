/**
 * The panel's data source, without a browser: a fake fetch answers, and the
 * spec checks the two things a poll can get wrong — a stale answer overwriting
 * a newer one, and a poll that outlives its panel.
 *
 * @module @free-lzj/dsh-backlog/tests/source
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ITEM_PATH, MUTATION_HEADER, STATE_PATH, type BacklogDocument } from '../src/protocol.ts'
import { BacklogSource } from '../src/client/source.ts'

const DOCUMENT: BacklogDocument = {
  version: 1,
  items: [
    { id: 'item-1', title: '删除临时目录', kind: 'cleanup', status: 'open', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
  ],
}

/** One recorded fetch call. */
interface Call {
  readonly url: string
  readonly init?: RequestInit
}

/** A fetch stand-in that answers from a queue and records every call. */
function fakeFetch(answer: (url: string) => Response | Promise<Response>): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push(init === undefined ? { url } : { url, init })
    return answer(url)
  }) as typeof fetch
  return { fetchImpl, calls }
}

/** A JSON response. */
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('refresh', () => {
  it('adopts the document the Host answers with', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(DOCUMENT))
    const source = new BacklogSource({ fetchImpl })
    await source.refresh()
    expect(calls.map((call) => call.url)).toEqual([STATE_PATH])
    expect(source.getSnapshot().status).toBe('ready')
    expect(source.getSnapshot().document.items).toHaveLength(1)
    expect(source.getSnapshot().error).toBeUndefined()
  })

  it('keeps the last document and says what failed', async () => {
    let answer = (): Response => json(DOCUMENT)
    const { fetchImpl } = fakeFetch(() => answer())
    const source = new BacklogSource({ fetchImpl })
    await source.refresh()

    answer = () => json({ error: 'nope' }, 500)
    await source.refresh()
    expect(source.getSnapshot().status).toBe('error')
    expect(source.getSnapshot().error).toBe('HTTP 500')
    expect(source.getSnapshot().document.items).toHaveLength(1)

    answer = () => json({ items: 'not a list' })
    await source.refresh()
    expect(source.getSnapshot().error).toBe('unexpected document')

    answer = () => { throw new Error('offline') }
    await source.refresh()
    expect(source.getSnapshot().error).toBe('offline')
  })

  it('ignores the abort it caused itself', async () => {
    // 第一次读卡住，第二次读开始时会 abort 它；被 abort 的那次不能把面板写成错误态，
    // 否则每次轮询都会闪一下红字。
    let first = true
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (first) {
        first = false
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          })
        })
      }
      return json(DOCUMENT)
    }) as typeof fetch
    const source = new BacklogSource({ fetchImpl })
    const pending = source.refresh()
    await source.refresh()
    await pending
    expect(source.getSnapshot().status).toBe('ready')
    expect(source.getSnapshot().error).toBeUndefined()
  })
})

describe('send', () => {
  it('posts the command with the marks the route requires and adopts the answer', async () => {
    const next: BacklogDocument = { version: 1, items: [...DOCUMENT.items, { ...DOCUMENT.items[0]!, id: 'item-2', title: '第二条' }] }
    const { fetchImpl, calls } = fakeFetch((url) => (url === ITEM_PATH ? json({ document: next }) : json(DOCUMENT)))
    const source = new BacklogSource({ fetchImpl })
    const failure = await source.send({ op: 'add', title: '第二条' })
    expect(failure).toBeUndefined()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(ITEM_PATH)
    expect(calls[0]?.init?.method).toBe('POST')
    const headers = calls[0]?.init?.headers as Record<string, string>
    expect(headers[MUTATION_HEADER]).toBe('1')
    expect(headers['content-type']).toContain('application/json')
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ op: 'add', title: '第二条' })
    expect(source.getSnapshot().document.items).toHaveLength(2)
  })

  it('answers the Host\'s refusal in the user\'s language', async () => {
    const { fetchImpl } = fakeFetch(() => json({ error: '找不到 #x' }, 404))
    const source = new BacklogSource({ fetchImpl })
    expect(await source.send({ op: 'close', id: 'x', outcome: 'done' })).toBe('找不到 #x')
    // 失败不改快照：面板上的列表还是上次读到的。
    expect(source.getSnapshot().status).toBe('loading')
  })

  it('answers the status when the refusal has no message, and a thrown error as itself', async () => {
    const { fetchImpl } = fakeFetch(() => new Response('not json', { status: 400 }))
    const source = new BacklogSource({ fetchImpl })
    expect(await source.send({ op: 'reopen', id: 'x' })).toBe('HTTP 400')

    const failing = new BacklogSource({ fetchImpl: (async () => { throw new Error('offline') }) as typeof fetch })
    expect(await failing.send({ op: 'reopen', id: 'x' })).toBe('offline')
  })
})

describe('subscribing', () => {
  it('reads once on the first subscriber and polls while one remains', async () => {
    vi.useFakeTimers()
    const { fetchImpl, calls } = fakeFetch(() => json(DOCUMENT))
    const source = new BacklogSource({ fetchImpl, intervalMs: 1000 })
    const stop = source.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(2000)
    expect(calls).toHaveLength(3)

    stop()
    await vi.advanceTimersByTimeAsync(5000)
    expect(calls).toHaveLength(3)
  })

  it('starts polling again when a new subscriber arrives', async () => {
    vi.useFakeTimers()
    const { fetchImpl, calls } = fakeFetch(() => json(DOCUMENT))
    const source = new BacklogSource({ fetchImpl, intervalMs: 1000 })
    source.subscribe(() => undefined)()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toHaveLength(1)
    source.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toHaveLength(2)
  })
})
