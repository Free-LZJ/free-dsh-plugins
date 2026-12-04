/**
 * 身份账本：存下去的东西，重启之后还得原样认出来。
 *
 * 两种后端都要测。SQLite 是默认的；JSON 回落是给拿不到 `node:sqlite` 的宿主用的，
 * 它同样是一份持久化文件，所以同样要有「旧文件能读、坏行被丢掉、写下去幂等」的保证。
 *
 * @module @free-lzj/dsh-mail/tests/identity.migrate
 */

import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createIdentityStore, type IdentityStore } from '../src/identity/store.ts'
import type { MailIdentity, MailLocator } from '../src/types.ts'

const AT = String.fromCharCode(64)

const IDENTITY: MailIdentity = { accountId: 'acc-1', kind: 'message-id', value: 'm7' + AT + 'example.test' }
const OTHER: MailIdentity = { accountId: 'acc-1', kind: 'message-id', value: 'm8' + AT + 'example.test' }
const WEAK: MailIdentity = { accountId: 'acc-1', kind: 'weak', value: '0011223344556677' }
const INBOX: MailLocator = { folder: 'INBOX', uid: 7, uidValidity: 9 }
const ARCHIVE: MailLocator = { folder: 'Archive', uid: 12, uidValidity: 9 }

/** 一个临时目录。 */
async function tempDir(): Promise<string> {
  return await mkdtemp(join(tmpdir(), 'dsh-identity-'))
}

describe('SQLite 账本', () => {
  it('记住身份 → 按身份和按位置都能查回来，重复记住只有一条', async () => {
    const store = createIdentityStore({ path: join(await tempDir(), 'identities.db') })
    await store.remember(IDENTITY, INBOX, 'scan')

    const found = await store.locate(IDENTITY)
    expect(found).toMatchObject({ identity: IDENTITY, locator: INBOX, state: 'present', via: 'scan' })
    expect(found?.firstSeenAt).toBe(found?.resolvedAt)

    const byPosition = await store.locateByPosition('acc-1', INBOX)
    expect(byPosition?.identity).toEqual(IDENTITY)

    // 扫描器每一轮都会看到同一批邮件；重复记住必须只更新，不新增。
    await store.remember(IDENTITY, ARCHIVE, 'scan')
    const moved = await store.locate(IDENTITY)
    expect(moved).toMatchObject({ locator: ARCHIVE, state: 'present' })
    expect(moved?.firstSeenAt).toBe(found?.firstSeenAt)
    expect(await store.locateByPosition('acc-1', INBOX)).toBeUndefined()
    await store.close()
  })

  it('移动只改位置，标记消失后位置清空且按位置查不到', async () => {
    const file = join(await tempDir(), 'identities.db')
    const store = createIdentityStore({ path: file })
    await store.remember(IDENTITY, INBOX, 'scan')
    await store.remember(WEAK, INBOX, 'weak')

    await store.markMoved(IDENTITY, INBOX, ARCHIVE)
    const moved = await store.locate(IDENTITY)
    expect(moved).toMatchObject({ locator: ARCHIVE, state: 'present', via: 'moved' })

    await store.markGone(IDENTITY)
    const gone = await store.locate(IDENTITY)
    expect(gone).toMatchObject({ state: 'gone', via: 'moved' })
    expect(gone?.locator).toBeUndefined()
    expect(await store.locateByPosition('acc-1', ARCHIVE)).toBeUndefined()
    // 另一封信不受影响。
    expect((await store.locate(WEAK))?.state).toBe('present')

    // 重启后仍然是这个结论（关掉的只是连接，不是记录）。
    await store.close()
    const reopened = createIdentityStore({ path: file })
    expect(await reopened.locate(IDENTITY)).toMatchObject({ state: 'gone' })
    expect((await reopened.locate(WEAK))?.state).toBe('present')
    await reopened.close()
  })

  it('没记住过的身份查不到，而不是编一个出来', async () => {
    const store = createIdentityStore({ path: join(await tempDir(), 'identities.db') })
    expect(await store.locate(OTHER)).toBeUndefined()
    expect(await store.locateByPosition('acc-1', INBOX)).toBeUndefined()
    await store.close()
  })
})

describe('JSON 回落', () => {
  it('SQLite 打不开时改用 identities.json，旧文件能读、坏行被丢掉', async () => {
    const dir = await tempDir()
    const file = join(dir, 'identities.db')
    // 让 sqlite 建库失败（路径是个目录），迫使账本走 JSON。
    await mkdir(file)
    await writeFile(join(dir, 'identities.json'), JSON.stringify({
      version: 1,
      records: [
        { identity: IDENTITY, locator: INBOX, state: 'present', via: 'scan', resolvedAt: '2026-01-01T00:00:00.000Z', firstSeenAt: '2026-01-01T00:00:00.000Z' },
        // 坏行：kind 认不出、没有 identity。读的时候必须丢掉，而不是让整份文件作废。
        { identity: { accountId: 'acc-1', kind: 'nope', value: 'x' }, state: 'present' },
        { subject: 'Hi' },
      ],
    }), 'utf8')

    const lines: string[] = []
    const store: IdentityStore = createIdentityStore({ path: file, log: line => lines.push(line) })
    expect(await store.locate(IDENTITY)).toMatchObject({ identity: IDENTITY, locator: INBOX })
    // 打开是惰性的：第一次用到它时才知道 SQLite 用不了。
    expect(lines.join('\n')).toContain('identities.json')

    // 写下去：新记录、移动、标记消失，都要落盘。
    await store.remember(WEAK, ARCHIVE, 'weak')
    await store.markMoved(IDENTITY, INBOX, ARCHIVE)
    await store.markGone(WEAK)
    await store.close()

    const saved = JSON.parse(await readFile(join(dir, 'identities.json'), 'utf8')) as {
      version: number
      records: { identity: MailIdentity; locator?: MailLocator; state: string; via: string; resolvedAt: string; firstSeenAt: string }[]
    }
    expect(saved.version).toBe(1)
    expect(saved.records).toHaveLength(2)
    for (const record of saved.records) {
      expect(record.identity.accountId).toBe('acc-1')
      if (record.state === 'present') expect(record.locator).toBeDefined()
      else expect(record.locator).toBeUndefined()
      expect(record.via).toBeTruthy()
      expect(record.resolvedAt).toBeTruthy()
      expect(record.firstSeenAt).toBeTruthy()
    }
    const movedRecord = saved.records.find(record => record.identity.value === IDENTITY.value)
    expect(movedRecord).toMatchObject({ locator: ARCHIVE, state: 'present', via: 'moved' })
    // 消失的不留过期坐标。
    expect(saved.records.find(record => record.identity.value === WEAK.value)).toMatchObject({ state: 'gone' })

    // 再开一次：还是这两条，不多不少。
    const reopened = createIdentityStore({ path: file })
    expect((await reopened.locate(IDENTITY))?.locator).toEqual(ARCHIVE)
    expect((await reopened.locate(WEAK))?.state).toBe('gone')
    await reopened.close()
  })
})
