/**
 * `workbench-task` preset 里那一个工具：里程碑上报。
 *
 * 这一层不碰 cordis 生命周期：`apply` 只认 `ctx.get` 与 `ctx.effect`，一个假上下文
 * 就够。要证明的是「谁在报、报了什么、报不成时说什么人话」——注册作用域由 preset
 * 机制负责，不在这一层测。
 *
 * @module @free-lzj/dsh-workbench/tests/preset-milestone
 */

import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import apply, { TASK_MILESTONE_TOOL } from '../src/preset/milestone.ts'

/** 一个已注册工具的最小形状。 */
interface RegisteredTool {
  readonly name: string
  execute(args: unknown, exec?: unknown): Promise<{ ok: boolean; message: string }>
}

/**
 * 造一个假上下文。
 * @param services - 可替换的服务表（tools / workbench）。
 * @returns 上下文。
 */
function contextOf(services: Map<string, unknown>): Context {
  return {
    get: (name: string) => services.get(name),
    effect: (run: () => unknown) => {
      const disposer = run()
      return typeof disposer === 'function' ? disposer : () => undefined
    },
  } as unknown as Context
}

/** 一个记账的工具注册表。 */
function registry(registered: RegisteredTool[]): Map<string, unknown> {
  return new Map([['tools', {
    register(definition: unknown): () => void {
      registered.push(definition as RegisteredTool)
      return () => undefined
    },
  }]])
}

describe('里程碑工具（preset 条目）', () => {
  it('注册成一个叫 task_milestone 的工具', () => {
    const registered: RegisteredTool[] = []
    apply(contextOf(registry(registered)))
    expect(registered.map(tool => tool.name)).toContain(TASK_MILESTONE_TOOL)
  })

  it('没有会话上下文时明说，不乱报', async () => {
    const registered: RegisteredTool[] = []
    apply(contextOf(registry(registered)))
    const tool = registered[0] as RegisteredTool
    const answer = await tool.execute({ status: 'done', result: '做完了' }, {})
    expect(answer.ok).toBe(false)
    expect(answer.message).toContain('只能在会话里调用')
  })

  it('把会话 id 与结果原样交给任务引擎', async () => {
    const registered: RegisteredTool[] = []
    const calls: { sessionId: string; report: unknown }[] = []
    const services = registry(registered)
    services.set('workbench', {
      tasks: {
        async reportMilestone(sessionId: string, report: unknown) {
          calls.push({ sessionId, report })
          return { ok: true, message: '会话报完成，任务已继续' }
        },
      },
    })
    apply(contextOf(services))
    const tool = registered[0] as RegisteredTool
    const answer = await tool.execute(
      { status: 'done', result: '修好了', data: { pr: 7 } },
      { agent: { session: { id: 'session-1' } } },
    )
    expect(answer).toMatchObject({ ok: true, message: '会话报完成，任务已继续' })
    expect(calls).toEqual([{
      sessionId: 'session-1',
      report: { status: 'done', result: '修好了', data: { pr: 7 } },
    }])
  })

  it('认宿主真实形状（agent.session.id），也兼容早期的 agent.sessionId', async () => {
    const registered: RegisteredTool[] = []
    const calls: string[] = []
    const services = registry(registered)
    services.set('workbench', {
      tasks: {
        async reportMilestone(sessionId: string) {
          calls.push(sessionId)
          return { ok: true, message: 'ok' }
        },
      },
    })
    apply(contextOf(services))
    const tool = registered[0] as RegisteredTool
    await tool.execute({ status: 'working' }, { agent: { session: { id: 'session-real' } } })
    await tool.execute({ status: 'working' }, { agent: { sessionId: 'session-legacy' } })
    expect(calls).toEqual(['session-real', 'session-legacy'])
  })

  it('引擎不在时说人话，而不是半挂', async () => {
    const registered: RegisteredTool[] = []
    apply(contextOf(registry(registered)))
    const tool = registered[0] as RegisteredTool
    const answer = await tool.execute({ status: 'working' }, { agent: { session: { id: 'session-1' } } })
    expect(answer.ok).toBe(false)
    expect(answer.message).toContain('没有任务引擎')
  })

  it('空结果不写进上报里（`done` 没结果时留空，不发明一句话）', async () => {
    const registered: RegisteredTool[] = []
    const calls: unknown[] = []
    const services = registry(registered)
    services.set('workbench', {
      tasks: {
        async reportMilestone(_sessionId: string, report: unknown) {
          calls.push(report)
          return { ok: true, message: 'ok' }
        },
      },
    })
    apply(contextOf(services))
    const tool = registered[0] as RegisteredTool
    await tool.execute({ status: 'done', result: '   ' }, { agent: { session: { id: 'session-1' } } })
    expect(calls).toEqual([{ status: 'done' }])
  })
})
