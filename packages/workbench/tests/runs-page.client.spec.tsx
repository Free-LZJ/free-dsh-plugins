// @vitest-environment jsdom
/**
 * 执行体页：一张卡片是一个执行体，按归属分组，失败在列表层就能看见。
 *
 * 这一页存在的理由是「会话只是其中一种」。所以回归点都落在**混合**上：一次派单会话、
 * 一次模型调用、一个预设 agent 同时在一屏里，各自带自己的归属与状态；筛选不会把它们
 * 混成一个桶；失败原因不用点开就能看到。
 *
 * @module @free-lzj/dsh-workbench/tests/runs-page
 */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { RunsPage } from '../src/client/runs.tsx'
import { zh, type Translate } from '../src/client/locales.ts'
import type { RunOp, RunRecord } from '../src/protocol.ts'

const t: Translate = (key, params) => {
  const template: string = (zh as Record<string, string>)[key] ?? key
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (match, name: string) => String(params[name] ?? match))
}

/** 页面渲染的「现在」：固定在某个上午，免得跨零点时 today 窗口自己变。 */
const NOW = new Date('2026-11-26T10:00:00+08:00').getTime()

/** 相对现在的一段时间，转成台账里的 ISO 时刻。 */
function ago(minutes: number): string {
  return new Date(NOW - minutes * 60 * 1000).toISOString()
}

/** 一条只填必需字段的台账行。 */
function run(overrides: Partial<RunRecord> & Pick<RunRecord, 'id' | 'kind' | 'state'>): RunRecord {
  return {
    title: overrides.id,
    at: ago(1),
    updatedAt: ago(1),
    origin: { source: 'test' },
    ...overrides,
  }
}

/** 三行混合台账：同一个任务下的会话与模型调用，再加一个无归属的 agent。 */
function ledger(): RunRecord[] {
  return [
    run({
      id: 'r-session',
      kind: 'session',
      state: 'running',
      title: '派单会话',
      at: ago(5),
      updatedAt: ago(2),
      sessionId: 'session-1',
      workspace: 'w-1',
      origin: { source: 'open_session', taskId: 'task-1', flowId: 'mail:new', nodeId: 'call-agent' },
    }),
    run({
      id: 'r-llm',
      kind: 'llm',
      state: 'failed',
      title: '邮件分诊',
      at: ago(9),
      updatedAt: ago(9),
      model: 'deepseek-chat',
      failure: '调用模型失败：超时',
      origin: { source: 'mail', taskId: 'task-1', nodeId: 'classify' },
    }),
    run({
      id: 'r-agent',
      kind: 'agent',
      state: 'done',
      title: '早报',
      at: ago(20),
      updatedAt: ago(15),
      sessionId: 'session-2',
      origin: { source: 'schedule' },
    }),
  ]
}

/**
 * 把页面挂起来。
 * @param rows - 台账行。
 * @param actOnRun - 记录动词调用；默认什么都不做。
 * @returns 渲染结果与调用记录。
 */
function mount(rows: readonly RunRecord[], actOnRun?: (id: string, op: RunOp) => Promise<{ ok: boolean }>): {
  calls: { id: string; op: RunOp }[]
} {
  const calls: { id: string; op: RunOp }[] = []
  render(
    <RunsPage
      t={t}
      useRuns={(select) => select(rows)}
      now={NOW}
      actOnRun={actOnRun ?? ((id, op) => {
        calls.push({ id, op })
        return Promise.resolve({ ok: true })
      })}
    />,
  )
  return { calls }
}

afterEach(cleanup)

describe('执行体页', () => {
  it('一屏里分清会话、模型调用和 agent', () => {
    mount(ledger())
    expect(screen.getByText('派单会话')).toBeDefined()
    expect(screen.getByText('邮件分诊')).toBeDefined()
    expect(screen.getByText('早报')).toBeDefined()
    // 类别标签各自出现一次，不合并成「会话」。
    expect(screen.getAllByText('模型调用').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Agent').length).toBeGreaterThan(0)
  })

  it('按归属分组，而不是一整列排下来', () => {
    mount(ledger())
    // 同一个 taskId 的两行落在同一组，组头带计数。
    const groups = screen.getAllByRole('article')
    expect(groups.length).toBeGreaterThan(0)
    const titled = screen.getAllByText(/^任务 · /)
    expect(titled.length).toBe(1)
    const group = titled[0]?.closest('section')
    expect(group).not.toBeNull()
    expect(within(group as HTMLElement).getAllByRole('article').length).toBe(2)
    // 无归属的那一行自成一组。
    expect(screen.getByText('工作台直接发起')).toBeDefined()
  })

  it('失败原因不点开就能看到', () => {
    mount(ledger())
    expect(screen.getAllByText('调用模型失败：超时').length).toBeGreaterThan(0)
  })

  it('统计条数的是当前时间窗里的样子', () => {
    mount(ledger())
    const stats = screen.getAllByText(/^\d+$/)
    const values = stats.map((node) => node.textContent)
    expect(values).toContain('1')
  })

  it('筛选只留下那一类', () => {
    mount(ledger())
    fireEvent.click(screen.getByRole('tab', { name: '模型调用' }))
    expect(screen.getByText('邮件分诊')).toBeDefined()
    expect(screen.queryByText('派单会话')).toBeNull()
    expect(screen.queryByText('早报')).toBeNull()
  })

  it('时间窗过滤掉昨天的行', () => {
    const rows = [...ledger(), run({
      id: 'r-old',
      kind: 'session',
      state: 'done',
      title: '前天的会话',
      at: new Date(NOW - 2 * 24 * 60 * 60 * 1000).toISOString(),
      updatedAt: new Date(NOW - 2 * 24 * 60 * 60 * 1000).toISOString(),
      origin: { source: 'open_session' },
    })]
    mount(rows)
    expect(screen.queryByText('前天的会话')).toBeNull()
    fireEvent.click(screen.getByText('不限'))
    expect(screen.getByText('前天的会话')).toBeDefined()
  })

  it('点一行在右侧看详情，再点关闭收起来', () => {
    mount(ledger())
    fireEvent.click(screen.getByText('派单会话'))
    const detail = screen.getByLabelText('执行体详情')
    expect(within(detail).getByText(/open_session/)).toBeDefined()
    expect(within(detail).getByText(/session-1/)).toBeDefined()
    fireEvent.click(within(detail).getByText('关闭'))
    expect(screen.queryByLabelText('执行体详情')).toBeNull()
  })

  it('停止是发给 Host 的动词，不是本地改状态', async () => {
    const { calls } = mount(ledger())
    fireEvent.click(screen.getByText('派单会话'))
    const detail = screen.getByLabelText('执行体详情')
    fireEvent.click(within(detail).getByText('停止'))
    await Promise.resolve()
    expect(calls).toEqual([{ id: 'r-session', op: 'stop' }])
  })

  it('空台账说的是「还没有」，不是「都跑完了」', () => {
    mount([])
    expect(screen.getByText(/这里会出现一行/)).toBeDefined()
  })
})
