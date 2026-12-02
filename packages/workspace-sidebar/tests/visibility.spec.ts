/**
 * 隐藏集合的来源：只认工作台在它自己的状态路由上给出的答案。
 *
 * 这里钉的是「拿不到答案时宁可什么都不藏」——一个空的或坏掉的工作台不能
 * 让侧边栏凭空少东西。
 *
 * @module @free-dsh-plugins/workspace-sidebar/tests/visibility
 */

import { describe, expect, it, vi } from 'vitest'
import { WorkbenchHiddenSource } from '../src/client/visibility.ts'

/** 造一个永远返回给定 JSON 的 fetch。 @param payload - 应答体。 */
function stubFetch(payload: unknown): { fetch: typeof fetch; calls: string[] } {
  const calls: string[] = []
  const reply = async (input: RequestInfo | URL): Promise<Response> => {
    calls.push(String(input))
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  return { fetch: reply as typeof fetch, calls }
}

describe('工作台给出的隐藏集合', () => {
  it('把两个字段读成集合，首次订阅时立刻拉一次', async () => {
    const { fetch, calls } = stubFetch({ hiddenSessionIds: ['s1', 's2'], hiddenWorkspaceIds: ['w1'] })
    const source = new WorkbenchHiddenSource({ fetch })
    const seen: string[][] = []
    const stop = source.subscribe(() => {
      seen.push([...source.getSnapshot().sessions])
    })
    await vi.waitFor(() => expect(source.getSnapshot().sessions.size).toBe(2))
    expect(calls).toEqual(['/dsh-workbench/state'])
    expect([...source.getSnapshot().workspaces]).toEqual(['w1'])
    // 首个订阅者到达才开门：无人看的侧边栏不该发请求。
    expect(seen.length).toBeGreaterThan(0)
    stop()
  })

  it('同一份答案不重复通知', async () => {
    const { fetch } = stubFetch({ hiddenSessionIds: [], hiddenWorkspaceIds: [] })
    let push: ((payload: unknown) => void) | undefined
    const source = new WorkbenchHiddenSource({
      fetch,
      openStream: (_path, onState) => {
        push = onState
        return { close: () => {} }
      },
    })
    const listener = vi.fn()
    const stop = source.subscribe(listener)
    await vi.waitFor(() => expect(push).toBeDefined())
    push?.({ hiddenSessionIds: ['s1'], hiddenWorkspaceIds: ['w1'] })
    expect(listener).toHaveBeenCalledTimes(1)
    // 同一份内容再来一帧：快照没变，React 不该重渲染。
    push?.({ hiddenSessionIds: ['s1'], hiddenWorkspaceIds: ['w1'] })
    expect(listener).toHaveBeenCalledTimes(1)
    push?.({ hiddenSessionIds: ['s1', 's2'], hiddenWorkspaceIds: ['w1'] })
    expect(listener).toHaveBeenCalledTimes(2)
    stop()
  })

  it('坏掉的工作台不让侧边栏少任何东西', async () => {
    const source = new WorkbenchHiddenSource({
      fetch: (async () => {
        throw new Error('offline')
      }) as typeof fetch,
    })
    const stop = source.subscribe(() => {})
    await vi.waitFor(() => expect(source.getSnapshot().sessions.size).toBe(0))
    expect(source.getSnapshot().workspaces.size).toBe(0)
    stop()
  })

  it('工作台卸载返回 404 时清空旧隐藏集合，重新加载后继续跟随', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ hiddenSessionIds: ['s1'], hiddenWorkspaceIds: ['w1'] })))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ hiddenSessionIds: ['s2'], hiddenWorkspaceIds: ['w2'] })))
    const source = new WorkbenchHiddenSource({ fetch, openStream: () => undefined })
    const listener = vi.fn()
    const stop = source.subscribe(listener)
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect([...source.getSnapshot().sessions]).toEqual(['s1'])
      await vi.advanceTimersByTimeAsync(30_000)
      expect(source.getSnapshot().sessions.size).toBe(0)
      expect(source.getSnapshot().workspaces.size).toBe(0)
      expect(listener).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(30_000)
      expect([...source.getSnapshot().sessions]).toEqual(['s2'])
      expect([...source.getSnapshot().workspaces]).toEqual(['w2'])
    } finally {
      stop()
      vi.useRealTimers()
    }
  })

  it('网络故障与服务端错误保留已有隐藏集合', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ hiddenSessionIds: ['s1'], hiddenWorkspaceIds: ['w1'] })))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
    const source = new WorkbenchHiddenSource({ fetch, openStream: () => undefined })
    const stop = source.subscribe(() => {})
    try {
      await vi.advanceTimersByTimeAsync(0)
      const snapshot = source.getSnapshot()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(source.getSnapshot()).toBe(snapshot)
    } finally {
      stop()
      vi.useRealTimers()
    }
  })

  it('不把非字符串或空串当成要藏的东西', async () => {
    const { fetch } = stubFetch({ hiddenSessionIds: ['s1', 7, '', null], hiddenWorkspaceIds: 'nope' })
    const source = new WorkbenchHiddenSource({ fetch })
    const stop = source.subscribe(() => {})
    await vi.waitFor(() => expect(source.getSnapshot().sessions.size).toBe(1))
    expect([...source.getSnapshot().sessions]).toEqual(['s1'])
    expect(source.getSnapshot().workspaces.size).toBe(0)
    stop()
  })
})
