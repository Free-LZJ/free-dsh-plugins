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
  readonly ready: boolean
  readonly status?: 'idle' | 'running'
  /** 一句给看板/记录看的说明。 */
  readonly detail: string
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
  probe(sessionId: string): Promise<SessionProbe>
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

/** 新行在宿主报状态之前的宽限：刚建出来的会话也是 idle。 */
const PROBE_GRACE_MS = 60_000
/** 旧宿主不报状态时的放行宽限（给超时那条更准确的原因留余地）。 */
const PROBE_UNKNOWN_MS = 120_000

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
  /** 建出来的时刻：刚建好的会话也是 idle，得靠它区分「还没开跑」与「已经干完」。 */
  const bornAt = new Map<string, number>()
  /** 见过它 running 的会话：之后再看到 idle 才算真的干完了。 */
  const sawRunning = new Set<string>()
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
      let sessionId: string
      try {
        const result = await service.create({
          ...(workspaceId === undefined ? { cwd } : { workspaceId }),
          ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
        })
        sessionId = result.sessionId
      } catch (error: unknown) {
        // 工作区是这次调用新建出来的：会话没建成就把它撤掉，否则侧边栏会多一个空工作区，
        // 用户会以为是「有人在这里建了个空项目」。
        await rollback(table, freshWorkspace)
        throw error
      }
      created.add(sessionId)
      bornAt.set(sessionId, Date.now())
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

    async probe(sessionId) {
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
      // 不是本进程建的会话（重启后接着等的那种）：从第一次看见它开始算宽限，
      // 否则 `age` 永远是 0，这条链会一直等到超时。
      const born = bornAt.get(sessionId) ?? Date.now()
      bornAt.set(sessionId, born)
      const age = Date.now() - born
      if (status === 'running') {
        sawRunning.add(sessionId)
        return { ready: false, status, detail: '会话还在跑' }
      }
      if (status === 'idle') {
        // 刚建出来的会话也是 idle：没见过它跑就先宽限一分钟，别把「还没开跑」当成「干完了」。
        if (sawRunning.has(sessionId) || age >= PROBE_GRACE_MS) return { ready: true, status, detail: '会话跑完了' }
        return { ready: false, status, detail: '会话还没开跑' }
      }
      // 旧宿主不报状态：按时间放行，别让整条链永远挂着（超时那条会给出更准确的原因）。
      return { ready: age >= PROBE_UNKNOWN_MS, detail: '宿主没报会话状态，按 2 分钟宽限放行' }
    },
  }
}

/** 一个抛出物作为一句话。 */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
