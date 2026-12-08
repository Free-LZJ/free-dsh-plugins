/**
 * DSH 连接器：会话两模式、工作区登记、触发器与词表。
 *
 * 用假的宿主服务驱动——这一侧唯一的领域知识就是「宿主有哪些服务」，把这部分假掉，
 * 剩下的全是可断言的逻辑。
 *
 * @module @free-lzj/dsh-workbench/tests/abilities
 */

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { TaskContext } from '@free-lzj/dsh-decision'
import { followupAction, sessionAction } from '../../src/abilities/actions/session.ts'
import { createDshConnector, normalizeDshAction, toolTrigger } from '../../src/abilities/connector.ts'
import { interjectAction, relayAction, sessionWaitProbe, waitAction } from '../../src/abilities/custom/session.ts'
import { createDshSessionPort } from '../../src/abilities/ports.ts'
import { createSessionSignals } from '../../src/workbench/session-ops.ts'

/** 一个只认 `get` 的上下文。 */
function contextOf(services: Map<string, unknown>): never {
  return {
    get: (name: string) => services.get(name),
    logger: { info: () => undefined, warn: () => undefined },
  } as never
}

/** 一个记账的会话服务。 */
function controller(calls: string[]): Map<string, unknown> {
  return new Map([['sessionController', {
    async create(request: { cwd?: string; workspaceId?: string; agentPreset?: string; prompt?: string }) {
      calls.push(`create:${request.workspaceId ?? request.cwd ?? ''}`)
      if (typeof request.prompt === 'string') calls.push(`prompt:${request.prompt}`)
      return { sessionId: 'session-1' }
    },
    async resolveAgent(sessionId: string) {
      calls.push(`resolve:${sessionId}`)
      return {
        agent: {
          session: { id: sessionId },
          followup(message: unknown) {
            calls.push(`followup:${JSON.stringify(message)}`)
          },
        },
      }
    },
    async rename(request: { sessionId: string; title: string }) {
      calls.push(`rename:${request.title}`)
    },
  }]])
}

/** 一个记账的工作区表。 */
function registry(calls: string[], existing: boolean): Map<string, unknown> {
  const workspace = {
    id: 'ws-1',
    title: 'existing',
    async attachSession(sessionId: string) {
      calls.push(`attach:${sessionId}`)
    },
  }
  return new Map([['workspaceRegistry', {
    async resolveByPath(path: string) {
      calls.push(`resolve:${path}`)
      return existing ? workspace : undefined
    },
    async create(path: string) {
      calls.push(`workspace:${path}`)
      return workspace
    },
  }]])
}

/** 一个最小的动作上下文。 */
function taskContext(input: {
  readonly ports: Readonly<Record<string, unknown>>
  readonly vars?: Readonly<Record<string, string>>
  readonly signal?: Readonly<Record<string, unknown>>
  readonly memory?: Readonly<Record<string, unknown>>
  /** 图上节点 id；默认 `node-1`。真实运行时这里是 flow 里的 `session__0` 这种 id。 */
  readonly nodeId?: string
}): TaskContext {
  return {
    task: {
      id: 'task-1',
      connector: 'dsh',
      triggerId: 'workbench:tool',
      key: 'k',
      title: 't',
      at: '2026-11-10T00:00:00.000Z',
      updatedAt: '2026-11-10T00:00:00.000Z',
      phase: { phase: 'running', startedAt: '2026-11-10T00:00:00.000Z' },
      handling: { kind: 'unseen' },
      nodes: [],
      event: { type: 'workbench.tool.invoked', source: 'dsh', payload: {} },
      vars: {},
    },
    event: { type: 'workbench.tool.invoked', source: 'dsh', payload: {} },
    vars: input.vars ?? {},
    node: { id: input.nodeId ?? 'node-1', kind: 'session' },
    ports: input.ports,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    ...(input.memory === undefined ? {} : { memory: input.memory }),
    now: new Date('2026-11-10T00:00:00.000Z'),
    log: () => undefined,
  }
}

