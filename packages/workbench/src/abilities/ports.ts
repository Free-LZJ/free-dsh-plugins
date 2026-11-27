/**
 * 宿主能力端口：这一侧唯一碰 `sessionController` / `workspaceRegistry` /
 * `subprocess` / `tools` / `llm` 的地方。
 *
 * 端口是「核心不认识、动作要用的东西」的容器。动作实现只读 `context.ports`，
 * 因此这一整个文件都可以在测试里换成假的——这也是「动作不知道宿主长什么样」的
 * 落地方式。
 *
 * @module @free-lzj/dsh-workbench/abilities/ports
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import type { RunLedger } from '../runs/ledger.ts'
import { titleFromPath } from '../runs/describe.ts'
import type { ActionOutcome, ActionSpecLike, FailureKind, SessionPort, TaskConnector, TaskContext } from '@free-lzj/dsh-decision'

/** 会话服务里本插件用得到的那部分。 */
export interface SessionControllerLike {
  create(request: { readonly cwd: string; readonly agentPreset?: string }): Promise<{ readonly sessionId: string }>
  resolveAgent(sessionId: string): Promise<{ readonly agent: AgentLike } | { readonly error: unknown }>
  rename?(request: { readonly sessionId: string; readonly title: string }): Promise<unknown>
  archive?(sessionId: string): Promise<unknown>
}

/** 一个活着的 agent；`session` 用来改名，`followup` 用来投话。 */
export interface AgentLike {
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
   * 往最近一步插一句话（宿主 `Agent.steer`）。
   *
   * 与 `followup` 的区别就是这个能力存在的理由：`followup` 要等这一轮跑完才轮到它，
   * 而 `steer` 在当前步之前就把话递进去，正在跑偏的会话能当场改道。
   * 旧宿主没有这个方法，调用方要退化成 `followup`。
   */
  steer?(message: unknown): unknown
}

/** 工作区表：本插件只用到「按路径取/建」与「挂会话」。 */
export interface WorkspaceRegistryLike {
  create(path: string, title?: string): Promise<WorkspaceLike>
  resolveByPath(path: string): Promise<WorkspaceLike | undefined>
}

/** 一个工作区。 */
export interface WorkspaceLike {
  /** Host 给的工作区 id；旧实现没有这个字段时只是账上少一个 id。 */
  readonly workspaceId?: string
  readonly title?: string
  attachSession(sessionId: string): Promise<void>
}

/** 子进程能力。 */
export interface SubprocessLike {
  spawn(spec: {
    readonly command: string
    readonly args: readonly string[]
    readonly cwd?: string
  }): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }>
}

/** 工具能力（MCP 走这里）。 */
export interface ToolsLike {
  call?(name: string, input: Readonly<Record<string, unknown>>): Promise<unknown>
}

/**
 * 宿主 `ctx.subprocess` 的真实形状。
 *
 * 与动作层的 `SubprocessLike` 刻意不同：宿主吃的是 `argv` + `stdio` + `graceMs`
 * 的完整启动描述（还会先校验一遍），所以中间必须有一层适配（`subprocessPortOf`）。
 */
export interface HostSubprocessLike {
  spawn(spec: {
    readonly argv: readonly string[]
    readonly cwd: string
    readonly stdio: {
      readonly stdin: 'ignore'
      readonly stdout: { readonly maxBytes: number }
      readonly stderr: { readonly maxBytes: number }
    }
    readonly graceMs: number
  }): HostProcessHandle | Promise<HostProcessHandle>
}

/** 宿主 `spawn` 返回的句柄：本插件只用到「等结束」与「把输出读回来」。 */
export interface HostProcessHandle {
  readonly collected?: {
    readonly stdout?: { readFrom(fromByte: number): { readonly text: string } }
    readonly stderr?: { readFrom(fromByte: number): { readonly text: string } }
  }
  readonly done: Promise<{ readonly exitCode: number | null }>
}

/**
 * 宿主 `ctx.tools` 的真实形状。
 *
 * 它没有 `call(name, input)`：要凑一个 `ToolBatchInput`（`arguments` 是**JSON 字符串**）
 * 交给 `execute`，再从批量结果里挑出这一条。适配见 `toolsPortOf`。
 */
