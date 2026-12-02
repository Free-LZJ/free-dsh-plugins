/**
 * Agent 可调用的五个工具：告诉你一件事、在某个目录里开一个会话，以及**看见并复用**已有会话
 * （列会话、插话、转述）。
 *
 * 为什么住在工作台：通知正是 `ctx.workbench` 的门面（通知中心 + 桌面通知）；会话那几个用的是
 * 工作台自己的会话端口。这个端口是本机**实测可用**的 `sessionController`
 * （mail 的分类会话就是它建的）：建会话 → 起名 → 投递，不再依赖宿主里不存在的
 * `agents.createSession`。
 *
 * 「先查有没有人在做」是一等需求，不是开小灶：同一张工单被两个人派单时，正确做法是插一句话
 * 而不是再开一个会话——两个会话各改一遍仓库才是真的坏事。所以查/插/转述必须是**模型能调到
 * 的工具**，而不是藏在规则图里的控制流（那样模型只能干看着）。
 *
 * `tools` 与会话服务都是**可选**的：缺了就少一个能力，绝不半挂
 * （`rules/design-patterns.md`）。所以工具在注册那一刻探测工具注册表，`open_session`
 * 在调用时再探测会话端口，缺了返回一句人话。
 *
 * @module @free-lzj/dsh-workbench/tools
 */

import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { shortSessionId } from '@free-lzj/dsh-decision'
import { createDshPorts, type DshSessionPort, type SessionQueryLike } from './abilities/ports.ts'
import { DEFAULT_RELAY_CHARS, deliverVia, planRelay, type DeliverMode } from './abilities/custom/session.ts'
import type { WorkbenchHost } from './workbench-host.ts'
import type { NoticeTone } from './protocol.ts'

/** 工具注册表里本模块用得到的那部分；注册返回一个注销函数。 */
interface ToolRuntimeLike {
  register(definition: unknown): () => void
}

/** 一条通知的语气；入参用字符串，落下时收窄。 */
const TONES: readonly NoticeTone[] = ['info', 'success', 'warn', 'error']

/** `session_list` 默认往前看多久（分钟）。一天足够覆盖「今天这件事」。 */
const DEFAULT_SESSION_WINDOW_MINUTES = 1440

/** 一行会话；字段是给模型看的，别塞宿主内部结构。 */
interface SessionRow {
  readonly sessionId: string
  readonly title: string
  readonly cwd?: string
  readonly state: 'running' | 'recent'
  readonly updatedAt: string
}

/**
 * 注册两个工具；没有工具注册表时什么都不做。
 * @param ctx - Host 上下文。
 * @param host - 工作台服务（通知的门面）。
 * @returns 注销函数，交给调用方的 `ctx.effect`。
 */