describe('会话端口：工作区登记', () => {
  it('已有工作区就复用，不新建', async () => {
    const calls: string[] = []
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-session-'))
    const services = controller(calls)
    for (const [name, service] of registry(calls, true)) services.set(name, service)
    const port = createDshSessionPort(contextOf(services), () => undefined)
    await port.attachSession(cwd, 'session-1')
    expect(calls).toContain(`resolve:${cwd}`)
    expect(calls).toContain('attach:session-1')
    expect(calls.some(call => call.startsWith('workspace:'))).toBe(false)
  })

  it('没有工作区就按目录建一个，再挂会话', async () => {
    const calls: string[] = []
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-session-'))
    const services = controller(calls)
    for (const [name, service] of registry(calls, false)) services.set(name, service)
    const port = createDshSessionPort(contextOf(services), () => undefined)
    await port.attachSession(cwd, 'session-2')
    expect(calls).toContain(`workspace:${cwd}`)
    expect(calls).toContain('attach:session-2')
  })

  it('没有工作区表时安静跳过', async () => {
    const calls: string[] = []
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    await expect(port.attachSession(mkdtempSync(join(tmpdir(), 'dsh-session-')), 'session-3')).resolves.toBeUndefined()
  })

  it('工作区登记失败只记日志，不把动作搞崩', async () => {
    const lines: string[] = []
    const services = new Map<string, unknown>([['workspaceRegistry', {
      async resolveByPath() { throw new Error('目录不存在') },
      async create() { throw new Error('目录不存在') },
    }]])
    const port = createDshSessionPort(contextOf(services), line => { lines.push(line) })
    const missing = join(mkdtempSync(join(tmpdir(), 'dsh-session-')), 'gone')
    await expect(port.attachSession(missing, 'session-4')).resolves.toBeUndefined()
    expect(lines.join('\n')).toContain('没能登记到工作区')
  })

  it('派单没写目录时落到工作台专属工作区', async () => {
    const calls: string[] = []
    const home = mkdtempSync(join(tmpdir(), 'dsh-session-'))
    const services = controller(calls)
    for (const [name, service] of registry(calls, false)) services.set(name, service)
    const port = createDshSessionPort(contextOf(services), () => undefined, undefined, { workspace: () => home })
    const outcome = await sessionAction.run(
      { kind: 'session' },
      taskContext({ ports: { sessions: port, defaultWorkspace: () => home }, vars: { prompt: '干活' } }),
    )
    expect(outcome).toMatchObject({ ok: true, sessionId: 'session-1' })
    // 先按专属工作区取/建，再用 workspaceId 建会话：平台建完即登记，不做事后挂。
    expect(calls).toContain(`workspace:${home}`)
    expect(calls).toContain('create:ws-1')
    expect(calls).not.toContain('attach:session-1')
  })

  it('没有会话服务时如实失败', async () => {
    const port = createDshSessionPort(contextOf(new Map()), () => undefined)
    await expect(port.createSession({ cwd: '/tmp/x' })).rejects.toThrow('没有会话服务')
  })
})