export interface HostToolsLike {
  execute?(input: {
    readonly calls: readonly {
      readonly type: 'tool-call'
      readonly id: string
      readonly name: string
      readonly arguments: string
    }[]
    readonly signal: AbortSignal
  }): Promise<{ readonly results: readonly HostToolCallResult[] }>
}

/** 批量结果里的一条。 */
export interface HostToolCallResult {
  readonly callId?: string
  readonly result?: {
    readonly isError?: boolean
    readonly value?: unknown
    readonly content?: unknown
    readonly error?: { readonly name?: string; readonly reason?: string }
  }
}

/**
 * 连接器用到的宿主能力，只有一个动词：取一个服务。
 *
 * 结构声明而不是 import cordis 的 `Context`：本包是**库**，两个包各自解析到的
 * cordis 版本一旦不同，同一个 `ctx` 在类型上就不兼容了——而运行时它是同一个对象。
 */
export interface ServiceLookup {
  get(name: string): unknown
}

/** 通知端口：工作台自己的 `ctx.workbench` 那一小块。 */
export interface ConsoleLike {
  notify?(notice: {
    readonly title: string
    readonly body?: string
    readonly tone?: 'info' | 'success' | 'warn' | 'error'
    readonly source?: string
  }): Promise<unknown>
}

/** LLM 端口：宿主 `ctx.llm` 的实际形状（`prepareCall → stream` 的 text-delta）。 */
export interface LlmLike {
  prepareCall(
    route: unknown,
    signal: AbortSignal,
    controls: (current: unknown) => unknown,
  ): Promise<{
    readonly config: unknown
    stream(input: unknown): AsyncIterable<{ readonly type?: string; readonly text?: string }>
  }>
}

/**
 * 会话读服务（`ctx.sessionQuery`）里本插件用得到的那部分。
 *
 * `readSurface` 读的是「当前模型能看到的那层」——它不会激活一个已经结束的会话，
 * 正是转述需要的语义（`resolveAgent` 会把死会话重新拉起来，那是副作用）。
 */
export interface SessionQueryLike {
  readSurface(sessionId: string): Promise<{ readonly events: readonly SessionSurfaceEventLike[] }>
}

/** 会话表层事件：只用得到类型判别与载荷。 */
export interface SessionSurfaceEventLike {
  readonly type?: string
  readonly data?: unknown
}

/**
 * 补上会话消息的来源判别 `kind`。
 *
 * 宿主对每条消息的 `source.kind` 有硬校验（`assertMessageEventShape`）：缺了就抛
 * `message has invalid source`，**这条会话从此读不出来**——转述动作只是读一下别人的
 * 会话，就被我们自己投进去的那条非法消息炸掉了（`session event at seq 9 message has
 * invalid source`）。所以投递与插话都从这里过一遍，别各自拼 source。
 *
 * 我们自己的出处（哪个任务投的、是 followup 还是 steer）作为附加字段一起带上：宿主
 * 自己的 `user-rpc` 也是 `{ kind: 'user', ... }` 这个形状。调用方显式写了 `kind`
 * 就照它说的办（例如以后要投成 `agent-message`）。
 * @param source - 调用方想记的出处；可以什么都不写。
 * @returns 一定能通过宿主校验的来源对象。
 */
export function messageSource(source?: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const copy: Record<string, unknown> = { ...(source ?? {}) }
  const declared = copy['kind']
  delete copy['kind']
  return { kind: typeof declared === 'string' && declared !== '' ? declared : 'user', ...copy }
}

/** 一条投给会话的用户消息（宿主认的形状）。 */
export interface UserMessageLike {
  readonly id: string
  readonly role: 'user'
  readonly content: readonly { readonly type: 'text'; readonly text: string }[]
  readonly source: Readonly<Record<string, unknown>>
}

/**
 * 造一条宿主认得的用户消息。
 *
 * 宿主对日志里的每条 `user/message` 都做「已识别消息」校验：`data` 本身就是消息，
 * 必有非空字符串 `id`（`assertMessageEventShape`：`lacks an identified message`）。
 * 少了 id 投递当场不报错，但那条会话从此读不出来——转述只是读一下就炸。所以这里
 * 镜像宿主的 `createUserMessage`：id 用 `randomUUID`。
 * @param text - 要说的话。
 * @param source - 出处；经 {@link messageSource} 补 `kind`。
 * @returns 可以直接交给 `agent.followup` / `agent.steer` 的消息。
 */
export function userMessage(text: string, source?: Readonly<Record<string, unknown>>): UserMessageLike {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: messageSource(source),
  }
}

