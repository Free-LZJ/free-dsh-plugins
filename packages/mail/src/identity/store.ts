/**
 * 身份 → 坐标的账本。
 *
 * 它是「身份与位置分离」里放位置的那一半：任务只记身份，坐标在这里缓存。
 * 缓存失效是正常的，不是错误——失效时由解析服务去服务器上重新找回来。
 *
 * 两种实现共用 {@link IdentityStore}：`node:sqlite` 可用就用它，拿不到（旧 Node、
 * 被裁剪的 Electron）就回落到同目录的 `identities.json`。这和 `dsh-decision` 的
 * 任务仓是同一套策略：存储介质是部署环境的事，不是调用方的事。
 *
 * @module @free-lzj/dsh-mail/identity/store
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { MailIdentity, MailLocator, ResolveVia } from '../types.ts'

/** 账本里的一条记录：身份 + 它此刻的位置。 */
export interface IdentityRecord {
  readonly identity: MailIdentity
  /** 最后一次解析到的位置；`state === 'gone'` 时为 undefined。 */
  readonly locator?: MailLocator
  readonly state: 'present' | 'gone'
  readonly via: ResolveVia
  readonly resolvedAt: string
  readonly firstSeenAt: string
}

/** 身份账本。 */
export interface IdentityStore {
  /** 记住一封邮件现在在哪。已存在则更新位置与时间。 */
  remember(identity: MailIdentity, locator: MailLocator, via: ResolveVia): Promise<void>
  /** 按身份查位置。 */
  locate(identity: MailIdentity): Promise<IdentityRecord | undefined>
  /** 反查：扫描器按 UID 前进，需要知道这个 UID 对应哪封信。 */
  locateByPosition(accountId: string, locator: MailLocator): Promise<IdentityRecord | undefined>
  /** 记下一次移动：旧位置作废，新位置写进去。 */
  markMoved(identity: MailIdentity, from: MailLocator, to: MailLocator): Promise<void>
  /** 记下这封信已经不在了（所有目录都找不到）。 */
  markGone(identity: MailIdentity): Promise<void>
  /** 关掉底层资源。 */
  close(): Promise<void>
}

/**
 * 建一个账本。
 *
 * 同步返回，因为插件的 `apply` 是同步的；真正的打开在第一次使用时发生。
 * @param options - `path` 是 `identities.db`（JSON 回落是同目录的 `identities.json`）。
 * @returns 账本。
 */
export function createIdentityStore(options: {
  readonly path: string
  readonly log?: (line: string) => void
}): IdentityStore {
  let opening: Promise<IdentityStore> | undefined
  const open = (): Promise<IdentityStore> => {
    opening ??= openImpl(options)
    return opening
  }
  const run = async <T>(fn: (store: IdentityStore) => Promise<T> | T): Promise<T> => fn(await open())
  return {
    remember: (identity, locator, via) => run(store => store.remember(identity, locator, via)),
    locate: identity => run(store => store.locate(identity)),
    locateByPosition: (accountId, locator) => run(store => store.locateByPosition(accountId, locator)),
    markMoved: (identity, from, to) => run(store => store.markMoved(identity, from, to)),
    markGone: identity => run(store => store.markGone(identity)),
    close: async () => {
      const store = await open()
      await store.close()
    },
  }
}

/** 真开一个实现。SQLite 失败（模块不存在、建库失败）就整条降到 JSON。 */
async function openImpl(options: { readonly path: string; readonly log?: (line: string) => void }): Promise<IdentityStore> {
  const log = options.log ?? (() => undefined)
  try {
    return await openSqlite(options.path)
  } catch (error: unknown) {
    log(`mail: 身份账本没有 SQLite（${describe(error)}），改用 identities.json`)
    return openJson(options.path.replace(/\.db$/i, '.json'), log)
  }
}

