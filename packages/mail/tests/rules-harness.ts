/**
 * 规则测试的公共台子：把「一份规则目录 → 一台真引擎」只写一遍。
 *
 * 黄金路径与漂移检测都要它——前者跑 fixture，后者跑生产目录。两边必须用同一台引擎、
 * 同一套桩，否则「生产与 fixture 一致」这件事没有可比性。
 *
 * 边界刻意与生产一致：引擎、解析器、流程执行器、连接器全是真的，假的只有外部世界
 * （IMAP、模型、会话、通知）。
 *
 * @module @free-lzj/dsh-mail/tests/rules-harness
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineAction, fillTemplate, TaskEngine } from '@free-lzj/dsh-decision'
import type { FlowContext, FlowNode, FlowNodeSpec, TaskConnector } from '@free-lzj/dsh-decision'

import { createMailConnector, MAIL_EVENT, type LlmLike, type MailEventPayload, type MailOpsLike } from '../src/connector.ts'
import { identityKeyOf, type MailIdentity, type MailLocator } from '../src/identity/types.ts'
import { DEFAULT_CONFIG } from '../src/triage/config.ts'

/**
 * 流程变量转成模板能填的那一份字符串表。
 *
 * 流程变量的值是 unknown（连接器写进去的可能是数字、布尔、对象），而模板只认字符串。
 * 生产里两处对得上，是因为动作拿到的 TaskContext.vars 本来就是字符串表；这台子里的
 * 桩节点拿的是 FlowContext.vars，所以就地摊一次，不把类型放宽到公共签名上。
 * @param vars - 这一轮的流程变量。
 * @returns 同名的字符串表；非字符串的值按空串处理。
 */
function asText(vars: Readonly<Record<string, unknown>>): Readonly<Record<string, string>> {
  return Object.fromEntries(Object.entries(vars).map(([name, value]) => [name, typeof value === 'string' ? value : '']))
}

/** fixture 根目录（脱敏后的生产规则）。 */
export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rules')

/** 场景里一个动作的记账。 */
export interface ActionEntry {
  readonly kind: string
  readonly title?: string
}

/** 只看动作：读正文的次数取决于条件求值，不是规则的一部分。 */
export function acts(log: readonly string[]): string[] {
  return log.filter(item => !item.startsWith('fetch:'))
}

/** 邮箱里的 @：拼出来而不是写字面。 */
export const AT = String.fromCharCode(64)

/**
 * 各场景的发件人。
 *
 * 规则里的条件判的就是这个（`from` 按地址/域名的子串匹配，GitHub 那条看 github.com），
 * 所以脱敏之后仍要能一眼看出「这封信从谁那儿来」。
 */
export const SENDER = {
  /** 我主动订阅的刊物：mail.yml 的订阅分支看 news.example。 */
  subscribe: 'weekly' + AT + 'news.example',
  /** 群发营销：从哪儿来不重要，靠 precedence + list-unsubscribe 两个头认。 */
  promo: 'promo' + AT + 'shop.example',
  /** GitHub 通知：mail-new.yml 的 GitHub 分支看 github.com。 */
  github: 'notifications' + AT + 'github.com',
  /** Jira 转发：与 fixture 里改用的域名对应。 */
  jira: 'jira-a' + AT + 'example-jira.com',
  /** 剩下的人。 */
  person: 'someone' + AT + 'example.org',
} as const

/**
 * 造一个「这封信」的身份：Message-ID 里带着 uid，测试里一眼看得出是哪一封。
 * @param uid - 测试给这封信编的号。
 * @param accountId - 收件账号；默认就是台子里那个。
 * @returns 带 Message-ID 的身份。
 */
export function identityOfUid(uid: number, accountId = 'qq'): MailIdentity {
  return { accountId, kind: 'message-id', value: 'm' + String(uid) + '@example.test' }
}

/**
 * 造一个「这封信现在在哪儿」：目录 + 目录内序号。
 * @param uid - 目录内的序号。
 * @param folder - 目录；默认收件箱。
 * @returns 位置。
 */
export function originOfUid(uid: number, folder = 'INBOX'): MailLocator {
  return { folder, uid, uidValidity: 1 }
}

/**
 * 从身份里取回测试编的号。
 * @param identity - 身份。
 * @returns 编号；认不出来时是 0（正文自然是空的）。
 */
function uidOf(identity: MailIdentity): number {
  const matched = /m(\d+)@/.exec(identity.value)
  return matched === null ? 0 : Number(matched[1])
}

/**
 * 一封读出来的正文。
 * @param uid - 这封信的编号。
 * @param text - 正文。
 * @returns 详情；只填规则会读到的那几项。
 */
