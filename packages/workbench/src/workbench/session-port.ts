/**
 * 工作台的会话能力：交给工具与连接器的那几个动词。
 *
 * 只有一件事值得写在这里：**建会话时把工作区登记上**。宿主按会话 header 里的 `cwd`
 * 做 realpath 比对来决定它属于哪个工作区，不登记就落进侧边栏的「未分组」——而那是
 * 用户看得见、会问「这些会话是谁建的」的地方。
 *
 * 实现只有一份（`session-ops.ts`），这里只把它包成工具侧要的形状并标上来源。
 *
 * @module @free-lzj/dsh-workbench/workbench/session-port
 */

import type { Context } from '@deepseek-ai/cordis'
import type { RunLedger } from '../runs/ledger.ts'
import { createSessionOps, type ServiceLookup, type SessionProbe, type SessionSignals } from './session-ops.ts'

/** 连接器可以调的那几个会话动词。 */
export interface WorkbenchSessionPort {
  createSession(request: { readonly cwd: string; readonly agentPreset?: string }): Promise<{
    readonly sessionId: string
    readonly workspace?: string
    /** 是否已从侧边栏隐藏；工具回执要据此告诉用户去哪找它。 */
    readonly hidden: boolean
  }>
  attachSession(cwd: string, sessionId: string): Promise<void>
  rename(sessionId: string, title: string): Promise<void>
  setPermission(sessionId: string, preset: string): void
  followup(sessionId: string, text: string, source: Readonly<Record<string, unknown>>): Promise<void>
  /** 看一眼会话状态；`since` 之后发生的停止才算这次等待的。 */
  probe(sessionId: string, since?: string): Promise<SessionProbe>
  /** 记一条会话事件；工作台在 `session/event` 里调它。 */
  observe(sessionId: string, type: string | undefined, data: unknown): void
}

/**
 * 造端口。
 *
 * 服务在**调用时**取：宿主可能比本插件晚挂载，注册时取一次会把它们永久记成缺失。
 * @param ctx - Host 上下文。
 * @param log - 一句日志出口（工作区登记失败只记这里，不让调用方失败）。
 * @param runs - 执行体台账；没有它时会话照建，只是执行体页看不到这一行。
 * @param options - 隐藏策略与工作台专属工作区根。
 * @returns 端口。
 */
export function createWorkbenchSessionPort(
  ctx: Context,
  log: (line: string) => void,
  runs?: RunLedger,
  options: {
    readonly hidden?: () => boolean
    readonly workspace?: () => string | undefined
    /** 会话事件信号表：与连接器侧共用同一张。 */
    readonly signals?: SessionSignals
  } = {},
): WorkbenchSessionPort {
  const ops = createSessionOps({
    // 本包是库，跟宿主各自解析到的 cordis 版本可能不同：运行时是同一个对象，
    // 类型上只按需要的那一个动词收窄。
    ctx: { get: (name) => (ctx as unknown as ServiceLookup).get(name) },
    log,
    ...(runs === undefined ? {} : { runs }),
    options: {
      ...(options.hidden === undefined ? {} : { hidden: options.hidden }),
      ...(options.workspace === undefined ? {} : { workspace: options.workspace }),
      ...(options.signals === undefined ? {} : { signals: options.signals }),
      origin: { source: 'open_session' },
    },
  })
  return {
    createSession: (request) => ops.createSession(request),
    attachSession: (cwd, sessionId) => ops.attachSession(cwd, sessionId),
    rename: (sessionId, title) => ops.rename(sessionId, title),
    setPermission: (sessionId, preset) => ops.setPermission(sessionId, preset),
    followup: (sessionId, text, source) => ops.followup(sessionId, text, source),
    probe: (sessionId, since) => ops.probe(sessionId, since),
    observe: (sessionId, type, data) => ops.observe(sessionId, type, data),
  }
}
