/**
 * 会话 id 的短写法。
 *
 * 会话 id 是 `session-<uuid>`，**前 8 位永远只有 `session-`**——按 8 位截短之后，
 * 看板上写的是「等会话 session- 干完」，日志里写的是「会话 session- 没能登记到工作区」，
 * 两句都看不出是哪一条。取前 16 位既够辨认，又不会把整条 uuid 铺满一行。
 *
 * 唯一的落点：看板节点 detail、工具返回、日志都从这里取，不要再各自 slice。
 *
 * @module @free-lzj/dsh-decision/task/short-id
 */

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
