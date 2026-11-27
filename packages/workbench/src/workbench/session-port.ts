/**
 * 工作台的会话能力：交给工具与连接器的那几个动词。
 *
 * 只有一件事值得写在这里：**建会话时把工作区登记上**。宿主按会话 header 里的 `cwd`
 * 做 realpath 比对来决定它属于哪个工作区，不登记就落进侧边栏的「未分组」——而那是
 * 用户看得见、会问「这些会话是谁建的」的地方。
 *
 * 与旧实现的区别：这里不再有看板。任务链由连接器 `emit` 产生，会话只是链上的一格；
 * 这个端口只负责「把会话建出来并挂对地方」。
 *
 * @module @free-lzj/dsh-workbench/workbench/session-port
 */

import { mkdirSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import { shortSessionId } from '@free-lzj/dsh-decision'
import type { RunLedger } from '../runs/ledger.ts'
import { titleFromPath } from '../runs/describe.ts'

/** 一个活着的 agent，就本端口用得到的部分。 */
export interface ControllerAgentLike {
  readonly session?: {
    readonly id?: string
    append?(type: string, data: unknown): unknown
  }
  followup(message: unknown): unknown
}

/** 会话服务里本端口驱动的那些方法。 */
export interface SessionControllerLike {
  create(request: { readonly cwd: string; readonly agentPreset?: string }): Promise<{ readonly sessionId: string }>
  rename?(request: { readonly sessionId: string; readonly title: string }): Promise<unknown>
  resolveAgent(sessionId: string): Promise<{ readonly agent: ControllerAgentLike } | { readonly error: unknown }>
}

/** 工作区表：按路径取/建，再把会话挂上去。 */
export interface WorkspaceLike {
  /** Host 给的工作区 id；旧实现没有这个字段时只是账上少一个 id。 */
  readonly workspaceId?: string
  attachSession(sessionId: string): Promise<void>
}

export interface WorkspaceRegistryLike {
  create(path: string, title?: string): Promise<WorkspaceLike>
  resolveByPath(path: string): Promise<WorkspaceLike | undefined>
}

/** 连接器可以调的那几个会话动词。 */
export interface WorkbenchSessionPort {
  createSession(request: { readonly cwd: string; readonly agentPreset?: string }): Promise<{ readonly sessionId: string }>
  attachSession(cwd: string, sessionId: string): Promise<void>
  rename(sessionId: string, title: string): Promise<void>
  setPermission(sessionId: string, preset: string): void
  followup(sessionId: string, text: string, source: Readonly<Record<string, unknown>>): Promise<void>
}

/**
 * 造端口。
 *
 * 服务在**调用时**取：宿主可能比本插件晚挂载，注册时取一次会把它们永久记成缺失。
 * @param ctx - Host 上下文。
 * @param log - 一句日志出口（工作区登记失败只记这里，不让调用方失败）。
 * @returns 端口。
 */
export function createWorkbenchSessionPort(
  ctx: Context,
  log: (line: string) => void,
  runs?: RunLedger,
  options: { readonly hidden?: () => boolean; readonly workspace?: () => string | undefined } = {},
): WorkbenchSessionPort {
  const controller = (): SessionControllerLike | undefined =>
    ctx.get('sessionController') as SessionControllerLike | undefined
  const registry = (): WorkspaceRegistryLike | undefined =>
    ctx.get('workspaceRegistry') as WorkspaceRegistryLike | undefined

  /** 会话 → 台账行：改名与工作区归属都要回到同一行。 */
  const runOf = new Map<string, string>()

  /** 把一个会话挂到它 cwd 对应的工作区；失败只说一句。 */
  const attach = async (cwd: string, sessionId: string): Promise<void> => {
    const table = registry()
    if (table === undefined) return
    // 工作台可以有一个自己的工作区：会话仍在自己目录里跑，归属却集中在一处。
    const home = options.workspace?.()?.trim()
    const target = home === undefined || home === '' ? cwd : home
    try {
      const existing = await table.resolveByPath(target).catch(() => undefined)
      const workspace = existing ?? await table.create(target)
      await workspace.attachSession(sessionId)
      const row = runOf.get(sessionId)
      if (row !== undefined && workspace.workspaceId !== undefined) {
        runs?.settle(row, { workspace: workspace.workspaceId })
      }
    } catch (error: unknown) {
      log(`会话 ${shortSessionId(sessionId)} 没能登记到工作区 ${cwd}：${error instanceof Error ? error.message : String(error)}`)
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
      const created = await service.create(request)
      const entry = runs?.record({
        kind: 'session',
        title: titleFromPath(request.cwd),
        sessionId: created.sessionId,
        cwd: request.cwd,
        // 工作台起的会话默认不进侧边栏：它们的家是执行体页。配置关掉时才进。
        ...(options.hidden?.() === false ? {} : { hidden: true }),
        origin: { source: 'open_session' },
      })
      if (entry !== undefined) runOf.set(created.sessionId, entry.id)
      return created
    },

    async attachSession(cwd, sessionId) {
      await attach(cwd, sessionId)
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
      const row = runOf.get(sessionId)
      if (row !== undefined) runs?.settle(row, { title })
    },

    setPermission() {
      // 权限是会话上的 `permission/*` 事件，而工具只带一个 id：这一版不假装挂上。
    },

    async followup(sessionId, text, source) {
      const service = controller()
      if (service === undefined) throw new Error('这个部署没有会话服务（sessionController）')
      const resolved = await service.resolveAgent(sessionId)
      if ('error' in resolved) {
        const message = (resolved.error as { readonly message?: string } | undefined)?.message
        throw new Error(`会话 ${sessionId} 不可用：${message ?? String(resolved.error)}`)
      }
      resolved.agent.followup({ role: 'user', content: [{ type: 'text', text }], source })
    },
  }
}
