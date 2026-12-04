/**
 * 任务 key → 打开哪一封。
 *
 * 看板点「打开来源」时只递一个任务 key；判得准不准，决定会不会跳到面板却停在上一封，
 * 或者干脆跳不进去。key 里只有身份（`mail:v3:…`），没有目录和 uid——位置由面板自己问。
 *
 * @module @free-lzj/dsh-mail/tests/focus
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearFocus, currentFocus, focusMail, isMailKey, subscribeFocus } from '../src/client/focus.ts'

/** 一封带 Message-ID 的邮件身份 key（值按 key 语法转义过）。 */
const KEY = 'mail:v3:message-id:acc-1:m42%40example.test'

beforeEach(() => {
  clearFocus()
})

describe('任务 key 是不是一封邮件', () => {
  it('认身份 key', () => {
    expect(isMailKey(KEY)).toBe(true)
  })

  it('弱身份也是身份', () => {
    expect(isMailKey('mail:v3:weak:acc-1:0123456789abcdef')).toBe(true)
  })

  it('别的连接器的 key 不算', () => {
    expect(isMailKey('dsh:session:s-1:2')).toBe(false)
  })

  it('旧的坐标 key（v2）不再认——那时身份还混在座位里', () => {
    expect(isMailKey('mail:v2:acc-1:INBOX:9:42')).toBe(false)
    expect(isMailKey('mail:acc-1:INBOX:42')).toBe(false)
  })
})

describe('待打开的那一封', () => {
  it('记下之后面板读得到，清掉之后就没了', () => {
    expect(currentFocus()).toBeUndefined()
    focusMail(KEY)
    expect(currentFocus()).toBe(KEY)
    clearFocus()
    expect(currentFocus()).toBeUndefined()
  })

  it('变化会通知订阅者，退订之后不再通知', () => {
    const listener = vi.fn()
    const off = subscribeFocus(listener)
    focusMail(KEY)
    expect(listener).toHaveBeenCalledTimes(1)
    off()
    clearFocus()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('已经空了再清不算一次变化', () => {
    const listener = vi.fn()
    const off = subscribeFocus(listener)
    clearFocus()
    expect(listener).not.toHaveBeenCalled()
    off()
  })
})