/** 把消息内容里的文本块拼起来（等价于宿主 `extractTextContent`，不引它的依赖）。 */
export function blocksText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .map(block => (typeof block === 'object' && block !== null && (block as { type?: unknown }).type === 'text'
      ? (block as { text?: unknown }).text
      : undefined))
    .filter((text): text is string => typeof text === 'string')
    .join('')
}

/**
 * 表层事件里最后一条助手回复。
 * @param events - `readSurface` 给的事件表。
 * @returns 文本；这一轮还没回复过就是 undefined。
 */
export function lastAssistantText(events: readonly SessionSurfaceEventLike[]): string | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type !== 'assistant/message') continue
    const message = (event.data as { message?: { content?: unknown } } | undefined)?.message
    const text = blocksText(message?.content).trim()
    if (text !== '') return text
  }
  return undefined
}

/** 端口袋子。 */
export interface DshPorts {
  readonly sessions: SessionPort
  readonly subprocess?: SubprocessLike
  readonly tools?: ToolsLike
  readonly fetch: typeof globalThis.fetch
  readonly workbench?: ConsoleLike
  readonly llm?: LlmLike
  /** 会话读服务；转述（session.relay）要它，没有就只能说「这个部署读不了会话」。 */
  readonly sessionQuery?: SessionQueryLike
  /** 执行体台账；没有台账时动作照跑，只是界面里看不到这一行。 */
  readonly runs?: RunLedger
  readonly [key: string]: unknown
}

/** 动作实现里取端口：`portsOf(context).sessions`。 */
export function portsOf(context: TaskContext): DshPorts {
  return context.ports as unknown as DshPorts
}

/** 一次「会话干完了吗」的探视结果。 */
export interface SessionProbe {
  readonly ready: boolean
  readonly status?: 'idle' | 'running'
  /** 一句给看板/记录看的说明。 */
  readonly detail: string
}

/** 会话端口额外的动词（不在内核 `SessionPort` 里，但这个插件要用）。 */
export interface DshSessionPort extends SessionPort {
  /** 会话是不是这个端口建的；投递到别人的常驻会话时不该去改它的归属。 */
  knows(sessionId: string): boolean
  /**
   * 取一只活着的 agent：插话要拿到它本体才有 `steer`。
   * @param sessionId - 宿主会话 id。
   * @returns agent；会话不在了就是 undefined。
   */
  agent(sessionId: string): Promise<AgentLike | undefined>
  /**
   * 看一眼这个会话干完没有。**不阻塞**：到期扫描每隔几秒就问一遍所有在等的任务。
   * @param sessionId - 宿主会话 id。
   * @returns 探视结果。
   */
  probe(sessionId: string): Promise<SessionProbe>
}

/**
 * 造会话端口：建会话、**登记工作区**、改名、投递。
 *
 * 工作区登记是「类型 A 会话出现在它自己的工作区」的唯一实现点：
 * `resolveByPath(cwd)` 已有就复用，没有就 `create(cwd)`，再 `attachSession`。
 * 登记失败**只记日志**——会话已经建出来了，"永不回滚"是这套动作的既有判断；
 * 为了一次工作区登记把动作标失败，用户会以为会话没建。
 *
 * @param ctx - Host 上下文；服务在调用时取，可能比本插件晚挂载。
 * @param log - 一句日志出口。
 * @returns 会话端口。
 */
