/**
 * 会话的短写法（浏览器半边用）：短 id，以及「有标题用标题、没标题用短 id」这个
 * 命名规则。看板、注意力队列和运行台账共用它，别在各自的行里再拼一次。
 *
 * 与 `@free-lzj/dsh-decision` 的 `shortSessionId` 同规则：会话 id 是
 * `session-<uuid>`，前 8 位永远是 `session-`，按 8 位截出来只剩「session-」，
 * 看不出是哪一条。
 *
 * 为什么不直接 import decision 的那个：浏览器半边把依赖**整包内联**进 `lib/client.js`
 * （workbench 的 tsdown 配置对平台模块之外一律 alwaysBundle），而 decision 是 Node 库。
 * 规则一致性由 `tests/session-label.client.spec.ts` 与 decision 逐位比对钉住。
 *
 * @module @free-lzj/dsh-workbench/client/session-label
 */

import type { RunningSession } from '../protocol.ts'
import type { Translate } from './locales.ts'

/** 会话 id 露多少位。正好越过 `session-` 前缀，够认出 uuid 的前 8 位。 */
const SHORT_SESSION_CHARS = 16

/**
 * 会话 id 的短写法。
 * @param sessionId - 完整会话 id（`session-<uuid>`）。
 * @returns 前 {@link SHORT_SESSION_CHARS} 位；短于该长度的原样返回。
 */
export function shortSessionId(sessionId: string): string {
  return sessionId.slice(0, SHORT_SESSION_CHARS)
}

/**
 * Name one session without ever showing a bare UUID.
 * @param session - the session row.
 * @param t - the translate seat.
 * @returns the stored title, or a short id inside a sentence.
 */
export function sessionLabel(session: RunningSession, t: Translate): string {
  const title = session.title.trim()
  if (title !== '') return title
  return t('unnamedSession', { id: shortSessionId(session.sessionId) })
}
