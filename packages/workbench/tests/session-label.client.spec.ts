/**
 * 浏览器半边的会话短 id 必须与 decision 的 `shortSessionId` 同规则。
 *
 * 两边各存一份是实现上的妥协（浏览器半边不能内联 Node 库），规则一致性靠这里钉住：
 * 改了任何一边，这个用例先红。
 *
 * @module @free-lzj/dsh-workbench/tests/session-label
 */

import { describe, expect, it } from 'vitest'
import { shortSessionId as fromDecision } from '@free-lzj/dsh-decision'
import { shortSessionId } from '../src/client/session-label.ts'

describe('会话短 id', () => {
  it('与 decision 的实现逐位一致', () => {
    const ids: readonly string[] = [
      'session-0123456789abcdef',
      'session-00000000-1111-2222-3333-444444444444',
      'session-aa',
      'x',
      '',
    ]
    for (const id of ids) expect(shortSessionId(id)).toBe(fromDecision(id))
  })

  it('越过 session- 前缀，不再截出一模一样的 "session-"', () => {
    expect(shortSessionId('session-0123456789abcdef')).not.toBe('session-')
    expect(shortSessionId('session-0123456789abcdef')).toContain('0123')
  })
})
