/**
 * 五个 agent 工具的契约：它们出现在工具表里、真的调了工作台/会话服务，缺能力时
 * 说人话而不是半挂。
 *
 * 这一层不碰 cordis 的真实生命周期：`registerAgentTools` 只认 `ctx.get` 与 `ctx.logger`，
 * 所以一个假上下文就够（与 `mount.spec.ts` 用假 Context 的理由一样）。
 *
 * @module @free-lzj/dsh-workbench/tests/tool
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkbenchHost } from '../src/workbench-host.ts'
import type { WorkbenchNotice } from '../src/protocol.ts'
import { registerAgentTools } from '../src/tools.ts'

/** 每个测试自己拥有的目录，跑完删掉。 */
const dirs: string[] = []

afterEach(async () => {
  for (const directory of dirs.splice(0)) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

/** @returns 一个这条测试独占的临时目录。 */
async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-workbench-tool-'))
  dirs.push(directory)
  return directory
}

/** 一个已注册的工具形状：测试只关心名字、参数、执行与回执。 */
interface RegisteredTool {
  readonly name: string
  readonly parameters: unknown
  readonly output?: {
    readonly render?: (args: unknown, value: unknown) => readonly { readonly type: string; readonly text?: string }[]
  }
  execute(args: unknown, exec?: unknown): Promise<unknown>
}

/**
 * 造一个假上下文、假工具注册表与假工作台。
 * @returns 注册表里收到的工具、工作台收到的通知，以及可替换的服务表。
 */
function bench(): {
  tools: RegisteredTool[]
  notices: WorkbenchNotice[]
  services: Map<string, unknown>
  ctx: Context
  host: WorkbenchHost
} {
  const tools: RegisteredTool[] = []
  const notices: WorkbenchNotice[] = []
  const services = new Map<string, unknown>()
  const registry = {
    register(definition: unknown): () => void {
      tools.push(definition as RegisteredTool)
      return () => undefined
    },
  }
  services.set('tools', registry)
  const ctx = {
    get: (name: string) => services.get(name),
    logger: { info: () => undefined },
  } as unknown as Context
  const host = {
    async notify(notice: WorkbenchNotice) {
      notices.push(notice)
      return { id: 'notice-1', createdAt: 0, delivered: [] }
    },
    // 会话类工具从这里读「现在有哪些会话」：默认空表，用例自己替换。
    state: () => ({ running: [], runs: [] }),
  } as unknown as WorkbenchHost
  return { tools, notices, services, ctx, host }
}

describe('registerAgentTools', () => {
  it('没有工具注册表时安静地什么都不做', () => {
    const services = new Map<string, unknown>()
    const ctx = { get: (name: string) => services.get(name), logger: { info: () => undefined } } as unknown as Context
    const host = {} as WorkbenchHost

    expect(() => registerAgentTools(ctx, host)).not.toThrow()
    expect(registerAgentTools(ctx, host)).toBeTypeOf('function')
  })

  it('注册五个工具，参数表按模型看得懂的 JSON Schema 编译', () => {
    const { tools, ctx, host } = bench()
    registerAgentTools(ctx, host)

    expect(tools.map(tool => tool.name)).toEqual([
      'workbench_notify',
      'open_session',
      'session_list',
      'session_interject',
      'session_relay',
    ])
    const parameters = (tools[0] as RegisteredTool).parameters as {
      readonly type: string
      readonly required: readonly string[]
      readonly properties: Record<string, { readonly type?: string; readonly enum?: readonly string[] }>
    }
    expect(parameters.type).toBe('object')
    expect(Object.keys(parameters.properties)).toEqual(['title', 'body', 'tone'])
    expect(parameters.required).toEqual(['title'])
    expect(parameters.properties.tone?.enum).toEqual(['info', 'success', 'warn', 'error'])
  })
})

describe('workbench_notify', () => {
  it('把标题、正文与语气交给工作台', async () => {
    const { tools, notices, ctx, host } = bench()
    registerAgentTools(ctx, host)
    const notify = tools.find(tool => tool.name === 'workbench_notify') as RegisteredTool

    await notify.execute({ title: '分支已就绪', body: 'EXEPD-227893 等你确认后 push', tone: 'warn' })

    expect(notices).toEqual([
      { title: '分支已就绪', body: 'EXEPD-227893 等你确认后 push', tone: 'warn', source: 'agent' },
    ])
  })

  it('缺 title 时被参数校验挡住', async () => {
    const { tools, notices, ctx, host } = bench()
    registerAgentTools(ctx, host)
    const notify = tools.find(tool => tool.name === 'workbench_notify') as RegisteredTool

    await expect(notify.execute({ body: '没有标题' })).rejects.toThrow()
    expect(notices).toHaveLength(0)
  })
})

describe('open_session', () => {
  /** 造一套记账的会话端口（工作台提供），工具注册结果收进 `opened`。 */
  function sessionHost(calls: string[], options: { readonly hidden?: boolean } = {}): WorkbenchHost {
    return {
      notify: async () => ({}),
      sessions: {
        async createSession(request: { readonly cwd: string; readonly agentPreset?: string }) {
          calls.push(`create:${request.cwd}:${request.agentPreset ?? ''}`)
          // 端口建会话时就把归属定下来，工具不需要再挂一次；隐藏与否也由端口决定，
          // 工具只负责把结果原样说出来。
          return {
            sessionId: 'session-9',
            workspace: request.cwd,
            ...(options.hidden === true ? { hidden: true } : {}),
          }
        },
        async attachSession(_cwd: string, sessionId: string) {
          calls.push(`attach:${sessionId}`)
        },
        async rename(sessionId: string, title: string) {
          calls.push(`rename:${sessionId}:${title}`)
        },
        setPermission() {},
        async followup(sessionId: string, text: string) {
          calls.push(`followup:${sessionId}:${text}`)
        },
      },
    } as unknown as WorkbenchHost
  }

  /** 用一个服务表造上下文。 */
  function contextOf(services: Map<string, unknown>): Context {
    return {
      get: (name: string) => services.get(name),
      logger: { info: () => undefined, warn: () => undefined },
    } as unknown as Context
  }

  /** 只带工具注册表的上下文。 */
  function toolsOnly(opened: RegisteredTool[]): Map<string, unknown> {
    return new Map([['tools', {
      register: (definition: unknown) => { opened.push(definition as RegisteredTool); return () => undefined },
    }]])
  }

  it('按「建会话 → 起标题 → 投递」的顺序做完，归属随建会话一并完成', async () => {
    const calls: string[] = []
    const opened: RegisteredTool[] = []
    const cwd = await tempDir()
    registerAgentTools(contextOf(toolsOnly(opened)), sessionHost(calls))

    const tool = opened.find(entry => entry.name === 'open_session') as RegisteredTool
    const value = await tool.execute({ cwd, title: 'Jira EXEPD-229676', prompt: '加载 skill jira-bugfix' })

    expect(value).toEqual({ sessionId: 'session-9', cwd, workspace: cwd })
    expect(calls).toEqual([
      `create:${cwd}:`,
      'rename:session-9:Jira EXEPD-229676',
      'followup:session-9:加载 skill jira-bugfix',
    ])
  })

  it('默认隐藏的会话要在回执里说清去哪儿找', async () => {
    const calls: string[] = []
    const opened: RegisteredTool[] = []
    const cwd = await tempDir()
    registerAgentTools(contextOf(toolsOnly(opened)), sessionHost(calls, { hidden: true }))

    const tool = opened.find(entry => entry.name === 'open_session') as RegisteredTool
    const args = { cwd, title: 'Jira EXEPD-229676', prompt: 'x' }
    const value = await tool.execute(args) as { readonly hidden?: boolean }
    expect(value.hidden).toBe(true)

    const rendered = (tool.output?.render?.(args, value) ?? [])
    expect(rendered[0]?.text).toContain('已从侧边栏隐藏')
  })

  it('没有被隐藏时回执不提隐藏', async () => {
    const calls: string[] = []
    const opened: RegisteredTool[] = []
    const cwd = await tempDir()
    registerAgentTools(contextOf(toolsOnly(opened)), sessionHost(calls))

    const tool = opened.find(entry => entry.name === 'open_session') as RegisteredTool
    const args = { cwd, title: 'x', prompt: 'y' }
    const value = await tool.execute(args)
    const rendered = (tool.output?.render?.(args, value) ?? [])
    expect(rendered[0]?.text).not.toContain('已从侧边栏隐藏')
  })

  it('目录不存在时直接失败，不建半成品会话', async () => {
    const calls: string[] = []
    const opened: RegisteredTool[] = []
    registerAgentTools(contextOf(toolsOnly(opened)), sessionHost(calls))

    const tool = opened.find(entry => entry.name === 'open_session') as RegisteredTool
    await expect(tool.execute({ cwd: join(tmpdir(), 'dsh-workbench-missing-dir'), title: 'x', prompt: 'y' })).rejects.toThrow('工作目录不存在')
    expect(calls).toEqual([])
  })

  it('没有建会话能力时说清缺什么', async () => {
    const opened: RegisteredTool[] = []
    registerAgentTools(contextOf(toolsOnly(opened)), { notify: async () => ({}) } as unknown as WorkbenchHost)

    const tool = opened.find(entry => entry.name === 'open_session') as RegisteredTool
    const cwd = await tempDir()
    await expect(tool.execute({ cwd, title: 'x', prompt: 'y' })).rejects.toThrow('没有提供建会话的能力')
  })

  it('没有工作区表时照样建会话：登记是端口的事，工具不依赖它', async () => {
    const calls: string[] = []
    const opened: RegisteredTool[] = []
    const cwd = await tempDir()
    registerAgentTools(contextOf(toolsOnly(opened)), sessionHost(calls))

    const tool = opened.find(entry => entry.name === 'open_session') as RegisteredTool
    const value = await tool.execute({ cwd, title: 'x', prompt: 'y' }) as { sessionId: string }
    expect(value.sessionId).toBe('session-9')
    expect(calls).toContain(`create:${cwd}:`)
  })

  it('有归属任务时补一格会话节点，不另开一条任务', async () => {
    const calls: string[] = []
    const opened: RegisteredTool[] = []
    const appended: { taskId: string; node: Record<string, unknown> }[] = []
    const emitted: unknown[] = []
    const cwd = await tempDir()
    const host = sessionHost(calls)
    Object.assign(host as unknown as Record<string, unknown>, {
      // 调用这个工具的会话已经登记在链路上：往上找到根卡，再找到那条任务。
      rootOfSession: () => 'root-1',
      tasks: {
        taskOfSession: (root: string) => (root === 'root-1' ? { id: 'task-1' } : undefined),
        appendNode: async (taskId: string, node: Record<string, unknown>) => { appended.push({ taskId, node }) },
        emit: async (event: unknown) => { emitted.push(event) },
      },
    })
    registerAgentTools(contextOf(toolsOnly(opened)), host)

    const tool = opened.find(entry => entry.name === 'open_session') as RegisteredTool
    await tool.execute({ cwd, title: 'Jira EXEPD-229676', prompt: 'x' }, { agent: { sessionId: 'session-9' } })

    expect(emitted).toEqual([])
    expect(appended).toHaveLength(1)
    expect(appended[0]?.taskId).toBe('task-1')
    expect(appended[0]?.node).toMatchObject({
      kind: 'session',
      sessionId: 'session-9',
      data: { title: 'Jira EXEPD-229676', workspace: cwd },
    })
  })

  it('没有归属任务时什么都不挂：交互场景不该凭空多出一条记录', async () => {
    const calls: string[] = []
    const opened: RegisteredTool[] = []
    const appended: unknown[] = []
    const cwd = await tempDir()
    const host = sessionHost(calls)
    Object.assign(host as unknown as Record<string, unknown>, {
      tasks: {
        taskOfSession: () => undefined,
        appendNode: async () => { appended.push(1); return true },
      },
    })
    registerAgentTools(contextOf(toolsOnly(opened)), host)

    const tool = opened.find(entry => entry.name === 'open_session') as RegisteredTool
    await tool.execute({ cwd, title: 'x', prompt: 'y' }, { agent: { sessionId: 'session-9' } })
    expect(appended).toEqual([])
  })
})

/**
 * 造一套记账的会话服务：投递与插话落进 `calls`，`gone` 里的会话当作已经没了。
 * @param calls - 记账表。
 * @param options - `steer` 表示宿主支持插话；`gone` 里的会话解析失败。
 * @returns 上下文服务表里要放的那几格。
 */
function sessionServices(
  calls: string[],
  options: { readonly steer?: boolean; readonly gone?: readonly string[] } = {},
): Map<string, unknown> {
  const textOf = (message: unknown): string => {
    const content = (message as { readonly content?: readonly { readonly text?: string }[] } | undefined)?.content
    return content?.map(block => block.text ?? '').join('') ?? ''
  }
  return new Map([['sessionController', {
    async resolveAgent(sessionId: string) {
      if ((options.gone ?? []).includes(sessionId)) return { error: '没有这个会话' }
      const agent: Record<string, unknown> = {
        session: { id: sessionId },
        status: 'idle',
        followup(message: unknown) {
          calls.push(`followup:${sessionId}:${textOf(message)}`)
        },
      }
      if (options.steer === true) {
        agent['steer'] = (message: unknown): void => {
          calls.push(`steer:${sessionId}:${textOf(message)}`)
        }
      }
      return { agent }
    },
  }]])
}

/** 一条台账行；只带 session_list 读得到的字段。 */
function runRow(sessionId: string, title: string, updatedAt: string): Record<string, unknown> {
  return {
    id: `run-${sessionId}`,
    kind: 'session',
    title,
    state: 'done',
    at: updatedAt,
    updatedAt,
    sessionId,
    origin: { source: 'session' },
  }
}

/** 从注册表里取一个工具。 */
function toolOf(tools: RegisteredTool[], name: string): RegisteredTool {
  return tools.find(tool => tool.name === name) as RegisteredTool
}

describe('session_list', () => {
  it('正在跑的先给，再按时间给最近的；超窗的与不沾关键词的都不出现', async () => {
    const recent = new Date(Date.now() - 5 * 60_000).toISOString()
    const stale = new Date(Date.now() - 3 * 24 * 60 * 60_000).toISOString()
    const { tools, ctx, host } = bench()
    Object.assign(host as unknown as Record<string, unknown>, {
      state: () => ({
        running: [{ sessionId: 'session-run', title: 'Jira EXEPD-231325 派单', cwd: 'D:/dsh-work' }],
        runs: [
          runRow('session-run', 'Jira EXEPD-231325 旧标题', recent),
          runRow('session-recent', 'Jira EXEPD-231325 复现', recent),
          runRow('session-stale', 'Jira EXEPD-231325 上个月的', stale),
          runRow('session-other', '别的单子', recent),
        ],
      }),
    })
    registerAgentTools(ctx, host)

    const value = await toolOf(tools, 'session_list').execute({ match: 'exepd-231325' }) as {
      readonly sessions: readonly {
        readonly sessionId: string
        readonly title: string
        readonly cwd?: string
        readonly state: string
        readonly updatedAt: string
      }[]
    }

    // 超窗的（session-stale）与不沾关键词的（session-other）都不该出现。
    expect(value.sessions.map(row => row.sessionId)).toEqual(['session-run', 'session-recent'])
    // 正在跑的行用它自己的标题与 cwd，不被同 id 的历史行李代桃僵。
    expect(value.sessions[0]).toEqual({
      sessionId: 'session-run',
      title: 'Jira EXEPD-231325 派单',
      cwd: 'D:/dsh-work',
      state: 'running',
      updatedAt: recent,
    })
    expect(value.sessions[1]).toMatchObject({ sessionId: 'session-recent', state: 'recent' })
  })

  it('limit 收窄结果，但不会把正在跑的挤掉', async () => {
    const recent = new Date().toISOString()
    const { tools, ctx, host } = bench()
    Object.assign(host as unknown as Record<string, unknown>, {
      state: () => ({
        running: [{ sessionId: 'session-run', title: '跑着的' }],
        runs: [runRow('session-a', '最近的', recent), runRow('session-b', '也近', recent)],
      }),
    })
    registerAgentTools(ctx, host)

    const value = await toolOf(tools, 'session_list').execute({ limit: 1 }) as {
      readonly sessions: readonly { readonly sessionId: string }[]
    }
    expect(value.sessions.map(row => row.sessionId)).toEqual(['session-run'])
  })
})

describe('session_interject', () => {
  it('默认插到目标会话最近一步，消息带上出处', async () => {
    const calls: string[] = []
    const { tools, services, ctx, host } = bench()
    for (const [name, service] of sessionServices(calls, { steer: true })) services.set(name, service)
    registerAgentTools(ctx, host)

    const value = await toolOf(tools, 'session_interject').execute(
      { sessionId: 'session-2', text: 'EXEPD-231325 我已经在修了，别重复开工单' },
      { agent: { sessionId: 'session-9' } },
    )

    expect(value).toEqual({ sessionId: 'session-2', mode: 'steer' })
    expect(calls).toEqual(['steer:session-2:EXEPD-231325 我已经在修了，别重复开工单'])
  })

  it('不给自己插话：那就是下一步的事', async () => {
    const calls: string[] = []
    const { tools, services, ctx, host } = bench()
    for (const [name, service] of sessionServices(calls, { steer: true })) services.set(name, service)
    registerAgentTools(ctx, host)

    await expect(toolOf(tools, 'session_interject').execute(
      { sessionId: 'session-2', text: '改方向' },
      { agent: { sessionId: 'session-2' } },
    )).rejects.toThrow('不能给自己插话')
    expect(calls).toEqual([])
  })

  it('目标会话已经没了就直说，不假装投递成功', async () => {
    const calls: string[] = []
    const { tools, services, ctx, host } = bench()
    for (const [name, service] of sessionServices(calls, { gone: ['session-gone'] })) services.set(name, service)
    registerAgentTools(ctx, host)

    await expect(toolOf(tools, 'session_interject').execute(
      { sessionId: 'session-gone', text: '补充一点背景' },
      { agent: { sessionId: 'session-9' } },
    )).rejects.toThrow('会话已经不在了')
    expect(calls).toEqual([])
  })

  it('宿主不支持插话时退化成排队投递', async () => {
    const calls: string[] = []
    const { tools, services, ctx, host } = bench()
    for (const [name, service] of sessionServices(calls)) services.set(name, service)
    registerAgentTools(ctx, host)

    const value = await toolOf(tools, 'session_interject').execute(
      { sessionId: 'session-2', text: '补充一点背景' },
      { agent: { sessionId: 'session-9' } },
    )

    expect(value).toEqual({ sessionId: 'session-2', mode: 'followup' })
    expect(calls).toEqual(['followup:session-2:补充一点背景'])
  })
})

describe('session_relay', () => {
  /** 一个只会念一句的会话读服务。 */
  function readServices(calls: string[], reply: string | undefined): Map<string, unknown> {
    const services = sessionServices(calls, { steer: true })
    services.set('sessionQuery', {
      async readSurface(sessionId: string) {
        if (sessionId !== 'session-source' || reply === undefined) return { events: [] }
        return {
          events: [{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: reply }] } } }],
        }
      },
    })
    return services
  }

  it('把源会话的最后回复转给目标会话，默认排队投递', async () => {
    const calls: string[] = []
    const { tools, services, ctx, host } = bench()
    for (const [name, service] of readServices(calls, '结论：EXEPD-231325 是正则转义写错了')) services.set(name, service)
    registerAgentTools(ctx, host)

    const value = await toolOf(tools, 'session_relay').execute(
      { from: 'session-source', to: 'session-target' },
      { agent: { sessionId: 'session-9' } },
    ) as { readonly from: string; readonly to: string; readonly mode: string; readonly chars: number }

    expect(value).toMatchObject({ from: 'session-source', to: 'session-target', mode: 'followup' })
    expect(value.chars).toBeGreaterThan(0)
    const delivered = calls.find(call => call.startsWith('followup:session-target:')) ?? ''
    expect(delivered).toContain('结论：EXEPD-231325 是正则转义写错了')
  })

  it('源会话还没有回复时明确失败，不拿空转述当结论', async () => {
    const calls: string[] = []
    const { tools, services, ctx, host } = bench()
    for (const [name, service] of readServices(calls, undefined)) services.set(name, service)
    registerAgentTools(ctx, host)

    await expect(toolOf(tools, 'session_relay').execute(
      { from: 'session-source', to: 'session-target' },
      { agent: { sessionId: 'session-9' } },
    )).rejects.toThrow('还没有回复可转')
    expect(calls).toEqual([])
  })

  it('没有会话读服务时说清缺什么', async () => {
    const calls: string[] = []
    const { tools, services, ctx, host } = bench()
    for (const [name, service] of sessionServices(calls)) services.set(name, service)
    registerAgentTools(ctx, host)

    await expect(toolOf(tools, 'session_relay').execute(
      { from: 'session-source', to: 'session-target' },
      { agent: { sessionId: 'session-9' } },
    )).rejects.toThrow('没有会话读服务')
  })

  it('超长回复按 maxChars 截断并注明原文长度', async () => {
    const calls: string[] = []
    const { tools, services, ctx, host } = bench()
    for (const [name, service] of readServices(calls, 'x'.repeat(100))) services.set(name, service)
    registerAgentTools(ctx, host)

    const value = await toolOf(tools, 'session_relay').execute(
      { from: 'session-source', to: 'session-target', maxChars: 10 },
      { agent: { sessionId: 'session-9' } },
    ) as { readonly chars: number }

    // 带「已截断」说明，所以比 10 长、比原文短。
    expect(value.chars).toBeGreaterThan(10)
    expect(value.chars).toBeLessThan(100)
    const delivered = calls.find(call => call.startsWith('followup:session-target:')) ?? ''
    expect(delivered).toContain('已截断')
  })
})