export function registerAgentTools(ctx: Context, host: WorkbenchHost): () => void {
  const tools = ctx.get('tools') as ToolRuntimeLike | undefined
  if (tools?.register === undefined) {
    ctx.logger.info('workbench: 没有工具注册表，agent 工具未注册')
    return () => undefined
  }

  /**
   * 调用这个工具的会话属于哪条链路。
   *
   * 工具自己不知道「我这次是在替哪件事干活」——但宿主知道调用它的会话，而会话
   * 已经登记在链路上（`open_session` 建会话时就登记了）。这一跳让子会话、子通知
   * 自动归到触发它的那件事下，不需要模型多传一个参数（它传错比不传更糟）。
   * @param exec - 工具调用上下文。
   * @returns 根卡 id；没有会话上下文时 undefined。
   */
  /**
   * 调用这个工具的会话 id。
   * @param exec - 工具调用上下文。
   * @returns 会话 id；没有会话上下文时 undefined。
   */
  const selfOf = (exec: { readonly agent?: unknown } | undefined): string | undefined => {
    const agent = exec?.agent as { readonly sessionId?: unknown } | undefined
    return typeof agent?.sessionId === 'string' ? agent.sessionId : undefined
  }

  const rootOf = (exec: { readonly agent?: unknown } | undefined): string | undefined => {
    // 老版本工具运行时不传第二个参数：那时没有会话上下文，就当它不属于任何链。
    const agent = exec?.agent as { readonly sessionId?: unknown } | undefined
    const sessionId = agent?.sessionId
    if (typeof sessionId !== 'string') return undefined
    // 精简部署里工作台可能没提供反查（只有通知、没有任务），那就当它不属于任何链。
    return typeof host.rootOfSession === 'function' ? host.rootOfSession(sessionId) : undefined
  }

  const notifyTool = defineTool({
    name: 'workbench_notify',
    description:
      '给你发一条工作台通知（桌面通知 + 通知中心 + 提示音）。用于「需要你知道、但不需要你立刻回答」的节点，例如推送前、长任务跑完。不阻塞、不等待回答；需要人做决定时仍然要在对话里问。',
    parameters: {
      title: { type: 'string', required: true, description: '一行标题，说清是什么事' },
      body: { type: 'string', description: '补充一句：在哪、做了什么、下一步是什么' },
      tone: {
        type: 'string',
        enum: TONES,
        description: '语气：info（默认）/ success / warn / error',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: { ok: { type: 'boolean' }, title: { type: 'string' } },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: value.ok ? `已通知：${value.title}` : '通知未能送出' }],
    },
    async execute(args, exec) {
      const rootId = rootOf(exec)
      await host.notify({
        title: args.title,
        ...(args.body === undefined ? {} : { body: args.body }),
        ...(args.tone === undefined ? {} : { tone: args.tone }),
        ...(rootId === undefined ? {} : { rootId }),
        source: 'agent',
      })
      return { ok: true, title: args.title }
    },
  })

  const openSessionTool = defineTool({
    name: 'open_session',
    description:
      '在一个已存在的工作目录里新建 DSH 工作区，并在其中开一个会话，把 prompt 作为它的第一条消息投递进去。用于「活要落在某个具体仓库里干」的场面（例如派单后到项目目录里开工）。目录必须已经存在，本工具不建目录。会话会归到该目录的工作区下。',
    parameters: {
      cwd: { type: 'string', required: true, description: '绝对路径，且必须是已存在的目录（通常是一个仓库）' },
      title: { type: 'string', required: true, description: '会话标题，一眼能看出这是哪件事' },
      prompt: { type: 'string', required: true, description: '投递给新会话的第一条消息' },
      agentPreset: { type: 'string', description: '可选的 agent 预设 id；不给就用部署默认' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string' },
          cwd: { type: 'string' },
          workspace: { type: 'string' },
          hidden: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{
        type: 'text',
        // 默认隐藏是新会话的常态：回执必须说出它去哪儿了，否则用户找不到自己刚建的会话。
        text: `已在 ${value.cwd} 新建会话 ${value.sessionId}（工作区：${value.workspace}）${value.hidden === true ? '，已从侧边栏隐藏，可在工作台「执行体」页打开' : ''}`,
      }],
    },
    async execute(args, exec) {
      if (!isAbsolute(args.cwd)) throw new Error(`工作目录必须是绝对路径：${args.cwd}`)
      assertDirectory(args.cwd)
      const sessions = host.sessions
      if (sessions === undefined) {
        throw new Error('这个部署没有提供建会话的能力（sessionController），无法新建会话')
      }

      // 会话在它自己的目录里建，归属也落在那个目录的工作区；起名，最后才投递第一条
      // 消息——一投进去，这一轮就已经开始了。
      const created = await sessions.createSession({
        cwd: args.cwd,
        ...(args.agentPreset === undefined ? {} : { agentPreset: args.agentPreset }),
      })
      const workspace = created.workspace ?? args.cwd
      await sessions.rename(created.sessionId, args.title)
      await sessions.followup(created.sessionId, args.prompt, {
        kind: 'plugin:dsh-workbench',
        form: 'open-session',
      })
      // 会话属于「调这个工具的那条链」：在那个任务上补一格会话节点，看板能点进去，
      // 不另开一条任务。规则里开会话要用 session 动作（流程自己拥有节点），这里只服务
      // 交互场景——agent 顺手开个子会话，没有归属任务就不挂。
      const owner = rootOf(exec)
      const taskId = owner === undefined ? undefined : host.tasks?.taskOfSession(owner)?.id
      if (taskId !== undefined) {
        await host.tasks?.appendNode(taskId, {
          kind: 'session',
          detail: `会话 ${shortSessionId(created.sessionId)}`,
          sessionId: created.sessionId,
          data: { title: args.title, workspace },
        })
      }
      return { sessionId: created.sessionId, cwd: args.cwd, workspace, ...(created.hidden === true ? { hidden: true } : {}) }
    },
  })

  /** 会话端口的取值方式：工具调用没有任务上下文，只能现造一个。 */
  const sessionsPort = (): DshSessionPort => {
    const log = (line: string): void => ctx.logger.info(line)
    const runs = host.runs
    return (runs === undefined ? createDshPorts(ctx, log) : createDshPorts(ctx, log, runs)).sessions as DshSessionPort
  }

  const listSessionsTool = defineTool({
    name: 'session_list',
    description:
      '列出正在跑或最近动过的 DSH 会话（标题 / 工作目录 / 会话 id），用来判断「这件事是不是已经有人在做了」。派单、开新工作树之前先查一次：命中就把背景插给对方（session_interject），不要重复开一个会话改同一份代码。',
    parameters: {
      match: { type: 'string', description: '关键词，匹配标题、工作目录或会话 id（不区分大小写）；不给就是全部' },
      withinMinutes: { type: 'number', description: `只看最近多少分钟内动过的会话，默认 ${String(DEFAULT_SESSION_WINDOW_MINUTES)}；正在跑的不受此限` },
      limit: { type: 'number', description: '最多返回多少条，默认 20（上限 100）' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          sessions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                sessionId: { type: 'string' },
                title: { type: 'string' },
                cwd: { type: 'string' },
                state: { type: 'string' },
                updatedAt: { type: 'string' },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
      render: (_args, value) => {
        const rows = value.sessions ?? []
        return [{
          type: 'text',
          text: rows.length === 0
            ? '没有匹配的会话'
            : rows
              .map(row => `${row.state === 'running' ? '跑着' : '最近'} ${row.sessionId} · ${row.title}${row.cwd === undefined ? '' : `（${row.cwd}）`}`)
              .join('\n'),
        }]
      },
    },
    async execute(args) {
      const state = host.state()
      const limit = Math.min(Math.max(Math.trunc(args.limit ?? 20), 1), 100)
      const within = typeof args.withinMinutes === 'number' && Number.isFinite(args.withinMinutes) && args.withinMinutes > 0
        ? args.withinMinutes
        : DEFAULT_SESSION_WINDOW_MINUTES
      const cutoff = Date.now() - within * 60_000
      const needle = (args.match ?? '').trim().toLowerCase()
      const hit = (...fields: readonly (string | undefined)[]): boolean =>
        needle === '' || fields.some(field => field !== undefined && field.toLowerCase().includes(needle))
      const rows = new Map<string, SessionRow>()
      // 先放「最近」，再让「正在跑」覆盖同 id 的行：正在跑是更强的信息，不该被历史行盖掉。
      for (const run of state.runs) {
        const sessionId = run.sessionId
        if (sessionId === undefined) continue
        if (Date.parse(run.updatedAt) < cutoff) continue
        if (!hit(sessionId, run.title, run.cwd)) continue
        rows.set(sessionId, {
          sessionId,
          title: run.title,
          ...(run.cwd === undefined ? {} : { cwd: run.cwd }),
          state: 'recent',
          updatedAt: run.updatedAt,
        })
      }
      for (const running of state.running) {
        if (!hit(running.sessionId, running.title, running.cwd)) continue
        const previous = rows.get(running.sessionId)
        const cwd = running.cwd ?? previous?.cwd
        rows.set(running.sessionId, {
          sessionId: running.sessionId,
          title: running.title,
          ...(cwd === undefined ? {} : { cwd }),
          state: 'running',
          updatedAt: previous?.updatedAt ?? '',
        })
      }
      const sessions = [...rows.values()]
        .sort((left, right) => {
          if (left.state !== right.state) return left.state === 'running' ? -1 : 1
          return right.updatedAt.localeCompare(left.updatedAt)
        })
        .slice(0, limit)
      return { sessions }
    },
  })

  const interjectTool = defineTool({
    name: 'session_interject',
    description:
      '给一个已经在跑的会话补一句话（背景、约束、新的事实）。派单时发现有人正在做同一件事，就用它，而不是再开一个会话。steer 是「插到最近一步之前」，正在跑的会话能当场改道；宿主不支持插话时自动退化成排队投递。',
    parameters: {
      sessionId: { type: 'string', required: true, description: '目标会话 id（session_list 里查到的）' },
      text: { type: 'string', required: true, description: '要说的话：说清是谁、什么事、什么约束' },
      mode: {
        type: 'string',
        enum: ['steer', 'followup'],
        description: '投递方式：steer（默认，插到最近一步）/ followup（排队等它空闲）',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: { sessionId: { type: 'string' }, mode: { type: 'string' } },
        additionalProperties: false,
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.mode === 'steer'
          ? `已插话到会话 ${value.sessionId}`
          : `已投递到会话 ${value.sessionId}（宿主不支持插话，退化成排队）`,
      }],
    },
    async execute(args, exec) {
      const target = args.sessionId.trim()
      if (target === '') throw new Error('sessionId 不能是空的')
      if (selfOf(exec) === target) throw new Error('不能给自己插话：要改方向，直接在下一步按新指示做')
      if (args.text.trim() === '') throw new Error('插话内容不能是空的')
      const mode: DeliverMode = args.mode === 'followup' ? 'followup' : 'steer'
      const used = await deliverVia(sessionsPort(), target, args.text, mode, {
        plugin: 'workbench',
        tool: 'session_interject',
      })
      return { sessionId: target, mode: used }
    },
  })

  const relayTool = defineTool({
    name: 'session_relay',
    description:
      '把源会话的最后一条回复转给目标会话。用于「另一条链已经有结论了，把它交给这边」。只读日志、不激活源会话；源会话还没有回复时明确报错，不要拿空转述当结论。',
    parameters: {
      from: { type: 'string', required: true, description: '源会话 id：从它取结论' },
      to: { type: 'string', required: true, description: '目标会话 id：交给它' },
      prefix: { type: 'string', description: '前缀；留空则用「来自会话 <id>：」' },
      maxChars: { type: 'number', description: `最多带多少字，默认 ${String(DEFAULT_RELAY_CHARS)}；超长截断并注明` },
      mode: {
        type: 'string',
        enum: ['steer', 'followup'],
        description: '投递方式：followup（默认，排队等它空闲）/ steer（插到最近一步）',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          from: { type: 'string' },
          to: { type: 'string' },
          mode: { type: 'string' },
          chars: { type: 'number' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{
        type: 'text',
        text: `已把会话 ${value.from} 的最后回复转给会话 ${value.to}（${String(value.chars)} 字，${value.mode}）`,
      }],
    },
    async execute(args) {
      const plan = await planRelay(ctx.get('sessionQuery') as SessionQueryLike | undefined, {
        from: args.from,
        to: args.to,
        ...(args.prefix === undefined ? {} : { prefix: args.prefix }),
        ...(args.maxChars === undefined ? {} : { maxChars: args.maxChars }),
      })
      if (!plan.ok) throw new Error(plan.reason)
      const mode: DeliverMode = args.mode === 'steer' ? 'steer' : 'followup'
      const used = await deliverVia(sessionsPort(), plan.to, plan.text, mode, {
        plugin: 'workbench',
        tool: 'session_relay',
        from: plan.from,
      })
      return { from: plan.from, to: plan.to, mode: used, chars: plan.chars }
    },
  })

  const disposers = [notifyTool, openSessionTool, listSessionsTool, interjectTool, relayTool]
    .map(definition => tools.register(definition))
  ctx.logger.info('workbench: 已注册 agent 工具 workbench_notify / open_session / session_list / session_interject / session_relay')
  return () => {
    for (const dispose of disposers) dispose()
  }
}

/** 目录必须真的在：拿一个不存在的目录建会话比不建更糟。 */
function assertDirectory(path: string): void {
  let isDirectory = false
  try {
    isDirectory = statSync(path).isDirectory()
  } catch {
    isDirectory = false
  }
  if (!isDirectory) throw new Error(`工作目录不存在或不是目录：${path}`)
}
