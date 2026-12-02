import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { link, mkdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { writeTextFile } from '../store.ts'
import type { TaskConnector } from './connector.ts'
import type { TaskStore } from './store.ts'

/** Preserve the first pre-upgrade document; a failed write must stop the migration. */
export async function writeMigrationBackup(path: string, raw: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, raw, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    try {
      // Linking publishes the complete backup atomically and never overwrites one.
      await link(temporary, path)
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  } finally {
    await unlink(temporary).catch(() => {})
  }
}

/** Run a connector's upgrades before its events can be accepted. */
export async function migrateConnectorTasks(home: string, store: TaskStore, connector: TaskConnector): Promise<number> {
  let changed = 0
  for (const migration of connector.taskMigrations ?? []) {
    for (const segment of [connector.id, migration.id]) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(segment)) throw new Error(`Invalid task migration id: ${segment}`)
    }
    const path = join(home, 'task-migrations', connector.id, migration.id)
    if (existsSync(`${path}.done.json`)) continue
    const count = await store.migrate(task => {
      if (task.connector !== connector.id) return task
      const next = migration.migrate(task)
      if (next.id !== task.id) throw new Error(`Task migration ${migration.id} changed task id ${task.id}`)
      return next
    }, `${path}.before.json`)
    await writeTextFile(`${path}.done.json`, `${JSON.stringify({ id: migration.id, changed: count, at: new Date().toISOString() })}\n`)
    changed += count
  }
  return changed
}
