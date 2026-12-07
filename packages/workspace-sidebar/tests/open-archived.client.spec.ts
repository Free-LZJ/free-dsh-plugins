import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { autoUnarchive, openArchived } from '../src/client/workspace/open-archived.ts'

const s = (id: string): SessionId => id as SessionId

describe('打开即取消归档', () => {
  it('未归档的会话直接打开，不多说一句', () => {
    const calls: string[] = []
    openArchived(s('a'), [s('b')], {
      unarchive: async () => { calls.push('unarchive') },
      open: () => { calls.push('open') },
      onUnarchiveFailed: () => { calls.push('failed') },
    })
    expect(calls).toEqual(['open'])
  })

  it('归档的会话先取消归档，成功后才打开', async () => {
    const calls: string[] = []
    openArchived(s('a'), [s('a')], {
      unarchive: async () => { calls.push('unarchive') },
      open: () => { calls.push('open') },
      onUnarchiveFailed: () => { calls.push('failed') },
    })
    expect(calls).toEqual(['unarchive'])
    await vi.waitFor(() => expect(calls).toEqual(['unarchive', 'open']))
  })

  it('取消归档被拒时不打开，改说为什么', async () => {
    const calls: string[] = []
    openArchived(s('a'), [s('a')], {
      unarchive: async () => { throw new Error('forbidden') },
      open: () => { calls.push('open') },
      onUnarchiveFailed: () => { calls.push('failed') },
    })
    await vi.waitFor(() => expect(calls).toEqual(['failed']))
  })

  it('外部入口把归档会话选成主视图时自动取消归档', async () => {
    const tried = new Set<string>()
    const unarchive = vi.fn(async () => undefined)
    autoUnarchive(s('a'), [s('a')], tried, unarchive)
    expect(unarchive).toHaveBeenCalledWith('a')
    // 成功后忘记它：后来又归档、又打开，还得再放回来一次。
    await vi.waitFor(() => expect(tried.has('a')).toBe(false))
  })

  it('未被打开或无归档时不动作', () => {
    const unarchive = vi.fn(async () => undefined)
    const tried = new Set<string>()
    autoUnarchive(undefined, [s('a')], tried, unarchive)
    autoUnarchive(s('a'), [], tried, unarchive)
    autoUnarchive(s('b'), [s('a')], tried, unarchive)
    expect(unarchive).not.toHaveBeenCalled()
    expect(tried.size).toBe(0)
  })

  it('被拒一次就不再反复打扰，不变成每次快照刷新都重试', async () => {
    const tried = new Set<string>()
    const unarchive = vi.fn(async () => { throw new Error('forbidden') })
    autoUnarchive(s('a'), [s('a')], tried, unarchive)
    await vi.waitFor(() => expect(tried.has('a')).toBe(true))
    autoUnarchive(s('a'), [s('a')], tried, unarchive)
    expect(unarchive).toHaveBeenCalledTimes(1)
  })
})
