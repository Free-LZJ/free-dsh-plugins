/**
 * 会话 id 的短写法。
 *
 * 这件事值得一条单测：会话 id 的前 8 位永远是 `session-`，按 8 位截短之后看板与日志
 * 里只会剩下 `session-`，看起来像「等会话 session- 干完」。所以短写必须越过前缀。
 *
 * @module @free-lzj/dsh-decision/tests/short-id
 */

import { describe, expect, it } from 'vitest'
import { shortSessionId } from '../src/task/short-id.ts'

describe('shortSessionId', () => {
  it('越过 session- 前缀，露出 uuid 的前 8 位', () => {
    expect(shortSessionId('session-efa2e1cd-0b61-4a31-9544-de3c9c21f91c')).toBe('session-efa2e1cd')
  })

  it('短于上限的原样返回', () => {
    expect(shortSessionId('session-1')).toBe('session-1')
  })

  it('不像会话 id 的字符串也不会被吃掉', () => {
    expect(shortSessionId('abc')).toBe('abc')
  })
})
