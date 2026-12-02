import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createTaskStore } from '../src/task/store.ts'
import { createSqliteTaskStore } from '../src/task/sqlite-store.ts'
import type { RunPhase, Task } from '../src/task/record.ts'

const NOW = '2026-12-02T12:00:00.000Z'
const OLD = '2020-01-01T00:00:00.000Z'

function task(id: string, updatedAt: string, phase: RunPhase): Task {
  return {
    id, key: id, connector: 'fake', triggerId: 'fake:new', title: id,
    at: updatedAt, updatedAt, phase, handling: { kind: 'unseen' }, nodes: [],
    event: { type: 'fake.received', source: 'fake', payload: {} }, vars: {},
  }
}

describe.each(['json', 'sqlite'] as const)('%s task retention', kind => {
  it('caps only settled history and preserves queued, running and waiting work across reload', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-task-retention-')))
    const open = () => kind === 'json'
      ? createTaskStore(join(dir, 'tasks.json'))
      : createSqliteTaskStore(dir, () => undefined)
    const store = await open()
    await store.load()
    await store.create(task('queued', OLD, { phase: 'queued' }))
    await store.create(task('running', OLD, { phase: 'running', startedAt: OLD }))
    await store.create(task('waiting', OLD, {
      phase: 'waiting', since: OLD, wait: { on: 'external', token: 'ticket', detail: 'waiting for an event' },
    }))
    for (const [id, at] of [['expired', OLD], ['recent', '2026-12-02T11:00:00.000Z'], ['latest', NOW]]) {
      await store.create(task(id!, at!, { phase: 'settled', at: at!, outcome: { kind: 'succeeded' } }))
    }
    await store.trim({ limit: 1, days: 1 }, new Date(NOW))
    expect(store.list().map(item => item.id).sort()).toEqual(['latest', 'queued', 'running', 'waiting'])
    const reloaded = await open()
    await reloaded.load()
    expect(reloaded.list().map(item => item.id).sort()).toEqual(['latest', 'queued', 'running', 'waiting'])
  })
})
