/**
 * The page-side half of a Host notice: raise it, chime it, record it.
 *
 * The Host decides *which* channels run; the page performs the two only a page
 * can — a Windows notification and a sound — and already receives the event
 * that is the in-app centre. Keeping that split in one module is what lets the
 * channel implementations stay about policy rather than about APIs.
 *
 * @module @free-lzj/dsh-workbench/client/surfaces
 */

import type { NoticeTone } from '../protocol.ts'

/** What a page can do about a notice. */
export interface PageFace {
  /**
   * Raise a desktop notification.
   *
   * Clicking it must do more than focus the page: the notification is the only
   * thing a user sees while the window is behind another, so the click is the
   * hand-off back to whatever the notice was about. The page passes that
   * navigation in as `onClick` because only it knows how to open a session or
   * an entry.
   * @param notice - title, body and tone.
   * @param onClick - what clicking the notification should do, beyond focusing.
   * @returns whether the page honoured it.
   */
  raise(
    notice: { readonly title: string; readonly body?: string; readonly tone?: NoticeTone },
    onClick?: () => void,
  ): Promise<boolean>
  /**
   * Play one short tone.
   * @param tone - which family of tone; errors get the lowest one.
   * @returns whether the page could play it.
   */
  chime(tone?: NoticeTone): boolean
}

/** The granularity of the tone table: how many notes a tone family gets. */
const TONES: Readonly<Record<NoticeTone, readonly number[]>> = {
  info: [660],
  success: [660, 880],
  warn: [520, 520],
  error: [440, 330],
}

/**
 * Build the page face over the real browser APIs, tolerating their absence.
 *
 * `Notification` is the Web Notification API the desktop shell surfaces through
 * the OS; `AudioContext` is created lazily on first use because a context
 * created before any gesture is refused by autoplay policy.
 * @param win - the window-like object (injected so specs need no jsdom globals).
 * @returns the page face.
 */
export function createPageFace(win: Window = window): PageFace {
  let context: AudioContext | undefined
  // 必须留一个强引用：Chromium 的通知一旦没有人引用它，JS 对象会被回收，
  // 点击事件就再也递不回来 —— 通知还在屏幕上，点它却什么都没发生。这个集合
  // 就是那条引用，顺手在关闭/点了之后把它挪走，免得长住。
  const live = new Set<Notification>()
  return {
    async raise(notice, onClick) {
      const NotificationApi = (win as unknown as { Notification?: typeof Notification }).Notification
      if (NotificationApi === undefined) return false
      if (NotificationApi.permission === 'default') {
        try {
          await NotificationApi.requestPermission()
        } catch {
          return false
        }
      }
      if (NotificationApi.permission !== 'granted') return false
      try {
        const shown = new NotificationApi(notice.title, {
          body: notice.body ?? '',
          tag: `dsh-workbench-${notice.title}`,
          silent: true,
        })
        live.add(shown)
        shown.onclick = () => {
          live.delete(shown)
          // Close first: a notification left open while the window comes forward
          // sits on top of the page it just navigated to.
          shown.close()
          win.focus()
          onClick?.()
        }
        shown.onclose = () => { live.delete(shown) }
        shown.onerror = () => { live.delete(shown) }
        return true
      } catch {
        return false
      }
    },
    chime(tone = 'info') {
      const AudioCtor = (win as unknown as { AudioContext?: typeof AudioContext }).AudioContext
      if (AudioCtor === undefined) return false
      try {
        context ??= new AudioCtor()
        const notes = TONES[tone] ?? TONES.info
        const start = context.currentTime
        notes.forEach((frequency, index) => {
          const oscillator = context!.createOscillator()
          const gain = context!.createGain()
          const at = start + index * 0.12
          oscillator.frequency.value = frequency
          gain.gain.setValueAtTime(0.0001, at)
          gain.gain.exponentialRampToValueAtTime(0.08, at + 0.01)
          gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.1)
          oscillator.connect(gain).connect(context!.destination)
          oscillator.start(at)
          oscillator.stop(at + 0.12)
        })
        return true
      } catch {
        return false
      }
    },
  }
}

/**
 * Describe why desktop notifications cannot appear, if they cannot.
 * @param win - the window-like object.
 * @returns a reason, or undefined when desktop notifications are usable.
 */
export function desktopBlockedReason(win: Window = window): 'unavailable' | 'denied' | undefined {
  const NotificationApi = (win as unknown as { Notification?: typeof Notification }).Notification
  if (NotificationApi === undefined) return 'unavailable'
  return NotificationApi.permission === 'denied' ? 'denied' : undefined
}