describe('session 动作', () => {
  it('建会话、登记工作区、改名、投递，并带回 sessionId', async () => {
    const calls: string[] = []
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-session-'))
    const services = controller(calls)
    for (const [name, service] of registry(calls, true)) services.set(name, service)
    const port = createDshSessionPort(contextOf(services), () => undefined)
    const outcome = await sessionAction.run(
      { kind: 'session', workspace: cwd },
      taskContext({ ports: { sessions: port }, vars: { prompt: '干活', rule: '规则', subject: '主题' } }),
    )
    expect(outcome).toMatchObject({ ok: true, sessionId: 'session-1' })
    expect(outcome.data).toMatchObject({ scope: 'workspace', mode: 'create' })
    // 归属随建会话一并定下：用 workspaceId 建，不再事后 attach。
    expect(calls).toContain(`resolve:${cwd}`)
    expect(calls).toContain('create:ws-1')
    expect(calls).not.toContain('attach:session-1')
  })

  it('缺 workspace 是配置错，不建会话', async () => {
    const calls: string[] = []
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    const outcome = await sessionAction.run({ kind: 'session' }, taskContext({ ports: { sessions: port } }))
    expect(outcome).toMatchObject({ ok: false, failure: 'config' })
    expect(calls).toEqual([])
  })

  it('默认等会话跑完：挂起说明带令牌、恢复载荷与到期时间', async () => {
    const calls: string[] = []
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-session-'))
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    const outcome = await sessionAction.run(
      { kind: 'session', workspace: cwd, instructions: '干活' },
      taskContext({ ports: { sessions: port } }),
    )
    expect(outcome.wait).toMatchObject({
      on: 'event',
      token: 'session:session-1',
      resume: { sessionId: 'session-1' },
    })
    // 上下文里的 now 是 2026-11-10T00:00:00Z，默认等 240 分钟。
    expect(outcome.wait?.dueAt).toBe('2026-11-10T04:00:00.000Z')
    // 挂起说明要能认出是哪个会话：截头 8 位只剩 `session-`，看板上所有等待都长一样。
    expect(outcome.wait?.detail).toBe('等会话 session-1 干完')
  })

  it('instructions 里的占位符按上游变量填好再投递', async () => {
    // 这正是以前那个 bug：提示词里写着「从正文认出工单号」，可上游已经把单号抽出来了，
    // 却没人把它填进提示词——会话只能靠猜，或者干等着问人。
    const calls: string[] = []
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-session-'))
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    const outcome = await sessionAction.run(
      { kind: 'session', workspace: cwd, awaitSession: 'none', instructions: '修 {issueKey}，第 {round} 轮' },
      taskContext({ ports: { sessions: port }, vars: { issueKey: 'PROJ-229782', round: '5' } }),
    )
    expect(outcome).toMatchObject({ ok: true, sessionId: 'session-1' })
    // 投递走的是 followup（会话先建出来，再把正文交进去）。
    const delivered = calls.find(call => call.startsWith('followup:')) ?? ''
    expect(delivered).toContain('修 PROJ-229782，第 5 轮')
    expect(delivered).not.toContain('{issueKey}')
  })

  it('邮件正文以 {body} 填进提示词：派单会话不必再去翻邮件', async () => {
    // 正文只活在图的 memory 里（persist: false），动作层以前根本拿不到它，
    // 派单提示词只能说「去读那封邮件」。现在规则写 {body} 就能把它带进去。
    const calls: string[] = []
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-session-'))
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    const outcome = await sessionAction.run(
      { kind: 'session', workspace: cwd, awaitSession: 'none', instructions: '单号 {issueKey}\n邮件原文：\n{body}' },
      taskContext({
        ports: { sessions: port },
        vars: { issueKey: 'PROJ-231325' },
        memory: { body: '姚丽萍 分配了一个问题（正文里写着 {issueKey}）' },
      }),
    )
    expect(outcome).toMatchObject({ ok: true })
    const delivered = calls.find(call => call.startsWith('followup:')) ?? ''
    expect(delivered).toContain('单号 PROJ-231325')
    expect(delivered).toContain('邮件原文：')
    expect(delivered).toContain('姚丽萍 分配了一个问题')
    // 正文里的占位符原样保留：替换是一次性的，不拿正文再展开一遍。
    expect(delivered).toContain('（正文里写着 {issueKey}）')
  })

  it('上游变量优先于正文：正文不能冒充规则变量', async () => {
    const calls: string[] = []
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-session-'))
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    await sessionAction.run(
      { kind: 'session', workspace: cwd, awaitSession: 'none', instructions: '只修 {issueKey}' },
      taskContext({ ports: { sessions: port }, vars: { issueKey: 'PROJ-229782' }, memory: { issueKey: 'PROJ-000000' } }),
    )
    const delivered = calls.find(call => call.startsWith('followup:')) ?? ''
    expect(delivered).toContain('只修 PROJ-229782')
    expect(delivered).not.toContain('PROJ-000000')
  })

  it('没有正文时 {body} 只是空着，不留一个花括号给别人看', async () => {
    const calls: string[] = []
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-session-'))
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    await sessionAction.run(
      { kind: 'session', workspace: cwd, awaitSession: 'none', instructions: '背景：{body}' },
      taskContext({ ports: { sessions: port } }),
    )
    const delivered = calls.find(call => call.startsWith('followup:')) ?? ''
    expect(delivered).toContain('背景：')
    expect(delivered).not.toContain('{body}')
  })

  it('事件带来的正文不填模板：写信的人不该能改我们的提示词', async () => {
    // 正文是不可信内容。里面写 `{issueKey}` 只该原样出现，不该被别人替换成单号。
    const calls: string[] = []
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-session-'))
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    const outcome = await sessionAction.run(
      { kind: 'session', workspace: cwd, awaitSession: 'none' },
      taskContext({ ports: { sessions: port }, vars: { prompt: '正文里的 {issueKey} 保持原样' } }),
    )
    expect(outcome).toMatchObject({ ok: true })
    const delivered = calls.find(call => call.startsWith('followup:')) ?? ''
    expect(delivered).toContain('正文里的 {issueKey} 保持原样')
  })

  it('写了 awaitSession: none 就发完即走', async () => {
    const calls: string[] = []
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-session-'))
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    const outcome = await sessionAction.run(
      { kind: 'session', workspace: cwd, awaitSession: 'none', instructions: '干活' },
      taskContext({ ports: { sessions: port } }),
    )
    expect(outcome).toMatchObject({ ok: true, sessionId: 'session-1' })
    expect(outcome.wait).toBeUndefined()
  })

  it('续跑时认出自己的令牌：不再建第二个会话', async () => {
    const calls: string[] = []
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-session-'))
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    const outcome = await sessionAction.run(
      { kind: 'session', workspace: cwd },
      taskContext({
        ports: { sessions: port },
        signal: { sessionId: 'session-1', token: 'session:session-1' },
      }),
    )
    expect(outcome).toMatchObject({ ok: true, sessionId: 'session-1' })
    expect(outcome.wait).toBeUndefined()
    expect(calls).toEqual([])
  })

  it('别的信号不让它跳过建会话', async () => {
    const calls: string[] = []
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-session-'))
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    const outcome = await sessionAction.run(
      { kind: 'session', workspace: cwd, instructions: '干活' },
      taskContext({
        ports: { sessions: port },
        signal: { ticket: 'T1', token: '票:T1:1' },
      }),
    )
    expect(outcome).toMatchObject({ ok: true, sessionId: 'session-1' })
    expect(calls).toContain(`create:${cwd}`)
  })

  it('同一节点等来的信号：续跑，不再建会话', async () => {
    // 上下文里的「这一格」是**图节点 id**（session__1），信号里记的也是它；
    // 两者一致才说明这条完成信号是我等的。
    const calls: string[] = []
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-session-'))
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    const outcome = await sessionAction.run(
      { kind: 'session', workspace: cwd, instructions: '干活' },
      taskContext({
        ports: { sessions: port },
        nodeId: 'session__1',
        signal: { sessionId: 'session-1', token: 'session:session-1', nodeId: 'session__1', milestone: 'done' },
      }),
    )
    expect(outcome).toMatchObject({ ok: true, sessionId: 'session-1' })
    expect(outcome.data).toMatchObject({ resumed: true })
    expect(calls).toEqual([])
  })

  it('上一个会话节点的完成信号，不该让这一格跳过建会话', async () => {
    // 一条链里可以有两个 session 节点（派单判定 + 建修复会话）。信号会一路传给链上
    // 后面的节点，只看令牌的话，第二格会把第一格等来的完成当成自己的，于是它一步
    // 没干就报成功、一个会话都不建。信号里的 nodeId 就是用来分开这一点的。
    const calls: string[] = []
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-session-'))
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    const outcome = await sessionAction.run(
      { kind: 'session', workspace: cwd, instructions: '干活' },
      taskContext({
        ports: { sessions: port },
        nodeId: 'session__1',
        signal: { sessionId: 'session-1', token: 'session:session-1', nodeId: 'session__0', milestone: 'done' },
      }),
    )
    expect(outcome).toMatchObject({ ok: true, sessionId: 'session-1' })
    expect(calls).toContain(`create:${cwd}`)
  })

  it('模板里有没配的变量就失败，不去建一个错的目录', async () => {
    const calls: string[] = []
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    const outcome = await sessionAction.run(
      { kind: 'session', workspaceTemplate: '{repoRoot}/{repo}' },
      taskContext({ ports: { sessions: port }, vars: { repoRoot: 'D:/x' } }),
    )
    expect(outcome).toMatchObject({ ok: false, failure: 'config' })
    expect(calls).toEqual([])
  })

  it('自己没写正文时走连接器的 prompt 端口渲染（邮件就是这样把正文交给会话的）', async () => {
    const calls: string[] = []
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-session-'))
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    let rendered = 0
    const outcome = await sessionAction.run(
      { kind: 'session', workspace: cwd, awaitSession: 'none' },
      taskContext({
        ports: {
          sessions: port,
          prompt: {
            async render() {
              rendered += 1
              return '渲染好的正文'
            },
          },
        },
      }),
    )
    expect(outcome).toMatchObject({ ok: true, sessionId: 'session-1' })
    expect(rendered).toBe(1)
    expect(calls.some(call => call.includes('渲染好的正文'))).toBe(true)
  })

  it('三个来源都没有正文就判配置错，绝不建一个收空消息的会话', async () => {
    const calls: string[] = []
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-session-'))
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    const outcome = await sessionAction.run(
      { kind: 'session', workspace: cwd },
      taskContext({ ports: { sessions: port } }),
    )
    expect(outcome).toMatchObject({ ok: false, failure: 'config' })
    expect(calls).toEqual([])
  })
})

