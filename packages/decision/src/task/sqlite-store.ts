/**
 * SQLite 实现。**存储层的一个具体实现**，不是一个独立的数据世界。
 *
 * 与 `store.ts` 里的 JSON 实现共用同一个 `TaskStore` 接口，宿主（引擎）只认接口，
 * 不认哪一种。选择发生在 `openTaskStore`：能用 SQLite 就用，拿不到就回落 JSON。
 *
 * 形状是「索引列 + 整条任务文档」：
 * - `id/key/event_key/connector/phase/handling/updated_at` 提成列，因为看板要按相位
 *   与时间过滤和排序，这些查询不该把整库读进内存；
 * - 任务本体（含节点链）存一列 JSON：节点只追加、整条读，没有跨节点查询的需求，
 *   拆表反而多一轮 join。
 *
 * 收益在写这一侧：追加一格节点从「重写整份文件」变成一条 `UPDATE`，裁剪从「读全部
 * 再写全部」变成一条 `DELETE`。
 *
 * 结构升级：`status`/`acknowledged` 是旧模型的列，**只为回滚保留**——新代码不读它们，
 * 写的时候顺手填上（值取自 `phase`/`handling`），这样万一回退到旧版本，它看到的是
 * 一份仍然可读的数据，而不是一堆 NULL。新列 `phase`/`handling` 由 `ensureColumn`
 * 在旧库上补出来。
 *
 * @module @free-lzj/dsh-decision/task/sqlite-store
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { migrateTaskRecords, parseTaskRecord } from './migrate.ts'
import type { NodePatch, Task, TaskNodeRecord, TaskPatch } from './record.ts'
import type { TaskLoadReport, TaskStore } from './store.ts'
import { writeMigrationBackup } from './task-migrations.ts'

/**
 * 造一个 SQLite 任务仓。
 * @param dir - 数据目录（DB 文件是 `tasks.db`）。
 * @param log - 日志出口。
 * @returns 仓储。
 */