function detailOf(uid: number, text: string) {
  return {
    ...originOfUid(uid),
    accountId: 'qq',
    subject: '主题',
    from: { address: SENDER.person },
    date: '2026-11-10T00:00:00Z',
    seen: false,
    flagged: false,
    hasAttachments: false,
    snippet: text.slice(0, 80),
    headers: {},
    to: [],
    cc: [],
    text,
    attachments: [],
    truncated: false,
  }
}

/** 一台记账的邮件服务：正文按 uid 给，动作按顺序进 log。 */
export function ops(log: string[], bodies: Readonly<Record<number, string>>): MailOpsLike {
  return {
    async readMail(identity) {
      const uid = uidOf(identity)
      const text = bodies[uid] ?? ''
      log.push('fetch:' + String(uid))
      return { state: 'found', via: 'scan', locator: originOfUid(uid), detail: detailOf(uid, text) }
    },
    async listMailboxes() {
      return []
    },
    async ensureFolder(_accountId, path) {
      log.push('ensure:' + path)
      return { ok: true, path }
    },
    async applyAction(_identity, op) {
      log.push(op.op === 'move' ? 'move→' + op.targetFolder : op.op)
      return { ok: true, applied: 1 }
    },
  }
}

/** 一台假的模型服务：不管问什么都答同一个标签。 */
export function llm(answer: string): LlmLike {
  return {
    async prepareCall() {
      return {
        config: {},
        stream() {
          return (async function* () {
            yield { type: 'text-delta', text: answer }
          })()
        },
      }
    },
  }
}

/** 生产里由 DSH 连接器提供的两个动作；这里用桩，只记下被调用。 */
export function dshActions(log: ActionEntry[], options: { readonly waitForSession?: boolean }): TaskConnector {
  /**
   * `dedupe` 的桩：真实现住在工作台（`workbench/src/abilities/nodes.ts`），会写
   * `$DSH_HOME/dsh-workbench/dispatch-book.json`。这里只需要**判重这件事本身**是对的，
   * 好在同一台引擎里把「新一轮」「同一轮」两条出边都走到；跨进程持久化不是门禁要测的。
   */
  const dispatched = new Map<string, number | null>()
  const dedupe: FlowNode = {
    type: 'dedupe',
    label: '按轮次判重（桩）',
    group: 'action',
    sideEffect: true,
    outputs: [{ key: 'duplicate', label: '是否重复' }, { key: 'round', label: '这一轮的轮次' }],
    async run(spec: FlowNodeSpec, context: FlowContext) {
      const config = (spec.config ?? {}) as {
        key?: string
        round?: string
        whenNew?: string
        whenDuplicate?: string
      }
      const vars = asText(context.vars)
      const key = fillTemplate(config.key ?? '', vars)
      const raw = fillTemplate(config.round ?? '', vars)
      const incoming = raw === '' ? null : Number(raw)
      const known = dispatched.get(key)
      const fresh = known === undefined
        ? true
        : incoming === null
          ? false
          : known === null
            ? true
            : incoming > known
      if (fresh) dispatched.set(key, incoming ?? known ?? null)
      const target = fresh ? config.whenNew : config.whenDuplicate
      return {
        ok: true,
        detail: '桩：判重',
        output: { duplicate: fresh ? 'no' : 'yes', round: raw },
        ...(target === undefined ? {} : { next: [target] }),
      }
    },
  }
  const record = (kind: string) => async (spec: unknown, context: {
    readonly vars?: Readonly<Record<string, string>>
    readonly signal?: Readonly<Record<string, unknown>>
  }) => {
    const config = spec as { title?: string; titleTemplate?: string; awaitSession?: unknown; timeoutMinutes?: number }
    const raw = config.title ?? config.titleTemplate
    // 模板由动作自己填（生产里也是 dsh 连接器填的，引擎不替它填）。
    const title = typeof raw === 'string' ? fillTemplate(raw, context.vars) : undefined
    // 被唤醒的那一轮：会话早就建好了，这一轮只报告结果，**不能再建一次**。
    // 唤醒载荷是整轮可见的（runner 把 signal 挂在这次 runChain 上），所以只有「自己就是
    // 被唤醒的那一格」的动作才去读它——notify 这类动作照常执行。
    if (kind === 'session' && context.signal !== undefined) {
      log.push({ kind: kind + '-resume' })
      return { ok: true, detail: '桩：等的事已经结束' }
    }
    log.push({ kind, ...(title === undefined ? {} : { title }) })
    if (kind === 'session' && options.waitForSession === true && config.awaitSession !== undefined) {
      const timeout = config.timeoutMinutes
      const dueAt = timeout === undefined ? undefined : new Date(Date.now() + timeout * 60_000).toISOString()
      return {
        ok: true,
        detail: '桩：派发成功，等它干完',
        wait: {
          on: 'event' as const,
          token: 'session:stub-1',
          detail: '等会话结束',
          ...(dueAt === undefined ? {} : { dueAt }),
          resume: { ended: true },
        },
      }
    }
    return { ok: true, detail: '桩：做完了' }
  }
  return {
    id: 'dsh',
    label: 'DSH（桩）',
    directions: ['out'],
    implemented: true,
    triggers: [],
    actions: [
      defineAction({ kind: 'notify', label: '通知', sideEffect: false, run: record('notify') as never }),
      defineAction({ kind: 'session', label: '建会话', sideEffect: true, run: record('session') as never }),
    ],
    nodes: [dedupe],
    judge: {
      conditions: { get: () => undefined },
      plan: () => ({ context: () => ({}), readBody: async () => '' }),
    } as never,
    vocabulary: { normalizeCondition: () => undefined, normalizeAction: () => undefined } as never,
    defaultRules: '',
    decisionConfig: () => ({
      enabled: true,
      dryRun: false,
      undoWindowSeconds: 0,
      runHistoryLimit: 500,
      runRetentionDays: 30,
    }),
  }
}