describe('会话端口：探视完成状态', () => {
  /** 一个能报状态的会话服务；`status` 传 undefined 就是「宿主不报」。 */
  function states(status: 'idle' | 'running' | undefined, calls: string[] = []): Map<string, unknown> {
    return new Map([['sessionController', {
      async create() {
        calls.push('create')
        return { sessionId: 'session-1' }
      },
      async resolveAgent(sessionId: string) {
        return {
          agent: {
            session: { id: sessionId },
            ...(status === undefined ? {} : { status }),
            followup() {},
          },
        }
      },
    }]])
  }

  it('还在跑就继续等', async () => {
    const port = createDshSessionPort(contextOf(states('running')), () => undefined)
    await expect(port.probe('session-9')).resolves.toMatchObject({ ready: false, status: 'running' })
  })

  it('idle 只是「这一轮停了」，不算干完', async () => {
    // 宿主给的是同一个 agent 对象，状态在它身上变——端口缓存的是这个对象，不是快照。
    const agent: { session: { id: string }; status: 'idle' | 'running'; followup(): void } = {
      session: { id: 'session-9' },
      status: 'running',
      followup() {},
    }
    const services = new Map([['sessionController', {
      async resolveAgent() {
        return { agent }
      },
    }]])
    const port = createDshSessionPort(contextOf(services), () => undefined)
    await expect(port.probe('session-9')).resolves.toMatchObject({ ready: false })
    agent.status = 'idle'
    // 跑完一轮、停下来问问题、被按了停止——宿主都报 idle。完成只能由会话报里程碑。
    await expect(port.probe('session-9')).resolves.toMatchObject({ ready: false, status: 'idle' })
  })

  it('会话被用户停止：探针报 stop，且不报完成', async () => {
    const signals = createSessionSignals()
    const port = createDshSessionPort(contextOf(states('idle')), () => undefined, undefined, { signals })
    signals.recordEvent('session-9', 'turn/start', {})
    signals.recordEvent('session-9', 'turn/end', { reason: { kind: 'aborted', reason: { kind: 'user' } } })
    // 只看等待开始之后的停止：这里开始时间早于停止，所以认。
    const since = new Date(Date.now() - 60_000).toISOString()
    const verdict = await port.probe('session-9', since)
    expect(verdict.ready).toBe(false)
    expect(verdict.stop?.reason).toBe('user')
  })

  it('刚建好也是 idle，不能当成已经干完', async () => {
    const calls: string[] = []
    const services = states('idle', calls)
    const port = createDshSessionPort(contextOf(services), () => undefined)
    await port.createSession({ cwd: mkdtempSync(join(tmpdir(), 'dsh-probe-')) })
    await expect(port.probe('session-1')).resolves.toMatchObject({ ready: false })
  })

  it('宿主不报状态时也不判完成，继续等人或超时', async () => {
    const services = states(undefined)
    const port = createDshSessionPort(contextOf(services), () => undefined)
    await port.createSession({ cwd: mkdtempSync(join(tmpdir(), 'dsh-probe-')) })
    const verdict = await port.probe('session-1')
    expect(verdict.ready).toBe(false)
    expect(verdict.detail).toContain('还没报完成')
  })

  it('会话没了就是没了，别把链挂到超时', async () => {
    const services = new Map([['sessionController', {
      async resolveAgent() {
        return { error: 'gone' }
      },
    }]])
    const port = createDshSessionPort(contextOf(services), () => undefined)
    await expect(port.probe('session-gone')).resolves.toMatchObject({ ready: false, detail: '会话已经不在了' })
  })
})

