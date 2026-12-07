/**
 * 会话端口：工作台把「起会话 / 挂工作区 / 改名 / 投话 / 探状态」收在一处。
 *
 * 这份实现以前有两份——`open_session` 工具一份、连接器动作一份——差别在「挂到哪个
 * 工作区」：一份跟着会话目录走，一份固定挂工作台专属目录。于是同一个会话在两条路上
 * 会落到不同工作区，台账上的归属跟着漂，工作台专属目录还会被整块隐藏。现在只有一个
 * 实现，两个入口只注入各自的来源标签。
 *
 * 服务一律在**调用时**取：宿主可能比本插件晚挂载，注册时取一次会把它们永久记成缺失。
 *
 * @module @free-lzj/dsh-workbench/workbench/session-ops
 */

import { mkdirSync } from 'node:fs'
import { shortSessionId } from '@free-lzj/dsh-decision'
import type { RunLedger } from '../runs/ledger.ts'
import type { RunOrigin } from '../runs/types.ts'
import { titleFromPath } from '../runs/describe.ts'
import { isWorkbenchWorkspace } from './ownership.ts'
import { userMessage } from './session-message.ts'

/** 一个活着的 agent，就本端口用得到的部分。 */
export interface ControllerAgentLike {
  readonly session?: {
    readonly id?: string
    append?(type: string, data: unknown): unknown
  }
  /**
   * 宿主报的活状态：`running` 是正在跑一轮，`idle` 是没人在驱动它。
   *
   * 旧宿主没有这个字段，所以是可选的——没有它就只能按时间宽限判断（见 `probe`）。
   */
  readonly status?: 'idle' | 'running'
  /** 等这个 agent 彻底静下来；宿主有就给，探针不阻塞地用它。 */
  whenIdle?(): Promise<void>
  followup(message: unknown): unknown
  /**
   * 往最近一步插一句话（宿主 `Agent.steer`）。旧宿主没有，调用方退化成
   * `followup`。
   */
  steer?(message: unknown): unknown
}

/** 会话服务里本端口驱动的那些方法。 */
export interface SessionControllerLike {
  create(request: {
    readonly cwd?: string
    readonly workspaceId?: string
    readonly agentPreset?: string
  }): Promise<{ readonly sessionId: string }>
  rename?(request: { readonly sessionId: string; readonly title: string }): Promise<unknown>
  archive?(sessionId: string): Promise<unknown>
  resolveAgent(sessionId: string): Promise<{ readonly agent: ControllerAgentLike } | { readonly error: unknown }>
}

/** 工作区表：按路径取/建，再把会话挂上去。 */
export interface WorkspaceLike {
  /** Host 给的工作区 id；旧实现没有这个字段时只是账上少一个 id。 */
  readonly id?: string
  readonly title?: string
  /** 工作区的规范目录；宿主没给时以调用方请求的目录为准。 */
  readonly path?: string
  attachSession(sessionId: string): Promise<void>
}

export interface WorkspaceRegistryLike {
  create(path: string, title?: string): Promise<WorkspaceLike>
  resolveByPath(path: string): Promise<WorkspaceLike | undefined>
  /** 删掉一个工作区；宿主没给时，建会话失败后只能把空工作区留在那儿。 */
  remove?(workspaceId: string): Promise<unknown>
}

/**
 * 宿主能力里本模块要的那一个动词：取一个服务。
 *
 * 结构声明而不是 import cordis 的 `Context`：本包是**库**，两个包各自解析到的
 * cordis 版本一旦不同，同一个 `ctx` 在类型上就不兼容了——而运行时它是同一个对象。
 */
export interface ServiceLookup {
  get(name: string): unknown
}

/** 一次「会话干完了吗」的探视结果。 */
export interface SessionProbe {
  /** 只有会话自己报了完成才为真。宿主空闲**不算**。 */
  readonly ready: boolean
  readonly status?: 'idle' | 'running'
  /**
   * 会话明确停下了：用户按了停止、被父级取消、被宿主中断。
   *
   * 执行器据此把这一格转成「等人处理」——停止既不是完成，也不该等超时判失败。
   */
  readonly stop?: { readonly reason: string; readonly at: string }
  /** 一句给看板/记录看的说明。 */
  readonly detail: string
}

