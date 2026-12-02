/**
 * 宿主的「谁在跑」能力探测：空集只有在能力存在时才可信。
 *
 * 对账把「没有活跃会话」当成事实，前提是宿主真的会报活跃。这里测的就是这条前提：
 * 缺服务、缺 list、list 为空、agent 不实现 isActive——都不能算「问到了」。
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

  it('answers false when no agent implements isActive', () => {
    expect(canReportActivity({ list: () => [agent()] })).toBe(false)
  })
})

describe('runningSessionsOf', () => {
  it('reports only the agents driving a turn', () => {
    const idle = agent({ isActive: () => false, session: { id: 'session-idle' } })
    const busy = agent({ isActive: () => true, session: { id: 'session-busy', header: { cwd: 'D:/project' } } })
    expect(runningSessionsOf({ list: () => [idle, busy] })).toEqual([{ sessionId: 'session-busy', cwd: 'D:/project' }])
  })

  it('answers nothing without the service', () => {
    expect(runningSessionsOf(undefined)).toEqual([])
  })
})
