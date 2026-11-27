// @vitest-environment jsdom
/**
 * 看板链上的「运行中 / 等待中」。
 *
 * 这两盏灯曾经永远不亮：记录格的 key 是 `node-<uuid>`，而进度里存的是流程图节点 id
 * （`call-github`）——两个域对不上，比对永远为假。这里钉住修复后的对齐规则。
 *
 * @module @free-lzj/dsh-workbench/tests/board-chain
 */

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ChainLine, stepsOf, withProgress, type ChainStep } from '../src/client/workbench/board.tsx'
import { zh, type Translate } from '../src/client/locales.ts'
import type { Task, TaskProgress } from '../src/protocol.ts'

const t: Translate = (key, params) => {
  const template: string = (zh as Record<string, string>)[key] ?? key
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (match, name: string) => String(params[name] ?? match))
}

afterEach(cleanup)

/** 一条只有一格记录的任务；记录 id 与图节点 id 刻意不同，就像真实数据那样。 */
function task(): Task {
  return {
    id: 'task-1',
    connector: 'mail',
    triggerId: 'mail:new',
    key: 'mail:one',
    title: '一件事',
    at: '2026-11-21T00:00:00.000Z',
    updatedAt: '2026-11-21T00:00:00.000Z',
    phase: {
      phase: 'waiting',
      since: '2026-11-21T00:00:00.000Z',
      wait: { on: 'session', token: 'session:session-1', sessionId: 'session-1', detail: '等会话 session-1 干完' },
    },
    handling: { kind: 'unseen' },
    nodes: [{
      id: 'node-1',
      nodeId: 'call-github',
      kind: 'session',
      at: '2026-11-21T00:00:00.000Z',
      ok: true,
      detail: '等会话 session-1 干完',
    }],
  } as unknown as Task
}

/** 一格的渲染形态。 */
function step(): ChainStep {
  return { key: 'node-1', nodeId: 'call-github', kind: 'session', title: '开个会话', detail: '', ok: true, at: 0 }
}

/** 只差还没落记录的那一份进度。 */
function progress(patch: Partial<TaskProgress>): TaskProgress {
  return { done: [], satisfied: [], ready: [], suspends: 0, ...patch }
}

describe('看板链的进度点亮', () => {
  it('记录格带上流程图节点 id，而不是只有记录自己的 id', () => {
    const [only] = stepsOf(task(), t)
    expect(only?.key).toBe('node-1')
    expect(only?.nodeId).toBe('call-github')
  })

  it('挂起在该节点上时，这一格显示「等待中」', () => {
    render(<ChainLine steps={[step()]} t={t} progress={progress({ suspendedAt: 'call-github' })} />)
    expect(screen.getByText(zh.chainWaiting)).toBeTruthy()
  })

  it('节点在跑时显示「运行中」', () => {
    render(<ChainLine steps={[step()]} t={t} progress={progress({ running: ['call-github'] })} />)
    expect(screen.getByText(zh.chainRunning)).toBeTruthy()
  })

  it('进度里的节点已经在记录里，就不再补一格空的', () => {
    const steps = withProgress([step()], progress({ running: ['call-github'] }))
    expect(steps).toHaveLength(1)
  })

  it('进度里的节点还没落记录时，补一格并带上图节点 id', () => {
    const steps = withProgress([], progress({ ready: ['call-github'] }))
    expect(steps).toHaveLength(1)
    expect(steps[0]?.nodeId).toBe('call-github')
  })
})