export async function createSqliteTaskStore(dir: string, log: (line: string) => void): Promise<TaskStore> {
  // 延迟取 node:sqlite：它是实验特性，不同宿主运行时不一定有。放在这里，
  // 整个包加载时不会因为缺它而崩，探测失败只是回落。
  const { DatabaseSync } = await import('node:sqlite')
  const file = join(dir, 'tasks.db')
  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      key TEXT NOT NULL,
      event_key TEXT,
      connector TEXT NOT NULL,
      status TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      acknowledged INTEGER NOT NULL DEFAULT 0,
      doc TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tasks_updated ON tasks(updated_at DESC);
    CREATE INDEX IF NOT EXISTS tasks_key ON tasks(key);
    CREATE INDEX IF NOT EXISTS tasks_event ON tasks(event_key);
  `)
  // 旧库补新列。SQLite 的 ADD COLUMN 不支持非恒定默认值，所以给两个固定的初值；
  // 真正的值由 `load` 的迁移写进去。
  ensureColumn(db, 'phase', "phase TEXT NOT NULL DEFAULT 'queued'")
  ensureColumn(db, 'handling', "handling TEXT NOT NULL DEFAULT 'unseen'")

  /** 把一条任务写成一行。已存在则覆盖。 */
  const put = (task: Task): void => {
    db.prepare(`
      INSERT INTO tasks (id, key, event_key, connector, status, updated_at, acknowledged, phase, handling, doc)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        key = excluded.key, event_key = excluded.event_key, connector = excluded.connector,
        status = excluded.status, updated_at = excluded.updated_at,
        acknowledged = excluded.acknowledged, phase = excluded.phase,
        handling = excluded.handling, doc = excluded.doc
    `).run(
      task.id,
      task.key,
      task.eventKey ?? null,
      task.connector,
      // 旧列只为回滚保留：给旧代码一个"大致对得上"的枚举值。
      task.phase.phase === 'settled' ? task.phase.outcome.kind : task.phase.phase,
      task.updatedAt,
      task.handling.kind === 'closed' ? 1 : 0,
      task.phase.phase,
      task.handling.kind,
      JSON.stringify(task),
    )
  }

  /** 读一行；坏 JSON 当作不存在。 */
  const read = (row: { doc?: unknown } | undefined): Task | undefined => {
    if (row === undefined || typeof row.doc !== 'string') return undefined
    try {
      return parseTaskRecord(JSON.parse(row.doc) as unknown)
    } catch {
      return undefined
    }
  }

  const allDocs = (): readonly string[] => {
    const rows = db.prepare('SELECT doc FROM tasks').all() as { doc?: unknown }[]
    return rows.flatMap(row => (typeof row.doc === 'string' ? [row.doc] : []))
  }

  const one = (sql: string, value: string): Task | undefined =>
    read(db.prepare(sql).get(value) as { doc?: unknown } | undefined)

  const store: TaskStore = {
    async load(): Promise<TaskLoadReport> {
      const legacy = join(dir, 'tasks.json')
      const stored = allDocs().flatMap(doc => {
        try {
          return [JSON.parse(doc) as unknown]
        } catch {
          return []
        }
      })
      let raw: readonly unknown[] = stored
      let imported = false
      // 空库 + 有旧 JSON：一次性灌进来。旧文件不删。
      if (raw.length === 0 && existsSync(legacy)) {
        try {
          const parsed = JSON.parse(readFileSync(legacy, 'utf8')) as unknown
          raw = recordsOf(parsed)
          imported = raw.length > 0
        } catch {
          log('任务仓: tasks.json 读不动，跳过导入')
        }
      }
      const { tasks, converted, dropped } = migrateTaskRecords(raw)
      // 「从 tasks.json 灌进库」与「结构被转换过」是两件事：刚升级过的机器上，tasks.json
      // 可能已经是新结构，那不算转换，但照样得写进 SQLite。
      if (imported) {
        for (const task of tasks) put(task)
        log(`任务仓: 已从 tasks.json 导入 ${String(tasks.length)} 条到 tasks.db（旧文件保留）`)
      }
      if (converted > 0) {
        // 升级前先把原文留一份：回滚点是"升级前那一刻盘上是什么"，之后不再覆盖。
        const backup = backupOnce(dir, raw)
        if (!imported) {
          for (const task of tasks) put(task)
          log(`任务仓: 已把 ${String(converted)} 条任务升级到 v2 结构`)
        }
        return { total: tasks.length, converted, dropped, ...(backup === undefined ? {} : { backup }) }
      }
      return { total: tasks.length, converted, dropped }
    },
    list() {
      const rows = db.prepare('SELECT doc FROM tasks ORDER BY updated_at DESC').all() as { doc?: unknown }[]
      return rows.map(read).filter((task): task is Task => task !== undefined)
    },
    get: id => one('SELECT doc FROM tasks WHERE id = ?', id),
    byKey: key => one('SELECT doc FROM tasks WHERE key = ? ORDER BY updated_at DESC LIMIT 1', key),
    byEventKey: key => one('SELECT doc FROM tasks WHERE event_key = ? ORDER BY updated_at DESC LIMIT 1', key),
    async create(task) {
      const existing = store.get(task.id)
      if (existing !== undefined) return existing
      put(task)
      return task
    },
    async appendNode(taskId, node: TaskNodeRecord) {
      const task = store.get(taskId)
      if (task === undefined) return undefined
      const next: Task = { ...task, nodes: [...task.nodes, node], updatedAt: node.at }
      put(next)
      return next
    },
    async patchNode(taskId: string, nodeId: string, patch: NodePatch) {
      const task = store.get(taskId)
      if (task === undefined) return undefined
      const nodes = task.nodes.map(node => (node.id === nodeId ? { ...node, ...patch } : node))
      const next: Task = { ...task, nodes }
      put(next)
      return next
    },
    async patch(taskId: string, patch: TaskPatch) {
      const task = store.get(taskId)
      if (task === undefined) return undefined
      const next: Task = {
        ...task,
        ...(patch.phase === undefined ? {} : { phase: patch.phase }),
        ...(patch.handling === undefined ? {} : { handling: patch.handling }),
        ...(patch.undoableUntil === undefined ? {} : { undoableUntil: patch.undoableUntil }),
        ...(patch.progress === undefined ? {} : { progress: patch.progress }),
        ...(patch.vars === undefined ? {} : { vars: patch.vars }),
        ...(patch.activeRunId === undefined ? {} : { activeRunId: patch.activeRunId }),
        ...(patch.updatedAt === undefined ? {} : { updatedAt: patch.updatedAt }),
      }
      put(next)
      return next
    },
    async importTasks(tasks) {
      let added = 0
      for (const task of tasks) {
        if (store.get(task.id) !== undefined) continue
        put(task)
        added += 1
      }
      return added
    },
    async migrate(migrateTask, backupPath) {
      await writeMigrationBackup(backupPath, JSON.stringify({ rows: db.prepare('SELECT * FROM tasks').all() }))
      db.exec('BEGIN IMMEDIATE')
      try {
        let changed = 0
        for (const task of store.list()) {
          const next = migrateTask(task)
          if (next === task) continue
          put(next)
          changed += 1
        }
        db.exec('COMMIT')
        return changed
      } catch (error: unknown) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    async trim({ limit, days }, now) {
      if (days > 0) {
        const floor = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString()
        db.prepare("DELETE FROM tasks WHERE phase = 'settled' AND updated_at < ?").run(floor)
      }
      if (limit > 0) {
        // 留**最新**的 limit 条：顺序由 SQL 决定，不靠数组次序。
        db.prepare(`
          DELETE FROM tasks WHERE phase = 'settled' AND id NOT IN (
            SELECT id FROM tasks WHERE phase = 'settled' ORDER BY updated_at DESC LIMIT ?
          )
        `).run(limit)
      }
    },
    count: () => Number((db.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n),
  }
  return store
}

/**
 * 旧库上补一列。
 * @param db - 数据库。
 * @param column - 列名（只用于判存在）。
 * @param ddl - 完整的列定义。
 */
function ensureColumn(
  db: { prepare: (sql: string) => { all: () => unknown }; exec: (sql: string) => void },
  column: string,
  ddl: string,
): void {
  const rows = db.prepare('PRAGMA table_info(tasks)').all() as { name?: unknown }[]
  if (rows.some(row => row.name === column)) return
  db.exec(`ALTER TABLE tasks ADD COLUMN ${ddl}`)
}

/**
 * 从任意历史形状里取记录数组。
 * @param parsed - 已解析的 JSON。
 * @returns 记录数组。
 */
function recordsOf(parsed: unknown): readonly unknown[] {
  if (Array.isArray(parsed)) return parsed
  if (typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { tasks?: unknown }).tasks)) {
    return (parsed as { tasks: readonly unknown[] }).tasks
  }
  return []
}

/**
 * 备份升级前的原文，只做一次。
 * @param dir - 数据目录。
 * @param raw - 升级前的记录数组。
 * @returns 备份路径；已存在或写失败为 `undefined`。
 */
function backupOnce(dir: string, raw: readonly unknown[]): string | undefined {
  const target = join(dir, 'tasks.pre-v2.json')
  if (existsSync(target)) return undefined
  try {
    writeFileSync(target, `${JSON.stringify({ tasks: raw }, null, 2)}\n`, 'utf8')
    return target
  } catch {
    return undefined
  }
}