describe('followup 动作', () => {
  it('展开提示词模板，并把事件正文中的花括号保留为正文', async () => {
    const followup = vi.fn(async () => undefined)
    const context = taskContext({
      ports: { sessions: { followup } },
      vars: { subject: 'BUG-123', prompt: '原始正文 {subject}' },
    })
    const templated = await followupAction.run(
      { kind: 'followup', sessionId: 'existing-1', prompt: '处理 {subject}：{prompt}' },
      context,
    )
    expect(templated.ok).toBe(true)
    expect(followup).toHaveBeenLastCalledWith('existing-1', '处理 BUG-123：原始正文 {subject}', expect.any(Object))

    const fallback = await followupAction.run({ kind: 'followup', sessionId: 'existing-1' }, context)
    expect(fallback.ok).toBe(true)
    expect(followup).toHaveBeenLastCalledWith('existing-1', '原始正文 {subject}', expect.any(Object))
  })

  it('模板展开后没有正文时拒绝投递', async () => {
    const followup = vi.fn(async () => undefined)
    const outcome = await followupAction.run(
      { kind: 'followup', sessionId: 'existing-1', prompt: ' {missing} ' },
      taskContext({ ports: { sessions: { followup } } }),
    )
    expect(outcome).toMatchObject({ ok: false, failure: 'config' })
    expect(followup).not.toHaveBeenCalled()
  })

  it('投递到已有会话，节点标明是引用', async () => {
    const calls: string[] = []
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    const outcome = await followupAction.run(
      { kind: 'followup', sessionId: 'existing-1', prompt: '读这封' },
      taskContext({ ports: { sessions: port } }),
    )
    expect(outcome).toMatchObject({ ok: true, sessionId: 'existing-1' })
    expect(outcome.data).toMatchObject({ mode: 'followup', external: true })
  })

  it('缺 sessionId 就失败，绝不偷偷新建', async () => {
    const calls: string[] = []
    const port = createDshSessionPort(contextOf(controller(calls)), () => undefined)
    const outcome = await followupAction.run({ kind: 'followup', prompt: 'x' }, taskContext({ ports: { sessions: port } }))
    expect(outcome).toMatchObject({ ok: false, failure: 'config' })
    expect(calls.some(call => call.startsWith('create:'))).toBe(false)
  })
})

