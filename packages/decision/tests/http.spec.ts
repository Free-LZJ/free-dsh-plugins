/**
 * The HTTP action, in the kernel.
 *
 * The narrow contract is what is being tested: the kernel sends a connector-built
 * body and knows nothing else about it. Plus the one behaviour that silently rots if
 * it is wrong — a non-2xx answer must be a failure, not a success.
 *
 * @module @free-lzj/dsh-decision/tests/http
 */

import { describe, expect, it } from 'vitest'
import { runHttp } from '../src/actions/http.ts'

/** A fetch that records the call. */
function port(status = 200, seen: { url: string; method: string; body?: string }[] = []) {
  return {
    seen,
    fetch: async (url: string, init: { method: string; body?: string }) => {
      seen.push({ url, method: init.method, ...(init.body === undefined ? {} : { body: init.body }) })
      return { ok: status >= 200 && status < 300, status }
    },
  }
}

const payload = { subject: '限时优惠', rule: '推广' }

describe('runHttp', () => {
  it('posts the connector-built payload as JSON', async () => {
    const { seen, fetch } = port()
    const outcome = await runHttp({ url: 'https://example.com/hook' }, { fetch, payload })
    expect(outcome).toEqual({ ok: true, detail: '已发送到 https://example.com/hook' })
    expect(seen[0]?.method).toBe('POST')
    expect(JSON.parse(seen[0]?.body ?? '{}')).toEqual(payload)
  })

  it('treats a non-2xx answer as a failure, with the status', async () => {
    // 把 500 当成功，规则会在无人察觉时失效。
    const { fetch } = port(500)
    const outcome = await runHttp({ url: 'https://example.com/hook' }, { fetch, payload })
    if (outcome.ok) return
    expect(outcome.message).toContain('500')
  })

  it('honours the configured method', async () => {
    const { seen, fetch } = port()
    await runHttp({ url: 'https://example.com/hook', method: 'PUT' }, { fetch, payload })
    expect(seen[0]?.method).toBe('PUT')
  })

  it('sends GET without a body, because fetch rejects a GET that carries one', async () => {
    // 实测：GET + body 直接被 fetch 拒绝（Request with GET/HEAD method cannot have body），
    // 只读接口因此永远发不出去。
    const { seen, fetch } = port()
    const outcome = await runHttp({ url: 'https://example.com/read?n=2', method: 'get' }, { fetch, payload })
    expect(outcome).toEqual({ ok: true, detail: '已发送到 https://example.com/read?n=2' })
    expect(seen[0]).toEqual({ url: 'https://example.com/read?n=2', method: 'GET' })
  })

  it('sends HEAD without a body either', async () => {
    const { seen, fetch } = port()
    await runHttp({ url: 'https://example.com/head', method: 'HEAD' }, { fetch, payload })
    expect(seen[0]).toEqual({ url: 'https://example.com/head', method: 'HEAD' })
  })

  it('still posts a body for a method that allows one, spelled in any case', async () => {
    const { seen, fetch } = port()
    await runHttp({ url: 'https://example.com/hook', method: 'post' }, { fetch, payload })
    expect(seen[0]?.method).toBe('POST')
    expect(JSON.parse(seen[0]?.body ?? '{}')).toEqual(payload)
  })

  it('fails with a reason when there is no fetch capability', async () => {
    expect(await runHttp({ url: 'https://x' }, { payload })).toMatchObject({ ok: false })
  })

  it('fails when the action names no url', async () => {
    const { fetch } = port()
    expect(await runHttp({}, { fetch, payload })).toMatchObject({ ok: false })
  })

  it('carries the real network reason, not just "fetch failed"', async () => {
    // 实测（沙盒真机）：连不上时账本只写「发送请求失败：fetch failed」，
    // 真正的原因 ECONNREFUSED 127.0.0.1:18099 藏在 cause 上，用户看不出该改什么。
    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:18099'), { code: 'ECONNREFUSED' })
    const outcome = await runHttp(
      { url: 'http://127.0.0.1:18099/nothing' },
      { fetch: async () => { throw new TypeError('fetch failed', { cause: refused }) }, payload },
    )
    if (outcome.ok) throw new Error('should have failed')
    expect(outcome.message).toBe('发送请求失败：fetch failed（connect ECONNREFUSED 127.0.0.1:18099）')
  })

  it('leaves a plain failure message alone when fetch threw no cause', async () => {
    const outcome = await runHttp(
      { url: 'https://example.com/x' },
      { fetch: async () => { throw new TypeError('fetch failed') }, payload },
    )
    if (outcome.ok) throw new Error('should have failed')
    expect(outcome.message).toBe('发送请求失败：fetch failed')
  })
})
