import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { migrateTaskRecords, type Task } from '@free-lzj/dsh-decision'
import { mailKeyOf, migrateMailTaskIdentity } from '../src/task-identity.ts'

const history = JSON.parse(readFileSync(new URL('../../decision/tests/fixtures/tasks-legacy-93.json', import.meta.url), 'utf8')) as { tasks: readonly unknown[] }

describe('mail task identity migration', () => {
  it('preserves all 93 historical tasks, states and nodes and is idempotent', () => {
    const before = migrateTaskRecords(history.tasks).tasks
    const after = before.map(migrateMailTaskIdentity)
    expect(after).toHaveLength(93)
    expect(after.map(task => task.id)).toEqual(before.map(task => task.id))
    expect(after.map(task => [task.phase, task.handling, task.nodes])).toEqual(before.map(task => [task.phase, task.handling, task.nodes]))
    for (const task of after) {
      if (task.connector !== 'mail') {
        expect(task).toBe(before.find(original => original.id === task.id))
        continue
      }
      expect(task.key).toMatch(/^mail:v2:/)
      expect(task.eventKey).toBe(task.key)
      expect(task.event.dedupeKey).toBe(task.key)
      expect(migrateMailTaskIdentity(task)).toBe(task)
    }
  })

  it('uses the recorded generation and makes missing generations explicitly unknown', () => {
    const old = migrateTaskRecords(history.tasks).tasks[0] as Task
    const known = migrateMailTaskIdentity({ ...old, event: { ...old.event, payload: { accountId: 'acc', folder: 'Archive:2026', uid: 42, uidValidity: 3 } } })
    expect(known.key).toBe('mail:v2:acc:Archive:2026:3:42')
    const unknown = migrateMailTaskIdentity({ ...old, key: 'mail:acc:Archive:2026:42', event: { ...old.event, payload: {} } })
    expect(unknown.key).toBe('mail:v2:acc:Archive:2026:unknown:42')
    expect(migrateMailTaskIdentity(unknown)).toBe(unknown)
  })

  it('different mailbox generations never share an event identity', () => {
    const one = { accountId: 'acc', folder: 'INBOX', uid: 42, uidValidity: 1 }
    expect(mailKeyOf(one)).not.toBe(mailKeyOf({ ...one, uidValidity: 2 }))
  })
})