/** `node:sqlite` 版。 */
async function openSqlite(file: string): Promise<IdentityStore> {
  // 延迟取：这是实验特性，宿主运行时不一定有；放顶层会让整个包加载失败。
  const { DatabaseSync } = await import('node:sqlite')
  await mkdir(dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS mail_message (
      account_id    TEXT NOT NULL,
      identity_kind TEXT NOT NULL,
      identity      TEXT NOT NULL,
      folder        TEXT,
      uid           INTEGER,
      uid_validity  INTEGER,
      state         TEXT NOT NULL,
      resolved_via  TEXT NOT NULL,
      resolved_at   TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      PRIMARY KEY (account_id, identity_kind, identity)
    );
    CREATE INDEX IF NOT EXISTS mail_message_loc ON mail_message(account_id, folder, uid);
  `)
  const now = (): string => new Date().toISOString()
  const upsert = db.prepare(`
    INSERT INTO mail_message (account_id, identity_kind, identity, folder, uid, uid_validity, state, resolved_via, resolved_at, first_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, 'present', ?, ?, ?)
    ON CONFLICT(account_id, identity_kind, identity) DO UPDATE SET
      folder = excluded.folder,
      uid = excluded.uid,
      uid_validity = excluded.uid_validity,
      state = 'present',
      resolved_via = excluded.resolved_via,
      resolved_at = excluded.resolved_at
  `)
  const markGoneStmt = db.prepare(
    `UPDATE mail_message SET state = 'gone', folder = NULL, uid = NULL, uid_validity = NULL, resolved_at = ? WHERE account_id = ? AND identity_kind = ? AND identity = ?`,
  )
  const read = (row: unknown): IdentityRecord | undefined => {
    if (typeof row !== 'object' || row === null) return undefined
    const record = row as Record<string, unknown>
    if (typeof record['account_id'] !== 'string' || typeof record['identity'] !== 'string') return undefined
    if (record['identity_kind'] !== 'message-id' && record['identity_kind'] !== 'weak') return undefined
    const identity: MailIdentity = {
      accountId: record['account_id'],
      kind: record['identity_kind'],
      value: record['identity'],
    }
    const folder = record['folder']
    const uid = record['uid']
    const validity = record['uid_validity']
    const locator = typeof folder === 'string' && typeof uid === 'number' && typeof validity === 'number'
      ? { folder, uid, uidValidity: validity }
      : undefined
    const via = record['resolved_via']
    const state = record['state']
    return {
      identity,
      ...(locator === undefined ? {} : { locator }),
      state: state === 'gone' ? 'gone' : 'present',
      via: via === 'scan' || via === 'moved' || via === 'search' || via === 'weak' ? via : 'search',
      resolvedAt: typeof record['resolved_at'] === 'string' ? record['resolved_at'] : now(),
      firstSeenAt: typeof record['first_seen_at'] === 'string' ? record['first_seen_at'] : now(),
    }
  }
  const remember = async (identity: MailIdentity, locator: MailLocator, via: ResolveVia): Promise<void> => {
    const stamp = now()
    upsert.run(
      identity.accountId,
      identity.kind,
      identity.value,
      locator.folder,
      locator.uid,
      locator.uidValidity,
      via,
      stamp,
      stamp,
    )
  }
  return {
    remember,
    async locate(identity) {
      const row = db.prepare(
        'SELECT * FROM mail_message WHERE account_id = ? AND identity_kind = ? AND identity = ?',
      ).get(identity.accountId, identity.kind, identity.value)
      return read(row)
    },
    async locateByPosition(accountId, locator) {
      const row = db.prepare(
        'SELECT * FROM mail_message WHERE account_id = ? AND folder = ? AND uid = ? AND uid_validity = ? AND state = \'present\'',
      ).get(accountId, locator.folder, locator.uid, locator.uidValidity)
      return read(row)
    },
    async markMoved(identity, _from, to) {
      await remember(identity, to, 'moved')
    },
    async markGone(identity) {
      markGoneStmt.run(now(), identity.accountId, identity.kind, identity.value)
    },
    async close() {
      db.close()
    },
  }
}

/** JSON 版：形状是 `{ version, records[] }`，写盘走「临时文件 + rename」的原子替换。 */
async function openJson(file: string, log: (line: string) => void): Promise<IdentityStore> {
  await mkdir(dirname(file), { recursive: true })
  const records = new Map<string, IdentityRecord>()
  const keyOf = (identity: MailIdentity): string => `${identity.accountId}\u0000${identity.kind}\u0000${identity.value}`

  try {
    const raw = JSON.parse(await readFile(file, 'utf8')) as unknown
    if (typeof raw === 'object' && raw !== null && Array.isArray((raw as { records?: unknown }).records)) {
      for (const item of (raw as { records: unknown[] }).records) {
        const record = normalizeJsonRecord(item)
        if (record !== undefined) records.set(keyOf(record.identity), record)
      }
    }
  } catch (error: unknown) {
    // 没有文件是正常的第一次；坏文件要说出来，但不能让邮件因此不可用。
    if ((error as { code?: unknown }).code !== 'ENOENT') log(`mail: 身份账本读取失败（${describe(error)}），按空账本继续`)
  }

  let writing: Promise<void> = Promise.resolve()
  const persist = (): Promise<void> => {
    writing = writing.then(async () => {
      const body = JSON.stringify({ version: 1, records: [...records.values()] }, null, 2)
      const temp = `${file}.tmp`
      await writeFile(temp, body, 'utf8')
      await rename(temp, file)
    }).catch((error: unknown) => {
      log(`mail: 身份账本写入失败（${describe(error)}）`)
    })
    return writing
  }

  const now = (): string => new Date().toISOString()
  const remember = async (identity: MailIdentity, locator: MailLocator, via: ResolveVia): Promise<void> => {
    const key = keyOf(identity)
    const existing = records.get(key)
    records.set(key, {
      identity,
      locator,
      state: 'present',
      via,
      resolvedAt: now(),
      firstSeenAt: existing?.firstSeenAt ?? now(),
    })
    await persist()
  }
  return {
    remember,
    async locate(identity) {
      return records.get(keyOf(identity))
    },
    async locateByPosition(accountId, locator) {
      for (const record of records.values()) {
        if (record.state !== 'present' || record.identity.accountId !== accountId) continue
        const held = record.locator
        if (held !== undefined && held.folder === locator.folder && held.uid === locator.uid && held.uidValidity === locator.uidValidity) {
          return record
        }
      }
      return undefined
    },
    async markMoved(identity, _from, to) {
      await remember(identity, to, 'moved')
    },
    async markGone(identity) {
      const key = keyOf(identity)
      const existing = records.get(key)
      if (existing === undefined) return
      records.set(key, {
        identity,
        state: 'gone',
        via: existing.via,
        resolvedAt: now(),
        firstSeenAt: existing.firstSeenAt,
      })
      await persist()
    },
    async close() {
      await writing
    },
  }
}

/** 读回来的一条记录要能被信任，才进内存。 */
function normalizeJsonRecord(value: unknown): IdentityRecord | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const raw = value as Record<string, unknown>
  const identityRaw = raw['identity']
  if (typeof identityRaw !== 'object' || identityRaw === null) return undefined
  const id = identityRaw as Record<string, unknown>
  if (typeof id['accountId'] !== 'string' || typeof id['value'] !== 'string') return undefined
  if (id['kind'] !== 'message-id' && id['kind'] !== 'weak') return undefined
  const locatorRaw = raw['locator']
  let locator: MailLocator | undefined
  if (typeof locatorRaw === 'object' && locatorRaw !== null) {
    const at = locatorRaw as Record<string, unknown>
    if (typeof at['folder'] === 'string' && typeof at['uid'] === 'number' && typeof at['uidValidity'] === 'number') {
      locator = { folder: at['folder'], uid: at['uid'], uidValidity: at['uidValidity'] }
    }
  }
  const via = raw['via']
  return {
    identity: { accountId: id['accountId'], kind: id['kind'], value: id['value'] },
    ...(locator === undefined ? {} : { locator }),
    state: raw['state'] === 'gone' ? 'gone' : 'present',
    via: via === 'scan' || via === 'moved' || via === 'search' || via === 'weak' ? via : 'search',
    resolvedAt: typeof raw['resolvedAt'] === 'string' ? raw['resolvedAt'] : new Date().toISOString(),
    firstSeenAt: typeof raw['firstSeenAt'] === 'string' ? raw['firstSeenAt'] : new Date().toISOString(),
  }
}

/** 一句话说清错误，日志用。 */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
