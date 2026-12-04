/**
 * 「打开某一封」的小信箱。
 *
 * 看板的执行流程图点到邮件节点时，要跳到邮件面板的那一封。面板本身是个 iframe
 * 文档：能决定它看哪一封的只有地址，而地址只在渲染时才算得出来。所以这里只存
 * 一个待办的任务 key，`MailPanel` 订阅它、把它拼进 iframe 地址；地址里只有身份，
 * 位置由面板自己问 `/dsh-mail/locate`——邮件移过目录也照样打得开。
 *
 * @module @free-lzj/dsh-mail/client/focus
 */

import { identityOfKey } from '../identity/types.ts'

/**
 * 这个任务 key 指的是一封邮件吗。
 *
 * 浏览器半边不能 import Host 运行时，但 `identity/types.ts` 只有类型和纯函数，
 * 两边共用同一份 key 语法：判得准，也不必在这里抄一遍解析。
 * @param key - 任务 key。
 * @returns 是邮件身份就是 true。
 */
export function isMailKey(key: string): boolean {
  return identityOfKey(key) !== undefined
}

let pending: string | undefined
const listeners = new Set<() => void>()

/** 记下要打开的那一封，面板会跟着换 iframe 地址。 */
export function focusMail(key: string): void {
  pending = key
  for (const listener of [...listeners]) listener()
}

/** 当前待办的那一封的 key；已经打开过就是 undefined。 */
export function currentFocus(): string | undefined {
  return pending
}

/**
 * 面板已经把这一封交给地址之后清掉。
 *
 * 不清的话，每次重新打开面板都会再试一次同一封——那封邮件早被移动或删掉时，
 * 用户会反复看到一条「找不到」，而错其实只发生了一次。
 */
export function clearFocus(): void {
  if (pending === undefined) return
  pending = undefined
  for (const listener of [...listeners]) listener()
}

/** 订阅 focus 变化；返回退订。 */
export function subscribeFocus(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