describe('workbench:tool 触发器与词表', () => {
  it('工具已经建好会话时，把 sessionId 交回核心', async () => {
    const outcome = await toolTrigger.run(
      { type: 'workbench.tool.invoked', source: 'workbench', payload: { title: 'Jira 派单', sessionId: 'session-9' } },
      { event: { type: 'workbench.tool.invoked', source: 'workbench', payload: {} }, ports: {}, now: new Date(), log: () => undefined },
    )
    expect(outcome).toMatchObject({ status: 'continue', sessionId: 'session-9' })
    expect(outcome.seed?.title).toBe('Jira 派单')
  })

  it('词表只认自己的十个动作，动作开关不再透传', () => {
    expect(normalizeDshAction({ kind: 'session', workspace: '/tmp/x', mode: 'suggest' }))
      .toMatchObject({ kind: 'session', workspace: '/tmp/x' })
    expect(normalizeDshAction({ kind: 'markRead' })).toBeUndefined()
    expect(normalizeDshAction({ kind: 'llm', model: 'deepseek/deepseek-chat', maxTokens: 256 }))
      .toMatchObject({ kind: 'llm', model: 'deepseek/deepseek-chat', maxTokens: 256 })
  })

  it('session 的等待开关只收认识的写法，歪值当没写', () => {
    expect(normalizeDshAction({ kind: 'session', awaitSession: 'idle', timeoutMinutes: 180 }))
      .toMatchObject({ awaitSession: 'idle', timeoutMinutes: 180 })
    expect(normalizeDshAction({ kind: 'session', awaitSession: 'none' }))
      .toMatchObject({ awaitSession: 'none' })
    // 写歪了就不带这两个键：默认值（等、240 分钟）由动作自己兜。
    const sloppy = normalizeDshAction({ kind: 'session', awaitSession: '什么时候好', timeoutMinutes: -5 })
    expect(sloppy).not.toHaveProperty('awaitSession')
    expect(sloppy).not.toHaveProperty('timeoutMinutes')
  })

  it('装配出来的连接器带着十个动作、一个触发器与判重节点', () => {
    const connector = createDshConnector(contextOf(new Map()), { home: mkdtempSync(join(tmpdir(), 'dsh-connector-')) })
    expect(connector.id).toBe('dsh')
    expect(connector.triggers.map(trigger => trigger.id)).toEqual(['workbench:tool'])
    expect(connector.actions.map(action => action.kind).sort())
      .toEqual([
        'followup', 'http', 'llm', 'mcp', 'notify', 'script', 'session',
        'session.interject', 'session.relay', 'session.wait',
      ])
    // 判重是节点不是动作：它要往下游写变量、要决定走哪条出边。
    expect(connector.nodes?.map(node => node.type)).toEqual(['dedupe'])
    // 端口是惰性的：服务还没挂载时属性存在但值是 undefined，取的时候才解析。
    expect('llm' in connector.ports!).toBe(true)
  })

  it('自定义能力的配置按自己声明的参数收，不认识的字段丢掉', () => {
    expect(normalizeDshAction({ kind: 'session.wait', sessionId: 'session-1', minutes: 30, 拼错: 'x' }))
      .toMatchObject({ kind: 'session.wait', sessionId: 'session-1', minutes: 30 })
    expect(normalizeDshAction({ kind: 'session.wait', sessionId: 'session-1', minutes: 30, 拼错: 'x' }))
      .not.toHaveProperty('拼错')
    // 分钟数写歪当没写（默认 240 由动作兜）；迟到字段照样透传。
    const sloppy = normalizeDshAction({ kind: 'session.wait', sessionId: 'session-1', minutes: -3, delaySeconds: 5 })
    expect(sloppy).not.toHaveProperty('minutes')
    expect(sloppy).toMatchObject({ delaySeconds: 5 })
  })
})

