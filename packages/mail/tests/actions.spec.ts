/**
 * 邮件域的四个动作里会改坐标的那两个：move 与 archive。
 *
 * 一个移动会给邮件在目标文件夹里**新的 UID**，所以「撤销」不能拿事件里的原坐标
 * 往回搬——那既不报错也不生效，界面会报「回滚成功」而邮件还在原处。这两个用例
 * 守的就是撤销必须使用移动答回来的新位置，拿不到就明确失败。
 *
 * @module @free-lzj/dsh-mail/tests/actions
 */

import { describe, expect, it } from 'vitest'
import type { TaskContext } from '@free-lzj/dsh-decision'
import { mailActions } from '../src/connector.ts'
import type { MailOpsLike } from '../src/connector.ts'

/** 一次 applyAction 的入参，测试里直接比对。 */
type Action = Record<string, unknown>

/** 一个记下每次改动、可以照脚本回答的邮件端口。 */
function mailOps(options: {
  /** 移动答回来的新位置；缺省表示服务器没给（缺 UIDPLUS）。 */
  readonly moved?: readonly { readonly folder: string; readonly uid: number }[]
  /** 撤销时让服务器拒绝。 */
  readonly refuseBack?: boolean
  /** 账号声明的归档文件夹。 */
  readonly archive?: string
} = {}): { mail: MailOpsLike; calls: Action[] } {
  const calls: Action[] = []
  const mail: MailOpsLike = {
    fetchDetail: async () => undefined,
    listMailboxes: async () => options.archive === undefined
      ? []
      : [{ path: options.archive, specialUse: '\\Archive' }],
    ensureFolder: async (_accountId, path) => ({ ok: true, path }),
    applyAction: async (action) => {
      const one = action as Action
      calls.push(one)
      if (options.refuseBack === true && one['targetFolder'] === 'INBOX') {
        return { ok: false, code: 'imap_rejected', message: '服务器拒绝了' }
      }
      return options.moved === undefined
        ? { ok: true, applied: 1 }
        : { ok: true, applied: 1, moved: options.moved }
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
        accountId: 'acc',
        folder: 'INBOX',
        uid: 7,
        subject: 'Hi',
        from: { address: '[REDACTED]' },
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
  it('用移动答回来的新坐标搬回去，而不是事件里的原坐标', async () => {
    const { mail, calls } = mailOps({ moved: [{ folder: 'Trash', uid: 104 }] })
    const outcome = await run('move', { folder: 'Trash' }, mail)
    expect(outcome.ok).toBe(true)
    expect(outcome.detail).toBe('已移动到「Trash」')
    expect(calls[0]).toMatchObject({ op: 'move', folder: 'INBOX', uids: [7], targetFolder: 'Trash' })

    await outcome.undo?.()
    // 邮件现在在 Trash 里 uid 104；拿 INBOX 的 7 去搬，服务器什么也找不到。
    expect(calls[1]).toMatchObject({ op: 'move', folder: 'Trash', uids: [104], targetFolder: 'INBOX' })
  })

  it('服务器没给新位置时明确失败，而不是假装搬回去了', async () => {
    const { mail } = mailOps()
    const outcome = await run('move', { folder: 'Trash' }, mail)
    await expect(outcome.undo?.()).rejects.toThrow('缺 UIDPLUS')
  })

  it('撤销被服务器拒绝时把原因抛出去', async () => {
    const { mail } = mailOps({ moved: [{ folder: 'Trash', uid: 104 }], refuseBack: true })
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
  it('用账号声明的 \\Archive，撤销同样按新坐标搬回原文件夹', async () => {
    const { mail, calls } = mailOps({ moved: [{ folder: 'Archive', uid: 200 }], archive: 'Archive' })
    const outcome = await run('archive', {}, mail)
    expect(outcome.ok).toBe(true)
    expect(outcome.detail).toBe('已归档到「Archive」')
    expect(calls[0]).toMatchObject({ op: 'move', folder: 'INBOX', uids: [7], targetFolder: 'Archive' })

    await outcome.undo?.()
    expect(calls[1]).toMatchObject({ op: 'move', folder: 'Archive', uids: [200], targetFolder: 'INBOX' })
  })

  it('账号没有声明归档文件夹时判配置失败', async () => {
    const { mail, calls } = mailOps()
    const outcome = await run('archive', {}, mail)
    expect(outcome.ok).toBe(false)
    expect(outcome.failure).toBe('config')
    expect(calls).toEqual([])
  })

  it('规则里写了 folder 就用它，不去问账号', async () => {
    const { mail, calls } = mailOps({ moved: [{ folder: '旧邮件', uid: 201 }] })
    const outcome = await run('archive', { folder: '旧邮件' }, mail)
    expect(outcome.ok).toBe(true)
    expect(calls[0]).toMatchObject({ targetFolder: '旧邮件' })
  })
})