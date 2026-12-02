import { existsSync, realpathSync } from 'node:fs'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TaskEngine } from '../src/task/engine.ts'
import { createSqliteTaskStore } from '../src/task/sqlite-store.ts'
import { createTaskStore, type TaskStore } from '../src/task/store.ts'
import { migrateConnectorTasks } from '../src/task/task-migrations.ts'
import type { TaskConnector, TaskMigration } from '../src/task/connector.ts'
import type { Task } from '../src/task/record.ts'

async function directory(): Promise<string> {
  return realpathSync.native(await mkdtemp(join(tmpdir(), 'dsh-task-identity-')))
}

function task(id: string): Task {
  const at = '2026-12-02T00:00:00.000Z'
  return {
    id, connector: 'fake', triggerId: 'fake:new', key: `old:${id}`, eventKey: `old:${id}`,
    title: id, at, updatedAt: at, phase: { phase: 'queued' }, handling: { kind: 'unseen' }, nodes: [],
    event: { type: 'fake.received', source: 'fake', payload: {}, dedupeKey: `old:${id}` }, vars: {},
  }
}

const identity: TaskMigration = {
  id: 'identity-v2',
  migrate: task => task.key.startsWith('new:') ? task : {
    ...task, key: `new:${task.id}`, eventKey: `new:${task.id}`,
    event: { ...task.event, dedupeKey: `new:${task.id}` },
  },
}

function connector(migration = identity): TaskConnector {
  return {
    id: 'fake', label: 'fake', directions: ['in'], implemented: true, actions: [], defaultRules: '',
    triggers: [{
      kind: 'trigger', id: 'fake:new', connector: 'fake', listensTo: ['fake.received'],
      async run() { return { ok: true, status: 'continue', detail: 'received', seed: { key: 'new:a', title: 'a' } } },
    }],
    vocabulary: { normalizeAction: () => undefined, normalizeCondition: () => undefined },
    taskMigrations: [migration],
  }
}

const backends: readonly [string, (home: string) => Promise<TaskStore>][] = [
  ['json', async home => createTaskStore(join(home, 'tasks.json'))],
  ['sqlite', async home => await createSqliteTaskStore(home, () => {})],
]

describe.each(backends)('%s connector task migration', (_kind, createStore) => {
  it('upgrades saved identities, preserves rows and backup, and runs once', async () => {
    const home = await directory()
    const store = await createStore(home)
    await store.load()
    await store.create(task('a'))
    await store.create({ ...task('b'), connector: 'other' })
    const before = store.list()
    expect(await migrateConnectorTasks(home, store, connector())).toBe(1)
    expect(store.count()).toBe(2)
    expect(store.byKey('new:a')?.id).toBe('a')
    expect(store.byEventKey('new:a')?.event.dedupeKey).toBe('new:a')
    expect(store.get('b')).toEqual(before.find(row => row.id === 'b'))
    const backupPath = join(home, 'task-migrations', 'fake', 'identity-v2.before.json')
    const backup = await readFile(backupPath, 'utf8')
    expect(backup).toContain('old:a')
    expect(backup).not.toContain('new:a')
    expect(await migrateConnectorTasks(home, store, connector())).toBe(0)
    expect(await readFile(backupPath, 'utf8')).toBe(backup)
    const reopened = await createStore(home)
    await reopened.load()
    expect(reopened.byKey('new:a')?.id).toBe('a')
    expect(reopened.count()).toBe(2)
  })

  it('rolls back a failed transform and does not mark it complete', async () => {
    const home = await directory()
    const store = await createStore(home)
    await store.load()
    await store.create(task('a'))
    await store.create(task('b'))
    let calls = 0
    const broken = connector({ id: 'identity-v2', migrate: task => {
      if (++calls === 2) throw new Error('cannot migrate')
      return identity.migrate(task)
    } })
    await expect(migrateConnectorTasks(home, store, broken)).rejects.toThrow('cannot migrate')
    expect(store.list().every(row => row.key.startsWith('old:'))).toBe(true)
    expect(existsSync(join(home, 'task-migrations', 'fake', 'identity-v2.done.json'))).toBe(false)
    const backupPath = join(home, 'task-migrations', 'fake', 'identity-v2.before.json')
    const backup = await readFile(backupPath, 'utf8')
    expect(await migrateConnectorTasks(home, store, connector())).toBe(2)
    expect(await readFile(backupPath, 'utf8')).toBe(backup)
  })

  it('keeps node writes made while the backup is being written', async () => {
    const home = await directory()
    const store = await createStore(home)
    await store.load()
    await store.create(task('a'))
    const migrating = migrateConnectorTasks(home, store, connector())
    await store.appendNode('a', { id: 'n1', kind: 'event', at: '2026-12-02T00:00:01.000Z', ok: true, detail: 'concurrent write' })
    await migrating
    expect(store.byKey('new:a')?.nodes.map(node => node.id)).toEqual(['n1'])
  })
})

it('rejects migration names that could leave the task directory', async () => {
  const home = await directory()
  const store = createTaskStore(join(home, 'tasks.json'))
  await expect(migrateConnectorTasks(home, store, connector({ ...identity, id: '../escape' }))).rejects.toThrow('Invalid task migration id')
})

describe('engine migration readiness', () => {
  it.each([false, true])('waits for a connector registered after start: %s', async late => {
    const home = await directory()
    await writeFile(join(home, 'tasks.json'), JSON.stringify({ version: 2, tasks: [task('a')] }))
    const engine = new TaskEngine({ home })
    try {
      if (!late) engine.register(connector())
      const starting = engine.start()
      if (late) {
        await starting
        engine.register(connector())
      }
      const answer = await engine.emit({ type: 'fake.received', source: 'fake', payload: {}, dedupeKey: 'new:a' })
      expect(answer.duplicate).toBe(true)
      expect(answer.taskId).toBe('a')
      expect(engine.view().tasks).toHaveLength(1)
    } finally { engine.stop() }
  })

  it('refuses events after a backup failure and leaves historical data intact', async () => {
    const home = await directory()
    const original = JSON.stringify({ version: 2, tasks: [task('a')] })
    await writeFile(join(home, 'tasks.json'), original)
    await writeFile(join(home, 'task-migrations'), 'not a directory')
    const engine = new TaskEngine({ home })
    try {
      engine.register(connector())
      await engine.start()
      await expect(engine.emit({ type: 'fake.received', source: 'fake', payload: {}, dedupeKey: 'new:a' })).rejects.toThrow()
      expect(engine.view().tasks[0]?.key).toBe('old:a')
      expect(await readFile(join(home, 'tasks.json'), 'utf8')).toBe(original)
    } finally { engine.stop() }
  })
})