describe('自定义能力：插话 / 转述 / 等会话', () => {
  /** 一个记账的会话端口。 */
  function sessionsOf(calls: string[], options: { steer: boolean; ready?: boolean; status?: 'idle' | 'running' }): Record<string, unknown> {
    return {
      async agent(sessionId: string) {
        calls.push(`agent:${sessionId}`)
        const followup = (message: unknown): void => { calls.push(`followup:${JSON.stringify(message)}`) }
        return options.steer
          ? { followup, steer: (message: unknown): void => { calls.push(`steer:${JSON.stringify(message)}`) } }
          : { followup }
      },
      async followup(sessionId: string, text: string) {
        calls.push(`followup-port:${sessionId}:${text}`)
      },
      async probe(sessionId: string) {
        calls.push(`probe:${sessionId}`)
        return { ready: options.ready ?? false, ...(options.status === undefined ? {} : { status: options.status }) }
      },
    }
  }

  it('插话走 steer，而不是排队', async () => {
    const calls: string[] = []
    const outcome = await interjectAction.run(
      { kind: 'session.interject', sessionId: 'session-7', text: '先别动登录' },
      taskContext({ ports: { sessions: sessionsOf(calls, { steer: true }) } }),
    )
    expect(outcome).toMatchObject({ ok: true, detail: '已插话到会话 session-7' })
    expect(calls).toContain('agent:session-7')
    expect(calls.some(call => call.startsWith('steer:'))).toBe(true)
    expect(calls.some(call => call.startsWith('followup-port:'))).toBe(false)
  })

  it('插话带上的来源有 kind：少了它宿主把这条消息判成非法，整条会话读不出来', async () => {
    const calls: string[] = []
    await interjectAction.run(
      { kind: 'session.interject', sessionId: 'session-7', text: '先别动登录' },
      taskContext({ ports: { sessions: sessionsOf(calls, { steer: true }) } }),
    )
    const steer = calls.find(call => call.startsWith('steer:'))!
    const message = JSON.parse(steer.slice('steer:'.length)) as { id?: string; source?: { kind?: string } }
    expect(message.source?.kind).toBe('user')
    expect(typeof message.id).toBe('string')
    expect(message.id).not.toBe('')
  })

  it('宿主没有 steer 就退化成排队投递，而不是报失败', async () => {
    const calls: string[] = []
    const outcome = await interjectAction.run(
      { kind: 'session.interject', sessionId: 'session-7', text: '先别动登录' },
      taskContext({ ports: { sessions: sessionsOf(calls, { steer: false }) } }),
    )
    expect(outcome).toMatchObject({ ok: true })
    expect(outcome.ok && outcome.detail).toContain('退化成排队')
    const delivered = calls.find(call => call.startsWith('followup:{"id"'))
    expect(delivered).toBeDefined()
    expect(JSON.parse(delivered!.slice('followup:'.length)) as { role?: string }).toMatchObject({ role: 'user' })
  })

  it('没写话就不插：配置错，且不碰会话', async () => {
    const calls: string[] = []
    const outcome = await interjectAction.run(
      { kind: 'session.interject', sessionId: 'session-7' },
      taskContext({ ports: { sessions: sessionsOf(calls, { steer: true }) } }),
    )
    expect(outcome).toMatchObject({ ok: false, failure: 'config' })
    expect(calls).toEqual([])
  })

  it('转述取源会话最后一条回复，交给目标会话', async () => {
    const calls: string[] = []
    const sessionQuery = {
      async readSurface(sessionId: string) {
        calls.push(`surface:${sessionId}`)
        return {
          events: [
            { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '上一轮' }] } } },
            { type: 'user/message', data: { message: { content: [{ type: 'text', text: '再说一遍' }] } } },
            { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '结论是 A' }] } } },
          ],
        }
      },
    }
    const outcome = await relayAction.run(
      { kind: 'session.relay', from: 'session-aaa', to: 'session-bbb' },
      taskContext({ ports: { sessions: sessionsOf(calls, { steer: false }), sessionQuery } }),
    )
    expect(outcome).toMatchObject({ ok: true, sessionId: 'session-bbb' })
    expect(calls).toContain('surface:session-aaa')
    expect(calls).toContain('followup-port:session-bbb:来自会话 session-aaa：结论是 A')
  })

  it('源会话还没回复就如实说，不转一句空的', async () => {
    const calls: string[] = []
    const sessionQuery = { async readSurface() { return { events: [] } } }
    const outcome = await relayAction.run(
      { kind: 'session.relay', from: 'session-aaa', to: 'session-bbb' },
      taskContext({ ports: { sessions: sessionsOf(calls, { steer: false }), sessionQuery } }),
    )
    expect(outcome).toMatchObject({ ok: false, failure: 'transient' })
    expect(calls.some(call => call.startsWith('followup-port:'))).toBe(false)
  })

  it('等会话没跑完就挂起：令牌、恢复载荷、到期时间都带上', async () => {
    const calls: string[] = []
    const outcome = await waitAction.run(
      { kind: 'session.wait', sessionId: 'session-7' },
      taskContext({ ports: { sessions: sessionsOf(calls, { steer: false, status: 'running' }) } }),
    )
    expect(outcome.ok).toBe(true)
    expect(outcome.ok && outcome.wait).toMatchObject({
      on: 'event',
      token: 'session:session-7',
      dueAt: '2026-11-10T04:00:00.000Z',
      detail: '等会话 session-7 干完',
      resume: { sessionId: 'session-7' },
    })
  })

  it('这次唤醒就是它跑完，就不再挂一次', async () => {
    const calls: string[] = []
    const outcome = await waitAction.run(
      { kind: 'session.wait', sessionId: 'session-7' },
      taskContext({ ports: { sessions: sessionsOf(calls, { steer: false }) }, signal: { sessionId: 'session-7' } }),
    )
    expect(outcome).toMatchObject({ ok: true, detail: '会话 session-7 报了完成' })
    expect(outcome.ok && outcome.wait).toBeUndefined()
    expect(calls).toEqual([])
  })

  it('会话本来就干完了，不用挂起空等一轮', async () => {
    const calls: string[] = []
    const outcome = await waitAction.run(
      { kind: 'session.wait', sessionId: 'session-7' },
      taskContext({ ports: { sessions: sessionsOf(calls, { steer: false, ready: true, status: 'idle' }) } }),
    )
    expect(outcome).toMatchObject({ ok: true, detail: '会话 session-7 本来就干完了' })
    expect(outcome.ok && outcome.wait).toBeUndefined()
  })

  it('探针只认 session: 令牌，别的等待留给提供方', async () => {
    const calls: string[] = []
    const probe = sessionWaitProbe({ sessions: sessionsOf(calls, { steer: false, ready: true, status: 'idle' }) } as never).probe
    const foreign = await probe({ token: 'ticket:42', detail: '等工单', on: 'event', nodeId: 'node-1' } as never, {} as never)
    expect(foreign).toBeUndefined()
    expect(calls).toEqual([])
    const mine = await probe({ token: 'session:session-7', detail: '等会话', on: 'event', nodeId: 'node-1' } as never, {} as never)
    expect(mine).toEqual({ ready: true, status: 'idle', payload: { sessionId: 'session-7', status: 'idle' } })
    expect(calls).toEqual(['probe:session-7'])
  })
})
