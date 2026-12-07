/**
 * 宿主的「谁在跑」能力探测：空集只有在能力存在时才可信。
 *
 * 对账把「没有活跃会话」当成事实，前提是宿主真的会报活跃。这里测的就是这条前提：
 * 缺服务、缺 list、list 为空、agent 既不报 status 也不实现 isActive——都不能算「问到了」。
 * 宿主 Agent 的权威字段是 status（`idle` / `running`），isActive 只是旧部署的回落；
 * 读错字段不会报错，只会让每一行永远像在跑（这正是修复的那个 bug）。
 *
 * @module @free-lzj/dsh-workbench/tests/workbench/harness-session
 */

import { describe, expect, it } from 'vitest'
import { canReportActivity, runningSessionsOf, type HarnessAgentLike } from '../../src/workbench/harness-session.ts'

/** One live agent stub, with only the fields the case needs. */
function agent(patch: Partial<HarnessAgentLike> = {}): HarnessAgentLike {
  return { followup: () => undefined, ...patch }
}

describe('canReportActivity', () => {
  it('answers false without the agents service', () => {
    expect(canReportActivity(undefined)).toBe(false)
  })

  it('answers false when the service cannot list agents', () => {
    expect(canReportActivity({})).toBe(false)
  })

  it('answers false for an empty list: nothing proves the capability', () => {
    expect(canReportActivity({ list: () => [] })).toBe(false)
  })

  it('answers true when a live agent reports activity', () => {
    expect(canReportActivity({ list: () => [agent({ isActive: () => false })] })).toBe(true)
  })

  it('answers false when no agent reports activity at all', () => {
    expect(canReportActivity({ list: () => [agent()] })).toBe(false)
  })

  it('answers true when a live agent reports status, even when idle', () => {
    expect(canReportActivity({ list: () => [agent({ status: 'idle' })] })).toBe(true)
  })

  it('still answers true for the older isActive deployments', () => {
    expect(canReportActivity({ list: () => [agent({ isActive: () => false })] })).toBe(true)
  })
})

describe('runningSessionsOf', () => {
  it('reports only the agents driving a turn', () => {
    const idle = agent({ status: 'idle', session: { id: 'session-idle' } })
    const busy = agent({ status: 'running', session: { id: 'session-busy', header: { cwd: 'D:/project' } } })
    expect(runningSessionsOf({ list: () => [idle, busy] })).toEqual([{ sessionId: 'session-busy', cwd: 'D:/project' }])
  })

  it('reads status first: a stale isActive cannot keep a settled agent running', () => {
    const settled = agent({ status: 'idle', isActive: () => true, session: { id: 'session-settled' } })
    expect(runningSessionsOf({ list: () => [settled] })).toEqual([])
  })

  it('falls back to isActive when the host reports no status', () => {
    const busy = agent({ isActive: () => true, session: { id: 'session-legacy' } })
    expect(runningSessionsOf({ list: () => [busy] })).toEqual([{ sessionId: 'session-legacy' }])
  })

  it('answers nothing without the service', () => {
    expect(runningSessionsOf(undefined)).toEqual([])
  })
})
