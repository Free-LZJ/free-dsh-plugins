/**
 * 试跑（`POST /dsh-workbench/rules/test`）的保真度。
 *
 * 试跑的全部价值在于「答案与真实运行一致」。它曾经不一致：载荷里的 `headers` 被写成
 * 空对象，于是每条依赖邮件头的条件（GitHub 的 `list-id`、`to`/`cc`）在试跑里恒不
 * 成立——真实跑会走 `call-github` 的一封 CI 通知，试跑回答「走 call-mail」。而且失败
 * 原因被统一写成「模型分类未参与试跑」，把「头没读到」误报成「模型没算」。
 *
 * 这两个断言都在这里：载荷要用真实的头，原因要指名是哪一条条件挡住的。
 *
 * 试跑现在只收一个不透明的 key：核心不认识账号/目录/uid，信怎么读回来是邮件插件的事。
 *
 * @module @free-lzj/dsh-mail/tests/trial
 */

import { describe, expect, it } from 'vitest'
import type { ActionSpecLike, ConditionSpecLike, Rule, TaskTestAnswer } from '@free-lzj/dsh-decision'
import { createMailConnector, type MailConnectorDeps } from '../src/connector.ts'
import { identityKeyOf } from '../src/identity/types.ts'
import { DEFAULT_CONFIG } from '../src/triage/config.ts'
import type { MailDetail } from '../src/types.ts'

/** 这封信的身份。 */
const IDENTITY = { accountId: 'm7a92a94fe2267a9', kind: 'message-id', value: 'm1480@example.test' } as const

/** 一封 GitHub CI 通知：发件人、头、摘要都按现场那封写。 */
function githubDetail(overrides: Partial<MailDetail> = {}): MailDetail {
  return {
    accountId: 'm7a92a94fe2267a9',
    folder: 'INBOX',
    uid: 1480,
    uidValidity: 1763311123,
    subject: '[Free-LZJ/dsh-sidenote] Run failed: CI - main (3b5d6d8)',
    from: { name: 'alice', address: 'runner' + String.fromCharCode(64) + 'github.com' },
    date: '2026-11-23T09:06:22.000Z',
    seen: true,
    flagged: false,
    hasAttachments: false,
    snippet: '',
    headers: {
      'list-id': 'Free-LZJ/dsh-sidenote <dsh-sidenote.Free-LZJ.github.com>',
      precedence: 'list',
      'x-github-reason': 'ci_activity',
      to: '"Free-LZJ/dsh-sidenote" <dsh-sidenote' + String.fromCharCode(64) + 'googlegroups.com>',
    },
    to: [],
    cc: [],
    text: 'CI failed',
    attachments: [],
    truncated: false,
    ...overrides,
  }
}

/** 只用得到一个读信口的假端口。 */
function depsOf(detail: MailDetail | undefined): MailConnectorDeps {
  return {
    mail: {
      readMail: async () =>
        detail === undefined
          ? { state: 'gone', reason: 'deleted' }
          : {
              state: 'found',
              via: 'scan',
              locator: { folder: detail.folder, uid: detail.uid, uidValidity: detail.uidValidity },
              detail,
            },
      listMailboxes: async () => [],
      ensureFolder: async () => ({ ok: true, path: 'x' }),
      applyAction: async () => ({ ok: true, applied: 1 }),
    },
    config: () => DEFAULT_CONFIG,
    log: () => {},
    warn: () => {},
  }
}

/** 组一条规则；`when` / `then` 是 YAML 读出来的裸对象。 */
function rule(
  id: string,
  when: readonly Record<string, unknown>[],
  then: readonly Record<string, unknown>[] = [],
): Rule<ConditionSpecLike, ActionSpecLike> {
  return {
    id,
    name: id,
    enabled: true,
    priority: 0,
    when: when as unknown as readonly ConditionSpecLike[],
    then: then as unknown as readonly ActionSpecLike[],
  }
}

/** 跑一次试跑，把「没能跑」变成测试失败。 */
async function trial(detail: MailDetail | undefined, rules: readonly Rule<ConditionSpecLike, ActionSpecLike>[]): Promise<TaskTestAnswer & { ok: true }> {
  const answer = await createMailConnector(depsOf(detail)).test?.({ key: identityKeyOf(IDENTITY) }, rules)
  if (answer === undefined || !answer.ok) throw new Error('试跑没能跑起来')
  return answer
}

describe('试跑的载荷', () => {
  it('用真实邮件头判断 list-id，而不是空对象', async () => {
    const answer = await trial(githubDetail(), [
      rule('call-github', [{ kind: 'from', any: ['github.com'] }, { kind: 'header', name: 'list-id' }], [{ kind: 'markRead' }]),
      rule('call-mail', [], [{ kind: 'notify' }]),
    ])
    expect(answer.result.ruleId).toBe('call-github')
    expect(answer.result.attempts[0]).toMatchObject({ matched: true, reason: '条件全部成立' })
    // 真实事件里这封邮件会命中 github 那条，兜底不该被选中。
    expect(answer.result.attempts[1]?.matched).toBe(true)
  })

  it('to / cc 条件也读真实头', async () => {
    const answer = await trial(githubDetail(), [
      rule('by-recipient', [{ kind: 'to', any: ['dsh-sidenote'] }]),
    ])
    expect(answer.result.ruleId).toBe('by-recipient')
  })

  it('详情没有头时判为不成立，而不是崩掉', async () => {
    const answer = await trial(githubDetail({ headers: {} }), [rule('call-github', [{ kind: 'header', name: 'list-id' }])])
    expect(answer.result.ruleId).toBe('(none)')
    expect(answer.result.attempts[0]?.reason).toBe('条件 header 不成立')
  })
})

describe('试跑的原因', () => {
  it('说是哪一条条件挡住的，不再一律怪模型分类', async () => {
    const answer = await trial(githubDetail(), [rule('only-acme', [{ kind: 'from', any: ['acme.example'] }])])
    expect(answer.result.attempts[0]?.reason).toBe('条件 from 不成立')
  })

  it('只有真的带分类条件时才说分类没参与', async () => {
    const answer = await trial(githubDetail(), [rule('by-model', [{ kind: 'classifier', labels: ['dev'] }])])
    expect(answer.result.attempts[0]?.reason).toBe('条件 classifier（分类）在试跑里不判断模型，按不成立算')
  })

  it('写了本部署没有的条件时说清是缺实现', async () => {
    const answer = await trial(githubDetail(), [rule('bad', [{ kind: 'no-such-condition' }])])
    expect(answer.result.attempts[0]?.reason).toBe('条件 no-such-condition 在本部署没有实现，判为不成立')
  })
})
