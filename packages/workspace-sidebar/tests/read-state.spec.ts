/**
 * 已读水印：三态的持久化底座。
 *
 * 这里钉住四件事：
 *
 * 1. 磁盘上的垃圾数据只让水印变空，不让侧边栏抛错。
 * 2. 未来版本写下的文档只读不写，降级不会毁掉新版的状态。
 * 3. 水印只前进不后退，重复写入返回同一引用（页面每秒 tick 一次）。
 * 4. 首次 seed 跳过宿主仍标未读的会话，且重复调用幂等。
 *
 * @module @free-lzj/dsh-workspace-sidebar/tests/read-state
 */

import { describe, expect, it } from 'vitest'
import {
  EMPTY_READ, isUnread, markSeen, observeRead, parseRead, pruneRead, serializeRead,
} from '../src/client/read-state.ts'

describe('已读水印的解析', () => {
  it('没有存过东西时返回空记录且可写', () => {
    expect(parseRead(null)).toEqual({ state: EMPTY_READ, writable: true })
    expect(parseRead('   ')).toEqual({ state: EMPTY_READ, writable: true })
  })

  it('损坏的 JSON 当成空记录，不抛错', () => {
    expect(parseRead('{not json').state).toEqual(EMPTY_READ)
    expect(parseRead('null').state).toEqual(EMPTY_READ)
    expect(parseRead('42').state).toEqual(EMPTY_READ)
  })

  it('丢掉非法时间戳，保留合法条目', () => {
    const text = JSON.stringify({
      version: 1,
      seenAt: { good: 10, negative: -1, text: 'x', infinite: 1e999, empty: '', alsoGood: 0 },
    })
    expect(parseRead(text).state.seenAt).toEqual({ good: 10, alsoGood: 0 })
  })

  it('读旧字段名 seen，迁移成 seenAt', () => {
    const text = JSON.stringify({ seen: { old: 7 } })
    expect(parseRead(text).state.seenAt).toEqual({ old: 7 })
  })

  it('未来版本只读：读作空记录，且不允许覆写', () => {
    const text = JSON.stringify({ version: 2, seenAt: { future: 9 } })
    expect(parseRead(text)).toEqual({ state: EMPTY_READ, writable: false })
  })

  it('序列化写出 v1 形状，且能被自己读回', () => {
    const state = { version: 1 as const, seenAt: { a: 5 } }
    expect(JSON.parse(serializeRead(state))).toEqual({ version: 1, seenAt: { a: 5 } })
    expect(parseRead(serializeRead(state)).state).toEqual(state)
  })
})

describe('已读水印的推进', () => {
  it('记录更大的时间戳', () => {
    const next = markSeen(EMPTY_READ, 's1', 100)
    expect(next.seenAt).toEqual({ s1: 100 })
  })

  it('时间戳不后退，未变化时返回同一引用', () => {
    const state = markSeen(EMPTY_READ, 's1', 100)
    expect(markSeen(state, 's1', 100)).toBe(state)
    expect(markSeen(state, 's1', 50)).toBe(state)
    expect(markSeen(state, 's1', 101).seenAt).toEqual({ s1: 101 })
  })

  it('拒绝空 id 与非法时间戳', () => {
    expect(markSeen(EMPTY_READ, '', 10)).toBe(EMPTY_READ)
    expect(markSeen(EMPTY_READ, 's1', Number.NaN)).toBe(EMPTY_READ)
    expect(markSeen(EMPTY_READ, 's1', -1)).toBe(EMPTY_READ)
  })

  it('未读判定只看更新时间是否超过水印', () => {
    const state = markSeen(EMPTY_READ, 's1', 100)
    expect(isUnread(state, 's1', 100)).toBe(false)
    expect(isUnread(state, 's1', 101)).toBe(true)
    // 没登记过的会话是「新」，不是「未读」。
    expect(isUnread(state, 's2', 1)).toBe(false)
  })

  it('零水印（宿主报告过未读）让任何更新都算未读', () => {
    const state = observeRead(EMPTY_READ, [{ sessionId: 's1', updatedAt: 100, unread: true }])
    expect(state.seenAt).toEqual({ s1: 0 })
    expect(isUnread(state, 's1', 100)).toBe(true)
    expect(markSeen(state, 's1', 100).seenAt).toEqual({ s1: 100 })
  })
})

describe('首次见到即登记', () => {
  it('已完成的会话记成自己的更新时间，宿主标未读的记零水印', () => {
    const next = observeRead(EMPTY_READ, [
      { sessionId: 'read', updatedAt: 10, unread: false },
      { sessionId: 'unread', updatedAt: 20, unread: true },
      { sessionId: 'brand-new', updatedAt: 0, unread: false },
    ])
    expect(next.seenAt).toEqual({ read: 10, unread: 0 })
  })

  it('重复观察幂等，且不覆盖已有的水印', () => {
    const state = markSeen(EMPTY_READ, 's1', 50)
    expect(observeRead(state, [{ sessionId: 's1', updatedAt: 10, unread: false }])).toBe(state)
    expect(observeRead(EMPTY_READ, [])).toBe(EMPTY_READ)
  })

  it('新会话出现后登记，之后它的新回合才算未读', () => {
    const first = observeRead(EMPTY_READ, [{ sessionId: 's1', updatedAt: 10, unread: false }])
    expect(isUnread(first, 's1', 10)).toBe(false)
    expect(isUnread(first, 's1', 11)).toBe(true)
  })
})

describe('清理', () => {
  it('溢出不多时一条都不删', () => {
    const state = markSeen(EMPTY_READ, 'gone', 10)
    expect(pruneRead(state, new Set())).toBe(state)
  })

  it('溢出超过上限时保留当前列表和最近的若干条', () => {
    let state = EMPTY_READ
    for (let index = 0; index < 210; index += 1) state = markSeen(state, `old-${index}`, index + 1)
    const next = pruneRead(state, new Set(['live']))
    // live 没有水印，所以只保留 200 条最近的旧记录。
    expect(Object.keys(next.seenAt)).toHaveLength(200)
    expect(next.seenAt['old-209']).toBe(210)
    expect(next.seenAt['old-0']).toBeUndefined()
  })
})