export function createDshSessionPort(
  ctx: ServiceLookup,
  log: (line: string) => void,
  runs?: RunLedger,
  options: { readonly hidden?: () => boolean; readonly workspace?: () => string | undefined } = {},
): DshSessionPort {
  const controller = (): SessionControllerLike | undefined =>
    ctx.get('sessionController') as SessionControllerLike | undefined
  const registry = (): WorkspaceRegistryLike | undefined =>
    ctx.get('workspaceRegistry') as WorkspaceRegistryLike | undefined
  /** 本端口建过的会话（改名与投递要能找到那只 agent）。 */
  const agents = new Map<string, AgentLike>()
  /** 本端口建过的会话集合。 */
  const created = new Set<string>()
  /** 建出来的时刻：刚建好的会话也是 idle，得靠它区分「还没开跑」与「已经干完」。 */
  const bornAt = new Map<string, number>()
  /** 见过它 running 的会话：之后再看到 idle 才算真的干完了。 */
  const sawRunning = new Set<string>()
  /** 会话 → 台账行：改名、挂工作区、落定状态都要回到同一行。 */
  const runOf = new Map<string, string>()

  /** 把一个会话挂到它 cwd 对应的工作区；失败只说一句。 */
  const attach = async (cwd: string, sessionId: string): Promise<void> => {
    const table = registry()
    if (table === undefined) return
    // 与 open_session 端口同一条纪律：会话在自己目录里跑，归属可以是工作台自己的工作区。
    const home = options.workspace?.()?.trim()
    const target = home === undefined || home === '' ? cwd : home
    try {
      const existing = await table.resolveByPath(target).catch(() => undefined)
      const workspace = existing ?? await table.create(target)
      await workspace.attachSession(sessionId)
      const row = runOf.get(sessionId)
      if (row !== undefined) runs?.settle(row, { workspace: String(workspace.workspaceId) })
    } catch (error: unknown) {
      // 截头 8 位只剩 `session-`，日志里看不出是哪个会话；留前缀 + id 前 8 位。
      log(`会话 ${sessionId.slice(0, 16)} 没能登记到工作区 ${cwd}：${describe(error)}`)
    }
  }

  return {
    async createSession(request) {
      const service = controller()
      if (service === undefined) throw new Error('这个部署没有会话服务（sessionController），无法新建会话')
      // 宿主不会替我们建目录，而一个不存在的 cwd 会让建会话直接失败。
      try {
        mkdirSync(request.cwd, { recursive: true })
      } catch {
        // 目录已经存在或没权限：交给 create 自己报错，比在这里吞掉更清楚。
      }
      const created_ = await service.create(request)
      created.add(created_.sessionId)
      bornAt.set(created_.sessionId, Date.now())
      const entry = runs?.record({
        kind: 'session',
        title: titleFromPath(request.cwd),
        sessionId: created_.sessionId,
        cwd: request.cwd,
        // 工作台起的会话默认不进侧边栏：它们的家是执行体页。
        ...(options.hidden?.() === false ? {} : { hidden: true }),
        origin: { source: 'session' },
      })
      if (entry !== undefined) runOf.set(created_.sessionId, entry.id)
      return { sessionId: created_.sessionId }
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
        return
      }
      const resolved = await service.resolveAgent(sessionId)
      if ('error' in resolved) throw new Error(`会话 ${sessionId} 不可用：${describe(resolved.error)}`)
      agents.set(sessionId, resolved.agent)
      resolved.agent.followup(message)
    },

    knows: sessionId => created.has(sessionId),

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
      const age = (Date.now() - born) / 1000
      if (status === 'running') {
        sawRunning.add(sessionId)
        return { ready: false, status, detail: '会话还在跑' }
      }
      if (status === 'idle') {
        // 刚建出来的会话也是 idle：没见过它跑就先宽限一分钟，别把「还没开跑」当成「干完了」。
        if (sawRunning.has(sessionId) || age >= 60) return { ready: true, status, detail: '会话跑完了' }
        return { ready: false, status, detail: '会话还没开跑' }
      }
      // 旧宿主不报状态：按时间放行，别让整条链永远挂着（超时那条会给出更准确的原因）。
      return { ready: age >= 120, detail: '宿主没报会话状态，按 2 分钟宽限放行' }
    },
  }
}

/** 脚本动作最多收这么多字符的输出（超出部分动作层自己还会再截）。 */
const SCRIPT_OUTPUT_BYTES = 64 * 1024
/** 子进程退出宽限：宿主要求正数，3 秒足够管道读完。 */
const SCRIPT_GRACE_MS = 3_000
/** 一次 MCP 工具调用的超时。 */
const TOOL_CALL_TIMEOUT_MS = 120_000

/**
 * 宿主 `subprocess` → 动作层 `SubprocessLike`。
 *
 * 动作层要的是「跑一条命令，拿退出码与输出」，宿主给的是完整的启动描述 + 句柄；
 * 这层把两者对上，并负责把输出读完（不读，管道写满就会把子进程卡住）。
 * @param service - 宿主服务；没挂或形状不对就是 undefined（动作层会说「未挂载」）。
 * @returns 端口；不可用就是 undefined。
 */
