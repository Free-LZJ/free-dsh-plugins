/**
 * 邮件事件载荷：交出去的那封信长什么样，以及怎么从陌生输入里认出它。
 *
 * 单独成一个模块，是因为两个地方都要收窄它：连接器自己（条件、分类、动作），
 * 和流程图节点（`nodes.ts` 的 `mail.fetch`）。而连接器已经从 `nodes.ts` 取节点——
 * 把收窄器留在这里，两边引的是同一个函数，不形成运行时环。
 *
 * @module @free-lzj/dsh-mail/payload
 */

import type { MailIdentity, MailLocator } from './types.ts'

/**
 * 交出去的那封信，**必须可序列化**。
 *
 * 正文不在这里：它是整条链里唯一昂贵的一次 IMAP 往返，而大部分规则只看信头。真要用
 * 正文时由端口按身份再读一次（见 `MailPorts`）。
 */
export interface MailEventPayload {
  readonly accountName: string
  /** 这封信是谁；动作、分类与读正文都靠它，所以它随事件走完整条链。 */
  readonly identity: MailIdentity
  /**
   * 扫描时它坐在哪。
   *
   * 只用于展示（投递文案里写「在哪个目录」）和「原路放回」的目标，**不是**身份：
   * 规则把它移到别的目录之后，这里就过期了，所以动作从不用它去寻址。
   */
  readonly origin: MailLocator
  readonly from: { readonly address: string; readonly name?: string }
  readonly subject: string
  readonly date: string
  readonly headers: Readonly<Record<string, string>>
  readonly snippet: string
  readonly seen: boolean
  readonly flagged: boolean
  readonly hasAttachments: boolean
}

/** 认出载荷里的身份；形状不对就是 undefined。 */
export function asIdentity(value: unknown): MailIdentity | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const kind = record['kind']
  const accountId = record['accountId']
  const identity = record['value']
  if (kind !== 'message-id' && kind !== 'weak') return undefined
  if (typeof accountId !== 'string' || accountId === '') return undefined
  if (typeof identity !== 'string' || identity === '') return undefined
  return { accountId, kind, value: identity }
}

/** 认出载荷里的位置；只用于展示与「原路放回」，缺了不影响寻址。 */
export function asLocator(value: unknown): MailLocator | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const folder = record['folder']
  const uid = record['uid']
  const uidValidity = record['uidValidity']
  if (typeof folder !== 'string' || folder === '') return undefined
  if (typeof uid !== 'number' || !Number.isSafeInteger(uid) || uid <= 0) return undefined
  if (typeof uidValidity !== 'number' || !Number.isSafeInteger(uidValidity) || uidValidity < 0) return undefined
  return { folder, uid, uidValidity }
}

/** 把一个不认识的 payload 收窄成邮件事件；字段缺就返回 undefined。 */
export function asMailPayload(value: unknown): MailEventPayload | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const identity = asIdentity(record['identity'])
  const origin = asLocator(record['origin'])
  if (identity === undefined || origin === undefined) return undefined
  if (typeof record['subject'] !== 'string') return undefined
  const from = record['from']
  if (typeof from !== 'object' || from === null) return undefined
  const address = (from as Record<string, unknown>)['address']
  if (typeof address !== 'string') return undefined
  const name = (from as Record<string, unknown>)['name']
  return {
    accountName: typeof record['accountName'] === 'string' ? record['accountName'] : identity.accountId,
    identity,
    origin,
    from: { address, ...(typeof name === 'string' ? { name } : {}) },
    subject: record['subject'],
    date: typeof record['date'] === 'string' ? record['date'] : '',
    headers: typeof record['headers'] === 'object' && record['headers'] !== null
      ? record['headers'] as Record<string, string>
      : {},
    snippet: typeof record['snippet'] === 'string' ? record['snippet'] : '',
    seen: record['seen'] === true,
    flagged: record['flagged'] === true,
    hasAttachments: record['hasAttachments'] === true,
  }
}