/**
 * 造一封邮件事件。
 * @param identity - 这封信是谁（不随移动而变）。
 * @param over - 其余载荷字段，按需要盖。
 * @returns 引擎能收的事件。
 */
export function mailEvent(
  identity: MailIdentity,
  over: Partial<MailEventPayload> = {},
): { type: string; source: string; dedupeKey: string; payload: MailEventPayload } {
  const payload: MailEventPayload = {
    accountName: '工作邮箱',
    identity,
    origin: originOfUid(uidOf(identity)),
    from: { address: SENDER.person },
    subject: '一封邮件',
    date: '2026-11-10T00:00:00Z',
    headers: {},
    snippet: '',
    seen: false,
    flagged: false,
    hasAttachments: false,
    ...over,
  }
  return {
    type: MAIL_EVENT,
    source: 'mail',
    dedupeKey: identityKeyOf(payload.identity),
    payload,
  }
}

/** 起引擎的参数。 */
export interface BootOptions {
  readonly answer?: string
  readonly bodies?: Readonly<Record<number, string>>
  /** 桩会话要不要模拟「派发后挂起等它干完」；默认不挂起，一次跑完。 */
  readonly waitForSession?: boolean
}

/** 目录里哪些子目录装规则：引擎从 home 的这三处加载。 */
const AREAS = ['events', 'workflows', 'flows'] as const

/**
 * 把一份规则目录（`events/`、`workflows/`、`flows/` 下的 yml）拷进临时 home。
 *
 * 只认 yml：规则目录里还有 `tasks.json`、`runs.json`、`tasks.db` 这些运行期数据，
 * 它们不是规则，也不该被测试读到。
 * @param source - 规则目录（只读）。
 * @param into - 临时 home。
 */
function copyRules(source: string, into: string): void {
  for (const area of AREAS) {
    const from = join(source, area)
    if (!existsSync(from)) continue
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.yml')) continue
      const target = join(into, area, entry.name)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, readFileSync(join(from, entry.name), 'utf8'), 'utf8')
    }
  }
}

/**
 * 用一份规则目录起一台真引擎。
 * @param source - 规则目录（只读；会被拷进临时 home，绝不写回）。
 * @param options - 假的外部世界怎么应答。
 * @returns 引擎与两本账。
 */
export async function bootFrom(source: string, options: BootOptions = {}) {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-rules-boot-')))
  copyRules(source, home)
  const mailLog: string[] = []
  const actionLog: ActionEntry[] = []
  const config = {
    ...DEFAULT_CONFIG,
    model: options.answer === undefined ? '' : 'test/model',
    undoWindowSeconds: 0,
  }
  const engine = new TaskEngine({ home, config: () => config, warn: () => undefined })
  engine.register(dshActions(actionLog, { waitForSession: options.waitForSession === true }))
  engine.register(createMailConnector({
    mail: ops(mailLog, options.bodies ?? {}),
    config: () => config,
    ...(options.answer === undefined ? {} : { llm: () => llm(options.answer ?? '') }),
    log: () => undefined,
    warn: () => undefined,
  }))
  await engine.start()
  return { engine, mailLog, actionLog, home }
}

/**
 * 用 fixture 起一台真引擎。
 * @param options - 假的外部世界怎么应答。
 * @returns 引擎与两本账。
 */
export async function boot(options: BootOptions = {}) {
  return bootFrom(FIXTURES, options)
}
