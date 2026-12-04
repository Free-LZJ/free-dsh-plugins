/**
 * 邮件域的四个动作里会改位置的那两个：move 与 archive。
 *
 * 移动只是换了个座位——信还是那一封。所以撤销不需要服务器回什么新位置：拿同一个
 * 身份搬回事件里记着的原目录就行。旧实现靠移动答回来的新 UID 往回搬，服务器不给
 * （缺 UIDPLUS）就声称撤销失败；这两个用例钉住的是「身份不随移动而变」。
 *
 * @module @free-lzj/dsh-mail/tests/actions
 */

import { describe, expect, it } from 'vitest'
import type { TaskContext } from '@free-lzj/dsh-decision'
import { mailActions } from '../src/connector.ts'
import type { MailOpsLike } from '../src/connector.ts'
import type { MailIdentity, MailLocator, MailOp } from '../src/types.ts'

/** 一次 applyAction 的入参，测试里直接比对。 */
interface Call {
  readonly identity: MailIdentity
  readonly op: MailOp
}

/** 测试里那封信：身份与座位都写死，好比对。 */
const IDENTITY: MailIdentity = { accountId: 'acc', kind: 'message-id', value: 'm7@example.test' }
const ORIGIN: MailLocator = { folder: 'INBOX', uid: 7, uidValidity: 1 }

/** 一个记下每次改动、可以照脚本回答的邮件端口。 */
function mailOps(options: {
  /** 撤销时让服务器拒绝。 */
  readonly refuseBack?: boolean
  /** 账号声明的归档文件夹。 */
  readonly archive?: string
} = {}): { mail: MailOpsLike; calls: Call[] } {
  const calls: Call[] = []
  const mail: MailOpsLike = {
    readMail: async () => ({ state: 'gone', reason: 'deleted' }),
    listMailboxes: async () => options.archive === undefined
      ? []
      : [{ path: options.archive, specialUse: '\\Archive' }],
    ensureFolder: async (_accountId, path) => ({ ok: true, path }),
    applyAction: async (identity, op) => {
      calls.push({ identity, op })
      if (options.refuseBack === true && op.op === 'move' && op.targetFolder === 'INBOX') {
        return { ok: false, code: 'imap_rejected', message: '服务器拒绝了' }
      }
      return { ok: true, applied: 1 }
    },
  }
  return { mail, calls }
}

/** 一个「这封邮件在 INBOX 里 uid 7」的上下文。 */
function contextOf(mail: MailOpsLike): TaskContext {
  return {
    task: {} as never,
    event: {
      id: 'event-1',
      kind: 'mail:new',
      at: '2026-01-01T00:00:00.000Z',
      payload: {
        accountName: '工作邮箱',
        identity: IDENTITY,
        origin: ORIGIN,
        subject: 'Hi',
        from: { address: '[REDACTED]' },
        date: '2026-01-01T00:00:00.000Z',
        headers: {},
        snippet: '',
        seen: false,
        flagged: false,
        hasAttachments: false,
      },
    } as never,
    vars: {},
    node: { id: 'n', kind: 'move' },
    ports: { mail },
    now: new Date('2026-01-01T00:00:00.000Z'),
    log: () => {},
  } as TaskContext
}

/** 跑一次动作节点：声明是一段规则配置，所以按 `never` 递给那个收窄过的类型。 */
async function run(kind: 'move' | 'archive', spec: Record<string, unknown>, mail: MailOpsLike) {
  const node = mailActions().find(one => one.kind === kind)
  if (node === undefined) throw new Error(`没有 ${kind} 动作`)
  return await node.run({ kind, ...spec } as never, contextOf(mail))
}

describe('move 的撤销', () => {
  it('搬过去按身份 + 目标目录，搬回来按同一个身份 + 原目录', async () => {
    const { mail, calls } = mailOps()
    const outcome = await run('move', { folder: 'Trash' }, mail)
    expect(outcome.ok).toBe(true)
    expect(outcome.detail).toBe('已移动到「Trash」')
    expect(calls[0]).toEqual({ identity: IDENTITY, op: { op: 'move', targetFolder: 'Trash' } })

    await outcome.undo?.()
    expect(calls[1]).toEqual({ identity: IDENTITY, op: { op: 'move', targetFolder: 'INBOX' } })
  })

  it('服务器不回新位置也不影响撤销——身份没变', async () => {
    const { mail, calls } = mailOps()
    const outcome = await run('move', { folder: 'Trash' }, mail)
    await outcome.undo?.()
    expect(calls).toHaveLength(2)
    expect(calls[1]?.op).toEqual({ op: 'move', targetFolder: 'INBOX' })
  })

  it('撤销被服务器拒绝时把原因抛出去', async () => {
    const { mail } = mailOps({ refuseBack: true })
    const outcome = await run('move', { folder: 'Trash' }, mail)
    await expect(outcome.undo?.()).rejects.toThrow('服务器拒绝了')
  })

  it('缺目标文件夹时判配置失败，不动邮箱', async () => {
    const { mail, calls } = mailOps()
    const outcome = await run('move', {}, mail)
    expect(outcome.ok).toBe(false)
    expect(outcome.failure).toBe('config')
    expect(calls).toEqual([])
  })
})

describe('archive 的撤销', () => {
  it('用账号声明的 \\Archive，撤销按同一个身份搬回原目录', async () => {
    const { mail, calls } = mailOps({ archive: 'Archive' })
    const outcome = await run('archive', {}, mail)
    expect(outcome.ok).toBe(true)
    expect(outcome.detail).toBe('已归档到「Archive」')
    expect(calls[0]).toEqual({ identity: IDENTITY, op: { op: 'move', targetFolder: 'Archive' } })

    await outcome.undo?.()
    expect(calls[1]).toEqual({ identity: IDENTITY, op: { op: 'move', targetFolder: 'INBOX' } })
  })

  it('账号没有声明归档文件夹时判配置失败', async () => {
    const { mail, calls } = mailOps()
    const outcome = await run('archive', {}, mail)
    expect(outcome.ok).toBe(false)
    expect(outcome.failure).toBe('config')
    expect(calls).toEqual([])
  })

  it('规则里写了 folder 就用它，不去问账号', async () => {
    const { mail, calls } = mailOps()
    const outcome = await run('archive', { folder: '旧邮件' }, mail)
    expect(outcome.ok).toBe(true)
    expect(calls[0]?.op).toEqual({ op: 'move', targetFolder: '旧邮件' })
  })
})
