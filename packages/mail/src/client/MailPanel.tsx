/**
 * The panel seat: one same-origin document, sandboxed from the shell's own
 * React tree.
 *
 * The inbox is a document rather than a component tree — a folder rail, a
 * message list, a reading pane, a settings drawer, and a nested sandboxed frame
 * for untrusted message HTML — so the Host half serves that document and this
 * half only gives it a seat and a frame. Keeping it in an iframe also keeps the
 * rendered message HTML off the shell's document entirely.
 *
 * This component owns nothing that outlives it: the `main` slot is keyed and
 * unloads on every panel switch, so the polling timer lives inside the framed
 * document and dies with the frame.
 *
 * @module @free-lzj/dsh-mail/client/MailPanel
 */

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { clearFocus, currentFocus, subscribeFocus } from './focus.ts'

/** Route the Host half serves the panel document on. */
const PANEL_SRC = '/dsh-mail/panel'

/** Root-scoped main-panel props this frame reads. */
export type MailPanelProps = PropsRuntime<'main'> & PropsLocale<'panel.mail'>

/**
 * Fill the main panel with the Host's mail document.
 *
 * The frame is a full-height flex row so the document owns its own scrolling,
 * and its height comes from the seat, never from the viewport. DSH's own frame
 * is `height: 100%` with `padding-top: var(--dsh-windows-titlebar-height)`, so
 * the main seat is exactly one titlebar *shorter* than `100vh`. A
 * `min-height: 100vh` here therefore made this frame taller than its seat, and
 * the seat's `overflow: hidden` cut the difference off the bottom — the panel
 * believed it was whole while its last rows sat outside the window, so the list
 * reached its scroll end with the end still invisible.
 * @param props - framework props; `t` names the frame for assistive technology.
 * @returns the framed panel document.
 */
export function MailPanel({ t }: MailPanelProps): ReactNode {
  // 看板跳过来时带着「哪一封」的身份；地址是外部唯一能决定这份文档看什么的东西。
  const pending = useSyncExternalStore(subscribeFocus, currentFocus, currentFocus)
  // 引信只该点一次：把最后打开的那一封留在本地，之后清掉待办，地址不会跟着变回去。
  const [opened, setOpened] = useState<string | undefined>(pending)
  useEffect(() => {
    if (pending === undefined) return
    setOpened(pending)
    clearFocus()
  }, [pending])
  return (
    <div style={{ display: 'flex', height: '100%', minHeight: 0, minWidth: 0 }}>
      <iframe
        src={srcOf(pending ?? opened)}
        title={t('title')}
        style={{ flex: 1, width: '100%', border: 0, display: 'block', background: 'transparent' }}
      />
    </div>
  )
}

/** 面板文档的地址：点名了某一封就带上它的身份，位置由文档自己问 Host。 */
function srcOf(key: string | undefined): string {
  if (key === undefined) return PANEL_SRC
  return `${PANEL_SRC}?${new URLSearchParams({ key }).toString()}`
}
