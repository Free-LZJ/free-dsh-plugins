/**
 * 端到端：一封邮件 → 一个任务 → 一条节点链。
 *
 * 这里用的是**真的**引擎、真的邮件连接器、真的规则文件，只有宿主能力（IMAP、会话）
 * 是假的。它要证明的是分层本身：邮件连接器只发事件，规则由引擎跑，会话动作由
 * 「另一个连接器」提供——三者之间没有互相 import 的领域知识。
 *
 * @module @free-lzj/dsh-mail/tests/pipeline
 */

import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TaskEngine } from '@free-lzj/dsh-decision'

import { createMailConnector, mailKeyOf, MAIL_EVENT, type MailEventPayload, type MailOpsLike } from '../src/connector.ts'
import { DEFAULT_CONFIG } from '../src/triage/config.ts'

// 撤销窗口 0：这一组要看的是「链长什么样」，不是「排队 120 秒」。
const baseConfig = { ...DEFAULT_CONFIG, model: '', undoWindowSeconds: 0 }

/** 一个记账的邮件服务。 */
function mailOps(calls: string[]): MailOpsLike {
  return {
    async fetchDetail(_accountId, _folder, _uid) {
      return { subject: 'Run failed: E2E', from: { address: 'notifications@github.com' }, date: '2026-11-10T00:00:00Z', text: '工作流失败' }
    },
    async listMailboxes() {
      return [{ path: 'Archive', specialUse: '\\Archive' }]
    },
    async ensureFolder(_accountId, path) {
      return { ok: true, path }
    },
    async applyAction(action) {
      calls.push(JSON.stringify(action))
      return { ok: true, applied: 1 }
    },
  }
}


/** 造一个事件载荷。 */
function payload(): MailEventPayload {
  return {
    accountId: 'qq',
    accountName: '工作邮箱',
    folder: 'INBOX',
    uid: 229676,
    uidValidity: 3,
    from: { address: 'notifications@github.com', name: 'GitHub' },
    subject: 'Run failed: E2E',
    date: '2026-11-10T00:00:00Z',
    headers: { 'list-id': 'free-lzj/free-dsh-plugins <free-dsh-plugins.github.com>' },
    snippet: '工作流失败',
    seen: false,
    flagged: false,
    hasAttachments: false,
  }
}

describe('一封邮件走完整条链', () => {
  it('同一封信重复到达只有一条任务', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-pipeline-'))
    writeFileSync(join(home, 'rules.yml'), [
      'version: 1',
      'rules:',
      '  - name: 全部标已读',
      '    when: []',
      '    then:',
      '      - kind: markRead',
    ].join('\n') + '\n')
    const engine = new TaskEngine({ home, config: () => baseConfig, dueIntervalMs: 60_000 })
    engine.register(createMailConnector({
      mail: mailOps([]),
      config: () => baseConfig,
      log: () => undefined,
      warn: () => undefined,
    }))
    await engine.start()
    const event = { type: MAIL_EVENT, source: 'mail', dedupeKey: mailKeyOf(payload()), payload: payload() }
    await engine.emit(event)
    await engine.flush()
    await engine.emit(event)
    expect(engine.view().tasks).toHaveLength(1)
    const nextGeneration = { ...payload(), uidValidity: 4 }
    await engine.emit({ ...event, dedupeKey: mailKeyOf(nextGeneration), payload: nextGeneration })
    await engine.flush()
    expect(engine.view().tasks).toHaveLength(2)
    engine.stop()
  })
})