/**
 * 会话日志里「上一轮怎么结束的」。
 *
 * 记的是事实（`turn/start` / `turn/end` 与结束原因），不是判断：判断留给
 * {@link SessionOps.probe}。这样宿主事件怎么来、有多少种原因都不影响这里。
 */
export interface SessionSignals {
  /** 记一条会话事件；只认 `turn/start` 与 `turn/end`，别的直接忽略。 */
  recordEvent(sessionId: string, type: string | undefined, data: unknown): void
  /** 这个会话最近一次是「被停下」吗；不是就返回 undefined。 */
  lastStop(sessionId: string): { readonly reason: string; readonly at: string } | undefined
}

/**
 * 造一张信号表。
 *
 * 用**时间**而不是序号对话：探针只问「这条停止发生在我开始等之后吗」，而任务那边
 * 记的 `phase.since` 也是时间。一个进程内的时间戳够用，不必引入全局序号。
 * @returns 信号表。
 */
export function createSessionSignals(): SessionSignals {
  type TurnFact =
    | { readonly kind: 'start'; readonly at: string }
    | { readonly kind: 'end'; readonly at: string; readonly stopped?: string }
  const facts = new Map<string, TurnFact>()
  return {
    recordEvent(sessionId, type, data) {
      if (type !== 'turn/start' && type !== 'turn/end') return
      const at = new Date().toISOString()
      if (type === 'turn/start') {
        facts.set(sessionId, { kind: 'start', at })
        return
      }
      const reason = turnEndReason(data)
      if (reason === undefined) {
        facts.set(sessionId, { kind: 'end', at })
        return
      }
      // `aborted` 才是「被停下」；completed / error / max-tokens 都是这一轮正常收尾。
      facts.set(sessionId, { kind: 'end', at, ...(reason.kind === 'aborted' ? { stopped: cancelKind(reason) } : {}) })
    },
    lastStop(sessionId) {
      const fact = facts.get(sessionId)
      if (fact?.kind !== 'end' || fact.stopped === undefined) return undefined
      return { reason: fact.stopped, at: fact.at }
    },
  }
}

/** `turn/end` 的 reason；形状不对时 undefined。 */
function turnEndReason(data: unknown): { readonly kind: string; readonly reason?: { readonly kind?: string } } | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const reason = (data as { readonly reason?: unknown }).reason
  if (typeof reason !== 'object' || reason === null) return undefined
  const kind = (reason as { readonly kind?: unknown }).kind
  if (typeof kind !== 'string') return undefined
  return reason as { readonly kind: string; readonly reason?: { readonly kind?: string } }
}

/** 取消原因（user / parent / hook / disposed）；读不出来时落 unknown。 */
function cancelKind(reason: { readonly reason?: { readonly kind?: string } }): string {
  const inner = reason.reason?.kind
  return typeof inner === 'string' && inner !== '' ? inner : 'unknown'
}

/** 会话端口的全部动词。 */
export interface SessionOps {
  createSession(request: { readonly cwd: string; readonly agentPreset?: string }): Promise<CreatedSession>
  attachSession(cwd: string, sessionId: string): Promise<void>
  rename(sessionId: string, title: string): Promise<void>
  setPermission(sessionId: string, preset: string): void
  followup(sessionId: string, text: string, source: Readonly<Record<string, unknown>>): Promise<void>
  /** 会话是不是这个端口建的；投递到别人的常驻会话时不该去改它的归属。 */
  knows(sessionId: string): boolean
  /** 取一只活着的 agent：插话要拿到它本体才有 `steer`。 */
  agent(sessionId: string): Promise<ControllerAgentLike | undefined>
  /** 看一眼这个会话干完没有。**不阻塞**：到期扫描每隔几秒就问一遍所有在等的任务。 */
  probe(sessionId: string, since?: string): Promise<SessionProbe>
  /** 记一条会话事件（`session/event`）；工作台在宿主事件里调它。 */
  observe(sessionId: string, type: string | undefined, data: unknown): void
}

