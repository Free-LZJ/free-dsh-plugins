/**
 * 对账：把台账行对回宿主的现状。
 *
 * 规则本身是纯函数，所以这里既测纯函数（边界最清楚），也测台账入口一次跑完
 * 后的净效果——「行落定了」和「隐藏集合里的死条目清掉了」是同一件事的两面。
 *
 * @module @free-lzj/dsh-workbench/tests/runs.reconcile
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HIDDEN_FILE, emptyHidden, type HiddenFile } from '../src/runs/hidden.ts'
import { RunLedger } from '../src/runs/ledger.ts'
import { RUN_CALL_STALE_MS, RUN_START_GRACE_MS, planHiddenCleanup, planRunSettles } from '../src/runs/reconcile.ts'
import type { RunRecord } from '../src/runs/types.ts'

const NOW = Date.parse('2026-11-26T09:00:00.000Z')
const roots: string[] = []

/** One scratch home, remembered for cleanup. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-workbench-reconcile-'))
  roots.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A row that started `ageMs` before NOW. */
function run(ageMs: number, patch: Partial<RunRecord> = {}): RunRecord {
  const at = new Date(NOW - ageMs).toISOString()
  return {
    id: 'run-1',
    kind: 'session',
    title: '派单',
    state: 'running',
    at,
    updatedAt: at,
    origin: { source: 'open_session' },
    ...patch,
  }
}

/** A hidden-set document with the given ids. */
function hiddenOf(sessions: string[], workspaces: string[]): HiddenFile {
  return { version: 1, sessions, workspaces }
}

const stale = RUN_START_GRACE_MS + 60_000

describe('planRunSettles', () => {
  it('leaves a session alone while the host still reports it active', () => {
    expect(planRunSettles([run(stale, { sessionId: 'session-1' })], { active: new Set(['session-1']) }, { now: NOW })).toEqual([])
  })

  it('moves a waiting session back to running when the host reports it active', () => {
    const plans = planRunSettles([run(stale, { state: 'waiting', sessionId: 'session-1' })], { active: new Set(['session-1']) }, { now: NOW })
    expect(plans).toEqual([{ id: 'run-1', patch: { state: 'running' } }])
  })

  it('waits on a session the host has not reported yet', () => {
    const plans = planRunSettles([run(1_000, { sessionId: 'session-1' })], { active: new Set<string>() }, { now: NOW })
    expect(plans).toEqual([{ id: 'run-1', patch: { state: 'waiting' } }])
  })

  it('settles it done once the grace window is over', () => {
    const plans = planRunSettles([run(stale, { sessionId: 'session-1' })], { active: new Set<string>() }, { now: NOW })
    expect(plans).toEqual([{ id: 'run-1', patch: { state: 'done', detail: '会话已结束' } }])
  })

  it('keeps a detail the row already carries', () => {
    const plans = planRunSettles([run(stale, { sessionId: 'session-1', detail: '等审批' })], { active: new Set<string>() }, { now: NOW })
    expect(plans).toEqual([{ id: 'run-1', patch: { state: 'done' } }])
  })

  it('stops a session the host says is gone', () => {
    const plans = planRunSettles([run(stale, { sessionId: 'session-1' })], { active: new Set<string>(), exists: () => false }, { now: NOW })
    expect(plans).toEqual([{ id: 'run-1', patch: { state: 'stopped', detail: '会话已经不在了' } }])
  })

  it('does not touch sessions when the host cannot say who is running', () => {
    expect(planRunSettles([run(stale, { sessionId: 'session-1' })], {}, { now: NOW })).toEqual([])
  })

  it('stops a model call that never came back', () => {
    const plans = planRunSettles([run(RUN_CALL_STALE_MS, { kind: 'llm', title: '分诊' })], { active: new Set<string>() }, { now: NOW })
    expect(plans).toEqual([{ id: 'run-1', patch: { state: 'stopped', detail: '没有等到结果，可能已中断' } }])
  })

  it('leaves a fresh model call alone', () => {
    expect(planRunSettles([run(1_000, { kind: 'llm' })], { active: new Set<string>() }, { now: NOW })).toEqual([])
  })

  it('leaves settled rows alone', () => {
    expect(planRunSettles([run(stale, { state: 'done', sessionId: 'session-1' })], { active: new Set<string>() }, { now: NOW })).toEqual([])
  })
})

