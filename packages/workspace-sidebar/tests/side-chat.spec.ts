/**
 * 侧边对话记录：读回来的是「要藏起来的 id」，读不懂就当没藏。
 *
 * dsh-sidenote 只往 localStorage 里写，且只在集合变大时写；没有事件也没有
 * 服务，所以这里钉的是解析容错与「同集合不重复通知」两条边界。
 *
 * @module @free-dsh-plugins/workspace-sidebar/tests/side-chat
 */

import { describe, expect, it, vi } from 'vitest'
import { hasSidenote, readSideChatIds, SIDE_CHATS_KEY, SideChatSource, same } from '../src/client/side-chat.ts'

/** 一个内存版 storage，够用且不碰全局。 */
function storageOf(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key: string): string | null => data.get(key) ?? null,
    set: (key: string, value: string): void => { data.set(key, value) },
  }
}

describe('readSideChatIds', () => {
  it('读 ids 列表', () => {
    expect([...readSideChatIds('{"ids":["a","b"]}')]).toEqual(['a', 'b'])
  })

  it('空、坏 JSON、错形状一律当没藏', () => {
    expect(readSideChatIds(null).size).toBe(0)
    expect(readSideChatIds('').size).toBe(0)
    expect(readSideChatIds('{').size).toBe(0)
    expect(readSideChatIds('"x"').size).toBe(0)
    expect(readSideChatIds('{"ids":"a"}').size).toBe(0)
    expect(readSideChatIds('{"ids":[1,null,""]}').size).toBe(0)
  })

  it('丢掉非字符串项，保留合法 id', () => {
    expect([...readSideChatIds('{"ids":["a",1,null,"b"]}')]).toEqual(['a', 'b'])
  })

  it('same 只比内容，不比引用', () => {
    expect(same(new Set(['a']), new Set(['a']))).toBe(true)
    expect(same(new Set(['a']), new Set(['a', 'b']))).toBe(false)
    expect(same(new Set<string>(), new Set<string>())).toBe(true)
  })
})

describe('SideChatSource', () => {
  it('首个订阅者到来时读一次记录', () => {
    const storage = storageOf({ [SIDE_CHATS_KEY]: '{"ids":["side-1"]}' })
    const source = new SideChatSource({ storage, intervalMs: 0 })
    expect(source.getSnapshot().size).toBe(0)
    const off = source.subscribe(() => {})
    expect([...source.getSnapshot()]).toEqual(['side-1'])
    off()
    source.dispose()
  })

  it('记录变化后通知，同一份内容不再重复通知', () => {
    vi.useFakeTimers()
    const storage = storageOf({ [SIDE_CHATS_KEY]: '{"ids":["side-1"]}' })
    const source = new SideChatSource({ storage, intervalMs: 50 })
    const listener = vi.fn()
    const off = source.subscribe(listener)
    // 首个订阅者的 open() 会立刻读一次：空 → side-1，算一次变化。
    expect(listener).toHaveBeenCalledTimes(1)
    expect([...source.getSnapshot()]).toEqual(['side-1'])

    storage.set(SIDE_CHATS_KEY, '{"ids":["side-1","side-2"]}')
    vi.advanceTimersByTime(50)
    expect(listener).toHaveBeenCalledTimes(2)
    expect([...source.getSnapshot()]).toEqual(['side-1', 'side-2'])

    vi.advanceTimersByTime(50)
    expect(listener).toHaveBeenCalledTimes(2)

    off()
    source.dispose()
    vi.useRealTimers()
  })

  it('没有 storage 时退化成空集合，不抛错', () => {
    const source = new SideChatSource({ storage: undefined, intervalMs: 0 })
    const off = source.subscribe(() => {})
    expect(source.getSnapshot().size).toBe(0)
    off()
    source.dispose()
  })
})

describe('hasSidenote', () => {
  it('认出 settings.section 里 dsh-sidenote 的条目', () => {
    expect(hasSidenote([{ options: { id: 'other' } }, { options: { id: 'dsh-sidenote' } }])).toBe(true)
  })

  it('没有那条记录就是没装', () => {
    expect(hasSidenote([])).toBe(false)
    expect(hasSidenote([{ options: { id: 'other' } }, { registrant: 'someone-else' }])).toBe(false)
  })

  it('条目没带 options 也不炸', () => {
    expect(hasSidenote([{}, { registrant: 'dsh-sidenote' }])).toBe(true)
  })
})