export function subprocessPortOf(service: unknown): SubprocessLike | undefined {
  const host = service as Partial<HostSubprocessLike> | undefined
  if (typeof host?.spawn !== 'function') return undefined
  return {
    async spawn(request) {
      const handle = await host.spawn!({
        argv: [request.command, ...request.args],
        // 规则里没写工作目录时落在用户家目录：宿主要一个绝对路径，而进程 cwd
        // 是应用安装目录（写文件会落到那里）。
        cwd: request.cwd ?? homedir(),
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: SCRIPT_OUTPUT_BYTES },
          stderr: { maxBytes: SCRIPT_OUTPUT_BYTES },
        },
        graceMs: SCRIPT_GRACE_MS,
      })
      const outcome = await handle.done
      return {
        code: outcome.exitCode,
        stdout: handle.collected?.stdout?.readFrom(0).text ?? '',
        stderr: handle.collected?.stderr?.readFrom(0).text ?? '',
      }
    },
  }
}

/**
 * 宿主 `tools` → 动作层 `ToolsLike`。
 *
 * 宿主走的是「批量工具调用」：一次 execute 带若干 tool-call，`arguments` 必须是
 * JSON 字符串。这里只发一条、只取第一条结果；工具自己报错（`isError`）就抛出，
 * 由动作层记成失败——吞掉错误会让「调了但没生效」看起来像成功。
 * @param service - 宿主服务；没挂或没有 `execute` 就是 undefined。
 * @returns 端口；不可用就是 undefined。
 */
export function toolsPortOf(service: unknown): ToolsLike | undefined {
  const host = service as Partial<HostToolsLike> | undefined
  if (typeof host?.execute !== 'function') return undefined
  return {
    async call(name, input) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(new Error('工具调用超时')), TOOL_CALL_TIMEOUT_MS)
      try {
        const batch = await host.execute!({
          calls: [{
            type: 'tool-call',
            id: `workbench-${randomUUID()}`,
            name,
            arguments: JSON.stringify(input ?? {}),
          }],
          signal: controller.signal,
        })
        const settled = batch.results[0]?.result
        if (settled === undefined) throw new Error(`工具 ${name} 没有返回结果`)
        if (settled.isError === true) {
          // 失败结果有时只有 content（一句人话），没有 error 结构；两种都要翻出来，
          // 否则记录里只剩「调用失败」，排查时无从下手。
          const said = blocksText(settled.content).trim()
          throw new Error(settled.error?.reason ?? settled.error?.name ?? (said === '' ? `工具 ${name} 调用失败` : said))
        }
        return settled.value !== undefined ? settled.value : settled.content
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

/**
 * 把端口收成 `TaskConnector.ports` 的形状。
 *
 * 宿主服务是**惰性**读的：`subprocess` / `tools` / `llm` / `workbench` 都可能比本插件
 * 晚挂载，注册时取一次会把它们永久记成 undefined，而这个连接器的动作正是靠它们干活的。
 * @param ctx - Host 上下文。
 * @param log - 一句日志出口。
 * @returns 端口袋子（属性是 getter）。
 */
export function createDshPorts(
  ctx: ServiceLookup,
  log: (line: string) => void,
  runs?: RunLedger,
  options: { readonly hidden?: () => boolean; readonly workspace?: () => string | undefined } = {},
): DshPorts {
  const ports: Record<string, unknown> = {
    sessions: createDshSessionPort(ctx, log, runs, options),
    fetch: globalThis.fetch.bind(globalThis),
  }
  const lazy = (name: string, read: () => unknown): void => {
    Object.defineProperty(ports, name, { enumerable: true, get: read })
  }
  lazy('subprocess', () => subprocessPortOf(ctx.get('subprocess')))
  lazy('tools', () => toolsPortOf(ctx.get('tools')))
  lazy('llm', () => ctx.get('llm'))
  lazy('sessionQuery', () => ctx.get('sessionQuery'))
  lazy('workbench', () => ctx.get('workbench'))
  // 台账是同步的：动作拿到它就立刻能记一行，不必再等一个异步服务。
  if (runs !== undefined) ports.runs = runs
  return ports as DshPorts
}

/** 一个动作的失败结果。 */
export function failure(message: string, kind: FailureKind = 'transient'): ActionOutcome {
  return { ok: false, message, failure: kind }
}

/** 一个抛出物作为一句话。 */
export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 连接器类型的一次性别名，减少各动作文件的 import 噪声。 */
export type { ActionSpecLike, TaskConnector }
