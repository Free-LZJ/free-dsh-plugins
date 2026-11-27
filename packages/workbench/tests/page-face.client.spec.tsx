/**
 * The page half of a notice: which API it needs, and what a click must do.
 *
 * 点击回链是这里唯一真正需要证明的行为：通知是窗口在后面时唯一看得见的东西，
 * 点它必须把用户交回去。`Notification` 与 `focus` 都由假窗口提供，所以这些
 * 用例不需要 jsdom 的通知实现。
 *
 * @module @free-lzj/dsh-workbench/tests/page-face
 */

// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest'
import { createPageFace, desktopBlockedReason } from '../src/client/surfaces.ts'

/** 一条被记下来的假通知。 */
class FakeNotification {
  static permission: NotificationPermission = 'granted'

  /** 真浏览器在用户点「允许」之后会把 `permission` 改成 granted，假实现照做。 */
  static requestPermission = vi.fn(async (): Promise<NotificationPermission> => {
    FakeNotification.permission = 'granted'
    return 'granted'
  })

  onclick: (() => void) | null = null

  onclose: (() => void) | null = null

  onerror: (() => void) | null = null

  closed = false

  constructor(readonly title: string, readonly options: { body?: string; tag?: string; silent?: boolean }) {}

  close(): void {
    this.closed = true
    this.onclose?.()
  }
}

/** 造一个只有通知能力的窗口。 @param permission - 权限初值。 */
function fakeWindow(permission: NotificationPermission = 'granted') {
  FakeNotification.permission = permission
  FakeNotification.requestPermission.mockClear()
  const shown: FakeNotification[] = []
  const focus = vi.fn()
  const win = {
    Notification: class extends FakeNotification {
      constructor(title: string, options: { body?: string; tag?: string; silent?: boolean }) {
        super(title, options)
        shown.push(this)
      }
    },
    focus,
  }
  return { win: win as unknown as Window, shown, focus }
}

describe('raising a desktop notification', () => {
  it('says no where the window has no notification API', async () => {
    expect(await createPageFace({} as unknown as Window).raise({ title: 'x', tone: 'info' })).toBe(false)
    expect(desktopBlockedReason({} as unknown as Window)).toBe('unavailable')
  })

  it('shows nothing when the user said no', async () => {
    const { win, shown } = fakeWindow('denied')
    expect(await createPageFace(win).raise({ title: 'x', tone: 'info' })).toBe(false)
    expect(shown).toHaveLength(0)
    expect(desktopBlockedReason(win)).toBe('denied')
  })

  it('asks once and then shows the notice', async () => {
    const { win, shown } = fakeWindow('default')
    expect(await createPageFace(win).raise({ title: '要处理一下', body: '一句话', tone: 'warn' })).toBe(true)
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1)
    expect(shown).toHaveLength(1)
    expect(shown[0]!.options.body).toBe('一句话')
    expect(shown[0]!.options.tag).toBe('dsh-workbench-要处理一下')
  })

  it('hands the click back to the page: close, focus, then the callback', async () => {
    const { win, shown, focus } = fakeWindow()
    const face = createPageFace(win)
    const order: string[] = []
    const onClick = vi.fn(() => { order.push('callback') })
    await face.raise({ title: 'x', tone: 'info' }, onClick)
    const shownNotification = shown[0]!
    shownNotification.onclose = () => { order.push('close') }

    shownNotification.onclick?.()

    expect(onClick).toHaveBeenCalledTimes(1)
    expect(focus).toHaveBeenCalledTimes(1)
    expect(shownNotification.closed).toBe(true)
    expect(order).toEqual(['close', 'callback'])
  })

  it('keeps the next notice clickable after the first one is clicked', async () => {
    const { win, shown, focus } = fakeWindow()
    const face = createPageFace(win)
    const first = vi.fn()
    const second = vi.fn()

    await face.raise({ title: '第一条', tone: 'info' }, first)
    await face.raise({ title: '第二条', tone: 'info' }, second)
    shown[0]!.onclick?.()
    shown[1]!.onclick?.()

    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    expect(focus).toHaveBeenCalledTimes(2)
  })

  it('没有通知能力时如实说不可用', () => {
    expect(desktopBlockedReason({} as unknown as Window)).toBe('unavailable')
  })
})