describe('planHiddenCleanup', () => {
  it('does nothing without a session table', () => {
    expect(planHiddenCleanup([], emptyHidden(), {})).toEqual({ sessions: [] })
  })

  it('forgets a hidden session that no longer exists anywhere', () => {
    expect(planHiddenCleanup([], hiddenOf(['session-gone'], []), { exists: () => false })).toEqual({
      sessions: ['session-gone'],
    })
  })

  it('keeps a hidden session the ledger still knows', () => {
    const rows = [run(stale, { sessionId: 'session-1' })]
    expect(planHiddenCleanup(rows, hiddenOf(['session-1'], []), { exists: () => false }).sessions).toEqual([])
  })

  it('keeps a hidden session the host still reports active', () => {
    expect(planHiddenCleanup([], hiddenOf(['session-1'], []), { active: new Set(['session-1']), exists: () => false }).sessions).toEqual([])
  })

  // 工作区条目不由行决定：行会被 trimRuns 淘汰，拿行当依据会让专属工作区自己冒回侧边栏。
  it('never touches hidden workspaces', () => {
    const rows = [run(stale, { workspace: 'workspace-1', hidden: true, hideWorkspace: true })]
    expect(planHiddenCleanup(rows, hiddenOf([], ['workspace-1']), { exists: () => false })).toEqual({ sessions: [] })
  })
})

describe('RunLedger.reconcile', () => {
  it('settles rows and prunes the hidden set in one pass', async () => {
    const home = scratch()
    mkdirSync(join(home, 'dsh-workbench'), { recursive: true })
    writeFileSync(join(home, 'dsh-workbench', HIDDEN_FILE), JSON.stringify({
      version: 1,
      sessions: ['session-gone'],
      workspaces: [],
    }))
    const ledger = new RunLedger({ home, debounceMs: 0 })
    await ledger.ready()
    const row = ledger.record({
      kind: 'session',
      title: '派单',
      sessionId: 'session-1',
      workspace: 'workspace-1',
      hidden: true,
      hideWorkspace: true,
      origin: { source: 'open_session' },
    })

    const changed = ledger.reconcile({ active: new Set<string>(), exists: () => false }, Date.now() + stale)
    expect(changed).toBeGreaterThan(0)
    expect(ledger.list().find((item) => item.id === row.id)?.state).toBe('stopped')
    // 行还在台账里：隐藏条目不能因为「会话没了」就被清——用户还看得见它，也还能点「放回」。
    expect(ledger.hiddenSessionIds()).toEqual(['session-1'])
    expect(ledger.hiddenWorkspaceIds()).toEqual(['workspace-1'])
  })

  // 回归：行被 500 条上限挤掉之后，专属工作区不能因为「没有行指着它了」自己冒回侧边栏。
  it('keeps a hidden workspace after its row was trimmed away', async () => {
    const home = scratch()
    const ledger = new RunLedger({ home, limit: 1, debounceMs: 0 })
    await ledger.ready()
    const row = ledger.record({
      kind: 'session',
      title: '派单',
      sessionId: 'session-1',
      workspace: 'workspace-1',
      hidden: true,
      hideWorkspace: true,
      origin: { source: 'open_session' },
    })
    // 只有落定的行会被淘汰；活跃行是受保护的（见 trimRuns）。
    ledger.settle(row.id, { state: 'done' })
    ledger.record({ kind: 'llm', title: '标题', detail: '第一次调用', origin: { source: 'task', taskId: 'task-1' } })
    ledger.record({ kind: 'llm', title: '标题', detail: '第二次调用', origin: { source: 'task', taskId: 'task-1' } })
    expect(ledger.list().some((item) => item.sessionId === 'session-1')).toBe(false)

    ledger.reconcile({ active: new Set<string>(), exists: () => false }, Date.now() + stale)

    expect(ledger.hiddenSessionIds()).toEqual([])
    expect(ledger.hiddenWorkspaceIds()).toEqual(['workspace-1'])
  })

  // 回归：清一个死掉的会话时，不能顺手把它所属的工作区条目一起清掉。
  it('prunes a dead session without dropping its workspace entry', async () => {
    const home = scratch()
    mkdirSync(join(home, 'dsh-workbench'), { recursive: true })
    writeFileSync(join(home, 'dsh-workbench', HIDDEN_FILE), JSON.stringify({
      version: 1,
      sessions: ['session-gone'],
      workspaces: ['workspace-1'],
    }))
    const ledger = new RunLedger({ home, debounceMs: 0 })
    await ledger.ready()

    ledger.reconcile({ exists: () => false }, Date.now())

    expect(ledger.hiddenSessionIds()).toEqual([])
    expect(ledger.hiddenWorkspaceIds()).toEqual(['workspace-1'])
  })
})