/** 刚建出来的会话。 */
export interface CreatedSession {
  readonly sessionId: string
  /** 会话落在哪个工作区目录（不是工作区 id）。 */
  readonly workspace?: string
  /** 它现在是不是从侧边栏隐藏着；回执要据此告诉用户去哪找。 */
  readonly hidden: boolean
}

/** 端口的行为参数。 */
export interface SessionOpsOptions {
  /**
   * 新会话是否从侧边栏隐藏；缺省 true。
   *
   * 两个入口填的值不同：派单/邮件路由的会话默认藏起来（它们的家在执行体页），
   * agent 用 `open_session` 替人开的会话默认露出来（那是用户自己要的）。
   */
  readonly hidden?: () => boolean
  /** 工作台专属工作区根：只有落在它下面才整块隐藏。 */
  readonly workspace?: () => string | undefined
  /** 会话事件信号表；不传就自建一张（工具侧与连接器侧要共用同一张才互通）。 */
  readonly signals?: SessionSignals
  /** 台账归属的来源标签（`open_session`、`session`……）。 */
  readonly origin: RunOrigin
}

/** 端口的依赖。 */
export interface SessionOpsDeps {
  readonly ctx: ServiceLookup
  readonly log: (line: string) => void
  readonly runs?: RunLedger
  readonly options: SessionOpsOptions
}

/**
 * 造会话端口。
 * @param deps - 宿主上下文、日志出口、台账与行为参数。
 * @returns 端口。
 */
