/**
 * 旧台账与坏文件：迁移不能把「已经藏起来」这件事丢掉。
 *
 * 这两个方向都必须测到——旧版本把隐藏记在行上、隐藏集合文件是本版才有的；
 * 而文件坏掉时如果直接当空，用户会发现侧边栏里突然冒出几百个会话。
 *
 * @module @free-lzj/dsh-workbench/tests/runs.migrate
 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HIDDEN_FILE, hiddenWith, hiddenWithout, migrateHidden, readHidden } from '../src/runs/hidden.ts'
import { RunLedger } from '../src/runs/ledger.ts'
import { migrateRuns } from '../src/runs/store.ts'
import type { RunRecord } from '../src/runs/types.ts'

const roots: string[] = []

/** One scratch home, remembered for cleanup. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-workbench-migrate-'))
  roots.push(dir)
  return dir
}

/** The state directory inside a scratch home. */
function stateDir(home: string): string {
  const dir = join(home, 'dsh-workbench')
  mkdirSync(dir, { recursive: true })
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
  it('keeps the workspace-hiding marker older versions wrote', () => {
    const file = migrateRuns({ version: 1, runs: [row({ workspace: 'workspace-1', hidden: true, hideWorkspace: true })] })
    expect(file.runs[0]).toMatchObject({ hidden: true, hideWorkspace: true })
  })

  it('turns a historical agent row into a session instead of dropping it', () => {
    // agent 这个类别撤了，但它代表的事实（工作台建了一个会话）不能丢：按会话读回来。
    const file = migrateRuns([{ ...row(), kind: 'agent', state: 'stopped' }])
    expect(file.runs).toHaveLength(1)
    expect(file.runs[0]?.kind).toBe('session')
    expect(file.runs[0]?.state).toBe('stopped')
  })

  it('does not invent a workspace marker on a row that never had one', () => {
    const file = migrateRuns([row()])
    expect(file.runs[0]?.hideWorkspace).toBeUndefined()
    expect(file.runs[0]?.hidden).toBeUndefined()
  })
})

describe('migrateHidden', () => {
  it('dedupes and keeps the order it was written in', () => {
    expect(migrateHidden({ sessions: ['b', 'a', 'b'], workspaces: ['w', 'w'] })).toEqual({
      version: 1,
      sessions: ['b', 'a'],
      workspaces: ['w'],
    })
  })

  it('ignores values that are not ids', () => {
    expect(migrateHidden({ sessions: ['a', '', 3, null, 'b'], workspaces: 'nope' })).toEqual({
      version: 1,
      sessions: ['a', 'b'],
      workspaces: [],
    })
  })

  it('is idempotent', () => {
    const once = migrateHidden({ sessions: ['a'], workspaces: ['w'] })
    expect(migrateHidden(once)).toEqual(once)
  })

  it('starts empty when the document is not an object', () => {
    expect(migrateHidden('nonsense')).toEqual({ version: 1, sessions: [], workspaces: [] })
  })
})

describe('hiddenWith / hiddenWithout', () => {
  it('keeps the workspace pinned while another row still asks for it', () => {
    const base = hiddenWith({ version: 1, sessions: [], workspaces: [] }, 'session-1', 'workspace-1', true)
    const both = hiddenWith(base, 'session-2', 'workspace-1', true)
    const released = hiddenWithout(both, 'session-1', 'workspace-1', true)
    expect(released.sessions).toEqual(['session-2'])
    expect(released.workspaces).toEqual(['workspace-1'])
  })

  it('does not pin a workspace when only the session is hidden', () => {
    const file = hiddenWith({ version: 1, sessions: [], workspaces: [] }, 'session-1', 'workspace-1', false)
    expect(file.workspaces).toEqual([])
  })
})

describe('readHidden', () => {
  it('reports a missing file without treating it as an error', async () => {
    expect((await readHidden(scratch())).kind).toBe('missing')
  })

  it('moves a broken file aside instead of overwriting it', async () => {
    const home = scratch()
    writeFileSync(join(stateDir(home), HIDDEN_FILE), '{not json')
    const read = await readHidden(home)
    expect(read.kind).toBe('broken')
    expect(read.kind === 'broken' ? read.backup : undefined).toBeDefined()
    expect(readdirSync(join(home, 'dsh-workbench')).some((name) => name.startsWith(`${HIDDEN_FILE}.bad-`))).toBe(true)
  })
})

describe('RunLedger boot', () => {
  it('rebuilds the hidden set from rows when the hidden file is garbage', async () => {
    const home = scratch()
    writeFileSync(join(stateDir(home), 'runs.json'), JSON.stringify({
      version: 1,
      runs: [row({ sessionId: 'session-1', workspace: 'workspace-1', hidden: true, hideWorkspace: true })],
    }))
    writeFileSync(join(stateDir(home), HIDDEN_FILE), '{oops')
    const warnings: string[] = []
    const ledger = new RunLedger({ home, debounceMs: 0, warn: (line) => warnings.push(line) })
    await ledger.ready()
    expect(ledger.hiddenSessionIds()).toEqual(['session-1'])
    expect(ledger.hiddenWorkspaceIds()).toEqual(['workspace-1'])
    expect(warnings.some((line) => line.includes('损坏'))).toBe(true)

    await ledger.flush()
    const rewritten = await readHidden(home)
    expect(rewritten.kind === 'ok' ? rewritten.file.sessions : []).toEqual(['session-1'])
  })

  it('stamps the hidden set back onto the rows it kept', async () => {
    const home = scratch()
    writeFileSync(join(stateDir(home), 'runs.json'), JSON.stringify({
      version: 1,
      // 行上没有 hidden：旧版本丢掉过这个字段，集合才是权威。
      runs: [row({ sessionId: 'session-1', workspace: 'workspace-1' })],
    }))
    writeFileSync(join(stateDir(home), HIDDEN_FILE), JSON.stringify({
      version: 1,
      sessions: ['session-1'],
      workspaces: ['workspace-1'],
    }))
    const ledger = new RunLedger({ home, debounceMs: 0 })
    await ledger.ready()
    const kept = ledger.bySession('session-1')
    expect(kept?.hidden).toBe(true)
    expect(kept?.hideWorkspace).toBe(true)
    expect(existsSync(join(home, 'dsh-workbench', 'runs.json'))).toBe(true)
  })
})
