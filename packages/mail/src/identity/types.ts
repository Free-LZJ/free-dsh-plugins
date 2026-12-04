/**
 * 一封邮件的**身份**，以及它此刻的**位置**。
 *
 * IMAP 的 UID 是「目录内的序号」：同一封信换一个目录就换一个 UID，`uidValidity`
 * 一变整目录的 UID 全部作废。它天生是位置，不是身份。把它当身份存进任务，邮件一移动，
 * 所有引用就一起失效——这正是「打开来源找不到邮件」的根因。
 *
 * 所以这两件事在这里分开：
 * - {@link MailIdentity} 跟着信走（Message-ID；没有时退化成一个由头部算出的指纹）；
 * - {@link MailLocator} 跟着服务器走（目录 + UID + 代次），随时可以作废、重新解析。
 *
 * 任务、通知、面板 URL 只允许引用前者。谁需要坐标，谁就去问 Host 的解析服务。
 *
 * @module @free-lzj/dsh-mail/identity/types
 */

import type {
  MailIdentity, MailIdentityKind, MailLocator, MailResolution, MailSummary, ResolveVia,
} from '../types.ts'

export type { MailIdentity, MailIdentityKind, MailLocator, MailResolution, ResolveVia }

/** 任务 key 的前缀。v2 及以前是坐标 key，v3 起是身份 key。 */
const KEY_PREFIX = 'mail:v3'

/**
 * 身份 → 任务 key。
 *
 * 每一段都过 `encodeURIComponent`：Message-ID 里可能出现冒号，而 key 是用冒号分段
 * 的字符串，靠转义保证「按段解析」永远是对的。
 * @param identity - 身份。
 * @returns 形如 `mail:v3:message-id:acc-1:abc%40host` 的 key。
 */
export function identityKeyOf(identity: MailIdentity): string {
  return `${KEY_PREFIX}:${identity.kind}:${encodeURIComponent(identity.accountId)}:${encodeURIComponent(identity.value)}`
}

/**
 * 任务 key → 身份。
 *
 * 只认 v3。旧 key 不在这里兼容，也不做迁移：v2 key 里只有座位（目录 + uid），
 * 没有 Message-ID 就恢复不出身份，造一个假身份只会把「打开来源」引到错的地方。
 * 旧任务的这个入口随升级一起消失，读路径不接受两种形状并存。
 * @param key - 任务 key。
 * @returns 身份；不是 v3 key 时 undefined。
 */
export function identityOfKey(key: string): MailIdentity | undefined {
  const parts = key.split(':')
  if (parts.length !== 5 || parts[0] !== 'mail' || parts[1] !== 'v3') return undefined
  const kind = parts[2]
  if (kind !== 'message-id' && kind !== 'weak') return undefined
  const accountId = decode(parts[3])
  const value = decode(parts[4])
  if (accountId === undefined || value === undefined || accountId === '' || value === '') return undefined
  return { accountId, kind, value }
}

/** 解一段；坏转义当没解出来，而不是抛给调用方。 */
function decode(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  try {
    return decodeURIComponent(raw)
  } catch {
    return undefined
  }
}

/**
 * Message-ID 的规范形态：去掉协议要求的尖括号。
 *
 * IMAP 的 ENVELOPE 带着 `<id@host>`，而 `SEARCH HEADER message-id` 的参数是子串匹配，
 * 去掉尖括号两边都能对上。
 * @param raw - envelope 的 `messageId` 字段。
 * @returns 去掉尖括号的 id；缺失或为空时 undefined。
 */
export function bareMessageIdOf(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const bare = raw.replace(/^</, '').replace(/>$/, '').trim()
  return bare === '' ? undefined : bare
}

/**
 * 没有 Message-ID 时的退路：拿头部算一个指纹。
 *
 * 它**不是**身份，只是一个「大概能认出来」的弱标识，用来在找不到时给用户一个
 * 「可能是这封」的答案，并明确标注「定位可能不精确」。所以它不参与去重——
 * 拿它去重会把两封同主题同日期的信合并成一个任务。
 * @param input - 邮件头部里足够稳定的四件事。
 * @returns 16 位十六进制指纹。
 */
export function weakIdentityOf(input: {
  readonly accountId: string
  readonly from: string
  readonly date: string
  readonly subject: string
}): MailIdentity {
  const seed = [input.accountId, input.from.trim().toLowerCase(), input.date, input.subject.trim()].join('\u0000')
  const first = fnv1a(seed, 0x811c9dc5)
  const second = fnv1a(seed, 0x01000193)
  const hex = (value: number): string => (value >>> 0).toString(16).padStart(8, '0')
  return { accountId: input.accountId, kind: 'weak', value: hex(first) + hex(second) }
}

/**
 * 一行摘要的身份。
 *
 * 扫描时每一行都要记下身份，所以这是唯一的算法：扫描、投递、规则分诊都调它，
 * 免得多处各算一遍指纹、把同一封邮件算出两个身份。
 * @param accountId - 账号；同一个 Message-ID 出现在两个账号里是两封邮件。
 * @param summary - 扫描拿到的那一行。
 * @returns Message-ID 身份；摘要没带 Message-ID 时退化成头部指纹。
 */
export function identityOfSummary(
  accountId: string,
  summary: Pick<MailSummary, 'messageId' | 'from' | 'date' | 'subject'>,
): MailIdentity {
  const messageId = summary.messageId
  if (messageId !== undefined && messageId !== '') return { accountId, kind: 'message-id', value: messageId }
  return weakIdentityOf({
    accountId,
    from: summary.from.address,
    date: summary.date,
    subject: summary.subject,
  })
}

/** FNV-1a 32 位；比 `Math.random` 稳定，比引一个哈希库便宜。 */
function fnv1a(text: string, offset: number): number {
  let hash = offset
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}