export function createSessionOps(deps: SessionOpsDeps): SessionOps {
  const controller = (): SessionControllerLike | undefined =>
    deps.ctx.get('sessionController') as SessionControllerLike | undefined
  const registry = (): WorkspaceRegistryLike | undefined =>
    deps.ctx.get('workspaceRegistry') as WorkspaceRegistryLike | undefined
  /** 本端口建过的会话（改名与投递要能找到那只 agent）。 */
  const agents = new Map<string, ControllerAgentLike>()
  /** 本端口建过的会话集合。 */
  const created = new Set<string>()
  /** 会话事件的信号表：探针靠它认出「被用户停止」与「这一轮正常收尾」。 */
  const signals = deps.options.signals ?? createSessionSignals()
  /** 建会话时就定下的归属：`attachSession` 再来一次不必重挂。 */
  const assigned = new Map<string, string>()

  /** 投过话的行进入 running：它在等这一轮的结果。 */
  const markRunning = (sessionId: string): void => {
    const row = deps.runs?.bySession(sessionId)
    if (row !== undefined && row.state !== 'running') deps.runs?.settle(row.id, { state: 'running' })
  }

  /** 把一个会话挂到它 cwd 对应的工作区；失败只说一句，不让调用方失败。 */
  const attach = async (cwd: string, sessionId: string): Promise<void> => {
    const table = registry()
    if (table === undefined) return
    try {
      // 工作区必须指向已存在的目录：先按会话目录把目录准备好，再取/建工作区。
      mkdirSync(cwd, { recursive: true })
      const existing = await table.resolveByPath(cwd).catch(() => undefined)
      const workspace = existing ?? await table.create(cwd)
      const workspaceId = workspace.id
      // 建会话时已经用 workspaceId 定过归属；台账上记着同一个工作区时也不必重挂。
      if (workspaceId !== undefined && (assigned.get(sessionId) === workspaceId || deps.runs?.bySession(sessionId)?.workspace === workspaceId)) return
      await workspace.attachSession(sessionId)
      const row = deps.runs?.bySession(sessionId)
      if (row !== undefined && workspaceId !== undefined) {
        deps.runs?.settle(row.id, {
          workspace: workspaceId,
          // 隐藏语义跟着行：行本来就不进侧边栏，才谈得上隐藏它所在的工作区。
          hideWorkspace: row.hidden === true && isWorkbenchWorkspace(workspace.path ?? cwd, deps.options.workspace?.()),
        })
      }
    } catch (error: unknown) {
      deps.log(`会话 ${shortSessionId(sessionId)} 没能登记到工作区 ${cwd}：${describe(error)}`)
    }
  }

  /** 撤掉本次新建的工作区；宿主没给删除能力时只能留在那儿。 */
  const rollback = async (table: WorkspaceRegistryLike | undefined, workspace: WorkspaceLike | undefined): Promise<void> => {
    if (workspace?.id === undefined || table?.remove === undefined) return
    try {
      await table.remove(workspace.id)
    } catch (error: unknown) {
      deps.log(`没能撤掉空工作区 ${workspace.id}：${describe(error)}`)
    }
  }

  return {
    async createSession(request) {
      const service = controller()
      if (service === undefined) throw new Error('这个部署没有会话服务（sessionController），无法新建会话')
      // 宿主不替我们建目录，而一个不存在的 cwd 会让建会话直接失败。
      try {
        mkdirSync(request.cwd, { recursive: true })
      } catch {
        // 已存在或没权限：交给 create 自己报错，比在这里吞掉清楚。
      }
      // 归属跟着目录走：agent 指定了哪个目录，会话就属于那个目录的工作区，而不是
      // 工作台自己的。先把工作区定下来再建会话——平台建完即登记，不会留下「建好了
      // 却不在任何工作区」的会话。
      const table = registry()
      let workspaceId: string | undefined
      let workspacePath: string | undefined
      let freshWorkspace: WorkspaceLike | undefined
      if (table !== undefined) {
        try {
          const existing = await table.resolveByPath(request.cwd)
          const workspace = existing ?? await table.create(request.cwd)
          if (existing === undefined) freshWorkspace = workspace
          workspaceId = workspace.id
          workspacePath = workspace.path ?? request.cwd
        } catch (error: unknown) {
          // 登记失败不该让会话开不出来：退回按目录建，只记一句。
          deps.log(`会话目录 ${request.cwd} 没能登记到工作区：${describe(error)}`)
        }
      }
      const cwd = workspacePath ?? request.cwd
      const create = async (preset: string | undefined): Promise<string> => {
        const result = await service.create({
          ...(workspaceId === undefined ? { cwd } : { workspaceId }),
          ...(preset === undefined ? {} : { agentPreset: preset }),
        })
        return result.sessionId
      }
      let sessionId: string
      try {
        sessionId = await create(request.agentPreset)
      } catch (error: unknown) {
        // preset 用不了（宿主没装那条声明、或它加载失败）不该让整条派单失败：退回默认
        // 组合再建一次，少的只是里程碑工具，会话照样能干活。没有指定 preset 时不重试——
        // 那就不是 preset 的问题，再试一次只会把同一个错抛两遍。
        if (request.agentPreset === undefined) {
          // 工作区是这次调用新建出来的：会话没建成就把它撤掉，否则侧边栏会多一个空工作区，
          // 用户会以为是「有人在这里建了个空项目」。
          await rollback(table, freshWorkspace)
          throw error
        }
        deps.log(`会话 preset「${request.agentPreset}」用不了（${describe(error)}），退回默认组合`)
        try {
          sessionId = await create(undefined)
        } catch (retryError: unknown) {
          await rollback(table, freshWorkspace)
          throw retryError
        }
      }
      created.add(sessionId)
      if (workspaceId !== undefined) assigned.set(sessionId, workspaceId)
      const hidden = deps.options.hidden?.() !== false
      const hideWorkspace = hidden && isWorkbenchWorkspace(workspacePath, deps.options.workspace?.())
      deps.runs?.record({
        kind: 'session',
        title: titleFromPath(request.cwd),
        // 刚建出来还没收到消息：先说「等待」，第一次投话后由 followup 落成 running。
        state: 'waiting',
        sessionId,
        cwd,
        ...(workspaceId === undefined ? {} : { workspace: workspaceId }),
        ...(hidden ? { hidden: true } : {}),
        ...(hideWorkspace ? { hideWorkspace: true } : {}),
        origin: deps.options.origin,
      })
      return { sessionId, workspace: cwd, hidden }
    },

    attachSession(cwd, sessionId) {
      return attach(cwd, sessionId)
    },

    async rename(sessionId, title) {
      const service = controller()
      if (service === undefined) throw new Error('这个部署没有会话服务（sessionController）')
      if (service.rename !== undefined) {
        await service.rename({ sessionId, title })
      } else {
        const resolved = await service.resolveAgent(sessionId)
        if ('error' in resolved) throw new Error(`会话 ${sessionId} 不可用`)
        resolved.agent.session?.append?.('session/title', { title, messageSeqs: [], source: { kind: 'user' } })
      }
      // 行按会话 id 找：重启后这个端口没建过它，但台账是持久化的，标题照样能改到。
      const row = deps.runs?.bySession(sessionId)
      if (row !== undefined) deps.runs?.settle(row.id, { title })
    },

    setPermission() {
      // 权限是会话上的 `permission/*` 事件，而规则里的动作只带一个 id：这一版
      // 不假装挂上，也不失败——记录里不会说谎。
    },

    async followup(sessionId, text, source) {
      const service = controller()
      if (service === undefined) throw new Error('这个部署没有会话服务（sessionController）')
      // 消息要带 id 与 source.kind：少任何一个，宿主记下的都是它读不回来的日志
      // （`lacks an identified message` / `has invalid source`），投递当场却不报错。
      const message = userMessage(text, source)
      const known = agents.get(sessionId)
      if (known !== undefined) {
        known.followup(message)
        markRunning(sessionId)
        return
      }
      const resolved = await service.resolveAgent(sessionId)
      if ('error' in resolved) throw new Error(`会话 ${sessionId} 不可用：${describe(resolved.error)}`)
      agents.set(sessionId, resolved.agent)
      resolved.agent.followup(message)
      markRunning(sessionId)
    },

    knows: (sessionId) => created.has(sessionId),

    async agent(sessionId) {
      const known = agents.get(sessionId)
      if (known !== undefined) return known
      const service = controller()
      if (service === undefined) return undefined
      const resolved = await service.resolveAgent(sessionId).catch(() => undefined)
      if (resolved === undefined || 'error' in resolved) return undefined
      agents.set(sessionId, resolved.agent)
      return resolved.agent
    },

    observe(sessionId, type, data) {
      signals.recordEvent(sessionId, type, data)
    },

    async probe(sessionId, since) {
      // 停止优先于一切：会话被用户停掉、被父级取消、被宿主中断时，这一格要停下等人。
      // 旧实现在这里看 `status === 'idle'` 就判「会话跑完了」——可是用户按了停止也是
      // idle，于是「我停了它」被当成「它干完了」，后面的节点照常跑。停止是事实，
      // 不是完成。
      const stop = signals.lastStop(sessionId)
      if (stop !== undefined && (since === undefined || stop.at >= since)) {
        return {
          ready: false,
          detail: stop.reason === 'user' ? '会话被手动停止' : `会话被中断（${stop.reason}）`,
          stop,
        }
      }
      const service = controller()
      if (service === undefined) return { ready: false, detail: '这个部署没有会话服务，判不了会话状态' }
      let agent = agents.get(sessionId)
      if (agent === undefined) {
        const resolved = await service.resolveAgent(sessionId)
        if ('error' in resolved) return { ready: false, detail: '会话已经不在了' }
        agent = resolved.agent
        agents.set(sessionId, agent)
      }
      const status = agent.status
      if (status === 'running') return { ready: false, status, detail: '会话还在跑' }
      // 宿主 idle 只说明「这一轮没有 driver」：可能只是停下来问一句话、等下一步输入，
      // 也可能是刚建出来还没开跑。**完成只能由会话自己报里程碑**（引擎的
      // reportMilestone），所以这里永远不判 ready——把 idle 当完成是这次要修的错。
      return {
        ready: false,
        ...(status === undefined ? {} : { status }),
        detail: '会话还没报完成',
      }
    },
  }
}

/** 一个抛出物作为一句话。 */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
