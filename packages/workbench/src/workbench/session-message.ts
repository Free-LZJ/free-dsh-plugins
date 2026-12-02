/**
 * 投给会话的消息：宿主认的形状，以及从会话表层读回复。
 *
 * 这些函数单独成文件是因为两条路都要用（连接器动作与工作台会话端口），而它们
 * 各自又都要碰宿主对消息事件的硬校验——放一起才不会有一边忘了补 `kind`。
 *
 * @module @free-lzj/dsh-workbench/workbench/session-message
 */

import { randomUUID } from 'node:crypto'

/** 会话表层事件：只用得到类型判别与载荷。 */
export interface SessionSurfaceEventLike {
  readonly type?: string
  readonly data?: unknown
}

/**
 * 补上会话消息的来源判别 `kind`。
 *
 * 宿主对每条消息的 `source.kind` 有硬校验（`assertMessageEventShape`）：缺了就抛
 * `message has invalid source`，**这条会话从此读不出来**——转述动作只是读一下别人的
 * 会话，就被我们自己投进去的那条非法消息炸掉了（`session event at seq 9 message has
 * invalid source`）。所以投递与插话都从这里过一遍，别各自拼 source。
 *
 * 我们自己的出处（哪个任务投的、是 followup 还是 steer）作为附加字段一起带上：宿主
 * 自己的 `user-rpc` 也是 `{ kind: 'user', ... }` 这个形状。调用方显式写了 `kind`
 * 就照它说的办（例如以后要投成 `agent-message`）。
 * @param source - 调用方想记的出处；可以什么都不写。
 * @returns 一定能通过宿主校验的来源对象。
 */
export function messageSource(source?: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const copy: Record<string, unknown> = { ...(source ?? {}) }
  const declared = copy['kind']
  delete copy['kind']
  return { kind: typeof declared === 'string' && declared !== '' ? declared : 'user', ...copy }
}

/** 一条投给会话的用户消息（宿主认的形状）。 */
export interface UserMessageLike {
  readonly id: string
  readonly role: 'user'
  readonly content: readonly { readonly type: 'text'; readonly text: string }[]
  readonly source: Readonly<Record<string, unknown>>
}

/**
 * 造一条宿主认得的用户消息。
 *
 * 宿主对日志里的每条 `user/message` 都做「已识别消息」校验：`data` 本身就是消息，
 * 必有非空字符串 `id`（`assertMessageEventShape`：`lacks an identified message`）。
 * 少了 id 投递当场不报错，但那条会话从此读不出来——转述只是读一下就炸。所以这里
 * 镜像宿主的 `createUserMessage`：id 用 `randomUUID`。
 * @param text - 要说的话。
 * @param source - 出处；经 {@link messageSource} 补 `kind`。
 * @returns 可以直接交给 `agent.followup` / `agent.steer` 的消息。
 */
export function userMessage(text: string, source?: Readonly<Record<string, unknown>>): UserMessageLike {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: messageSource(source),
  }
}

/** 把消息内容里的文本块拼起来（等价于宿主 `extractTextContent`，不引它的依赖）。 */
export function blocksText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .map(block => (typeof block === 'object' && block !== null && (block as { type?: unknown }).type === 'text'
      ? (block as { text?: unknown }).text
      : undefined))
    .filter((text): text is string => typeof text === 'string')
    .join('')
}

/**
 * 表层事件里最后一条助手回复。
 * @param events - `readSurface` 给的事件表。
 * @returns 文本；这一轮还没回复过就是 undefined。
 */
export function lastAssistantText(events: readonly SessionSurfaceEventLike[]): string | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type !== 'assistant/message') continue
    const message = (event.data as { message?: { content?: unknown } } | undefined)?.message
    const text = blocksText(message?.content).trim()
    if (text !== '') return text
  }
  return undefined
}
