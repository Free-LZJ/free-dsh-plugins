/**
 * The execution ledger and its file.
 *
 * Two things are worth testing here and nothing else: the **file survives** an
 * older shape (a bare array, or an object without a version), and the in-memory
 * ledger answers the two questions the sidebar asks it — which sessions, and
 * which workspaces, are hidden.
 *
 * @module @free-lzj/dsh-workbench/tests/runs
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RunLedger } from '../src/runs/ledger.ts'
import { migrateRuns, trimRuns } from '../src/runs/store.ts'
import { RUNS_LIMIT, type RunRecord } from '../src/runs/types.ts'

const roots: string[] = []

/** One scratch home, remembered for cleanup. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-workbench-runs-'))
  roots.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A complete row; tests override one field at a time. */
function row(patch: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'run-1',
    kind: 'session',
    title: '修登录',
    state: 'running',
    at: '2026-11-26T08:00:00.000Z',
    updatedAt: '2026-11-26T08:00:00.000Z',
    origin: { source: 'open_session' },
    ...patch,
  }
}

describe('migrateRuns', () => {
  it('accepts the older bare array', () => {
    const file = migrateRuns([row(), row({ id: 'run-2' })])
    expect(file.version).toBe(1)
    expect(file.runs).toHaveLength(2)
  })

  it('accepts an object without a version', () => {
    const file = migrateRuns({ runs: [row()] })
    expect(file.version).toBe(1)
    expect(file.runs).toHaveLength(1)
  })

  it('is idempotent', () => {
    const once = migrateRuns({ version: 1, runs: [row()] })
    const twice = migrateRuns(once)
    expect(twice).toEqual(once)
  })

  it('drops rows it cannot use instead of failing the whole file', () => {
    const file = migrateRuns([
      row(),
      { id: 'bad', kind: 'nope' },
      { title: 'no id' },
      'garbage',
    ])
    expect(file.runs.map((run) => run.id)).toEqual(['run-1'])
  })

  it('keeps a missing origin usable rather than inventing an owner', () => {
    const file = migrateRuns([{ id: 'run-3', kind: 'llm', title: '分诊', state: 'done', at: '2026-11-26T08:00:00.000Z', updatedAt: '2026-11-26T08:00:00.000Z' }])
    expect(file.runs[0]?.origin.source).toBe('unknown')
  })

  it('starts from an empty ledger when the document is not a ledger at all', () => {
    expect(migrateRuns('nonsense').runs).toEqual([])
    expect(migrateRuns(undefined).runs).toEqual([])
  })
})

describe('trimRuns', () => {
  it('keeps the newest rows and says nothing about the rest', () => {
    const rows = Array.from({ length: 5 }, (_, index) => row({
      id: `run-${String(index)}`,
      at: new Date(Date.UTC(2026, 10, 26, 8, index)).toISOString(),
    }))
    const kept = trimRuns(rows, 2)
    expect(kept.map((run) => run.id)).toEqual(['run-4', 'run-3'])
  })

  it('defaults to the documented limit', () => {
    const rows = Array.from({ length: RUNS_LIMIT + 3 }, (_, index) => row({ id: `run-${String(index)}` }))
    expect(trimRuns(rows)).toHaveLength(RUNS_LIMIT)
  })
})

describe('RunLedger', () => {
  it('answers which sessions and workspaces the sidebar must skip', () => {
    const ledger = new RunLedger({ home: scratch(), debounceMs: 0 })
    const run = ledger.record({
      kind: 'session',
      title: '修登录',
      sessionId: 'session-1',
      workspace: 'workspace-1',
      hidden: true,
      origin: { source: 'open_session' },
    })
    expect(ledger.hiddenSessionIds()).toEqual(['session-1'])
    expect(ledger.hiddenWorkspaceIds()).toEqual(['workspace-1'])
    ledger.settle(run.id, { hidden: false })
    expect(ledger.hiddenSessionIds()).toEqual([])
  })

  it('ignores a settle for a row it does not have', () => {
    const ledger = new RunLedger({ home: scratch(), debounceMs: 0 })
    expect(ledger.settle('missing', { state: 'done' })).toBeUndefined()
  })

  it('writes what it holds, and reads it back', async () => {
    const home = scratch()
    const ledger = new RunLedger({ home, debounceMs: 0 })
    const run = ledger.record({
      kind: 'llm',
      title: '邮件分诊',
      model: 'deepseek-chat',
      origin: { source: 'mail-classify', ruleId: 'rule-1' },
    })
    ledger.settle(run.id, { state: 'done', detail: '已分到「发票」' })
    await ledger.flush()

    const written = JSON.parse(readFileSync(join(home, 'dsh-workbench', 'runs.json'), 'utf8')) as { runs: RunRecord[] }
    expect(written.runs).toHaveLength(1)
    expect(written.runs[0]?.state).toBe('done')
    expect(written.runs[0]?.origin.ruleId).toBe('rule-1')

    const reopened = new RunLedger({ home, debounceMs: 0 })
    await reopened.ready()
    expect(reopened.list()).toHaveLength(1)
    expect(reopened.bySession('session-1')).toBeUndefined()
  })
})
