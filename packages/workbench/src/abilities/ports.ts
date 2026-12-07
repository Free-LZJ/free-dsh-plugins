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
import { homedir } from 'node:os'
import type { RunLedger } from '../runs/ledger.ts'
import type { RunPatch } from '../runs/types.ts'
import { blocksText, type SessionSurfaceEventLike } from '../workbench/session-message.ts'
import { createSessionOps, type ControllerAgentLike, type SessionProbe, type SessionSignals } from '../workbench/session-ops.ts'
import type { ActionOutcome, ActionSpecLike, FailureKind, SessionPort, TaskConnector, TaskContext } from '@free-lzj/dsh-decision'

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

/**
 * 一次模型调用的归属。
 *
 * 只有调用点知道「这一下是谁让它调的」——端口层拿不到任务上下文，所以归属必须由
 * 调用方随调用一起给出；没给时不算错，只是那一行会落在「工作台直接发起」里。
 */
export interface LlmCallMeta {
  /** 发起方；缺省按连接器算。 */
  readonly source?: string
  /** 用途（例如 `mail-classify`），也用作缺省标题。 */
  readonly purpose?: string
  /** 覆盖行标题。 */
  readonly title?: string
  /** 归属任务。 */
  readonly taskId?: string
  /** 所属的图（事件流/子工作流）。 */
  readonly flowId?: string
  /** 图上的节点。 */
  readonly nodeId?: string
  /** 命中的规则。 */
  readonly ruleId?: string
}

/** LLM 端口：宿主 `ctx.llm` 的实际形状（`prepareCall → stream` 的 text-delta）。 */
export interface LlmLike {
  /**
   * 准备一次调用。
   * @param route - 路由对象（`{ provider, model }` 等）。
   * @param signal - 取消信号。
   * @param controls - 宿主回调。
   * @param meta - 归属；给了才记账（包装层据此写执行体台账）。
   */
  prepareCall(
    route: unknown,
    signal: AbortSignal,
    controls: (current: unknown) => unknown,
    meta?: LlmCallMeta,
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
  /** 工作台专属工作区：动作没写工作目录时用它，派单这类工作台自己分配的活就落在这里。 */
  readonly defaultWorkspace?: () => string | undefined
  readonly [key: string]: unknown
}

/** 动作实现里取端口：`portsOf(context).sessions`。 */
export function portsOf(context: TaskContext): DshPorts {
  return context.ports as unknown as DshPorts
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
  agent(sessionId: string): Promise<ControllerAgentLike | undefined>
  /**
   * 看一眼这个会话干完没有。**不阻塞**：到期扫描每隔几秒就问一遍所有在等的任务。
   * @param sessionId - 宿主会话 id。
   * @param since - 这条等待是什么时候开始的（ISO）；只看这之后发生的停止。
   * @returns 探视结果。
   */
  probe(sessionId: string, since?: string): Promise<SessionProbe>
  /** 记一条会话事件（`session/event`）；工作台在宿主事件里调它。 */
  observe(sessionId: string, type: string | undefined, data: unknown): void
}

/**
 * 造会话端口：连接器动作的那一份。
 *
 * 实现只有一份（`session-ops`），这里只标来源：连接器派出去的会话在执行体里记成
 * `session`。工具侧的 `open_session` 走 `workbench/session-port.ts`，来源是
 * `open_session`。两边共用同一份实现，差别只有两处：账上的出处标签，以及隐藏
 * 的默认值——派单会话默认藏（它的家在执行体页），agent 替人开的会话默认露。
 * @param ctx - Host 上下文；服务在调用时取，可能比本插件晚挂载。
 * @param log - 一句日志出口。
 * @param runs - 执行体台账。
 * @param options - 隐藏策略与工作台专属工作区根。
 * @returns 会话端口。
 */
export function createDshSessionPort(
  ctx: ServiceLookup,
  log: (line: string) => void,
  runs?: RunLedger,
  options: {
    readonly hidden?: () => boolean
    readonly workspace?: () => string | undefined
    /** 会话事件信号表：与工具侧共用同一张，停止信号才不会各记各的。 */
    readonly signals?: SessionSignals
  } = {},
): DshSessionPort {
  const ops = createSessionOps({
    ctx,
    log,
    ...(runs === undefined ? {} : { runs }),
    options: {
      ...(options.hidden === undefined ? {} : { hidden: options.hidden }),
      ...(options.workspace === undefined ? {} : { workspace: options.workspace }),
      ...(options.signals === undefined ? {} : { signals: options.signals }),
      origin: { source: 'session' },
    },
  })
  return {
    // 内核契约只要 id；工作区与隐藏状态是工作台自己的事，不外泄。
    createSession: async (request) => ({ sessionId: (await ops.createSession(request)).sessionId }),
    attachSession: (cwd, sessionId) => ops.attachSession(cwd, sessionId),
    rename: (sessionId, title) => ops.rename(sessionId, title),
    setPermission: (sessionId, preset) => ops.setPermission(sessionId, preset),
    followup: (sessionId, text, source) => ops.followup(sessionId, text, source),
    knows: (sessionId) => ops.knows(sessionId),
    agent: (sessionId) => ops.agent(sessionId),
    probe: (sessionId, since) => ops.probe(sessionId, since),
    observe: (sessionId, type, data) => ops.observe(sessionId, type, data),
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
  options: {
    readonly hidden?: () => boolean
    readonly workspace?: () => string | undefined
    /** 会话事件信号表：与工具侧共用同一张，停止信号才不会各记各的。 */
    readonly signals?: SessionSignals
  } = {},
): DshPorts {
  const ports: Record<string, unknown> = {
    sessions: createDshSessionPort(ctx, log, runs, options),
    fetch: globalThis.fetch.bind(globalThis),
    ...(options.workspace === undefined ? {} : { defaultWorkspace: options.workspace }),
  }
  const lazy = (name: string, read: () => unknown): void => {
    Object.defineProperty(ports, name, { enumerable: true, get: read })
  }
  lazy('subprocess', () => subprocessPortOf(ctx.get('subprocess')))
  lazy('tools', () => toolsPortOf(ctx.get('tools')))
  lazy('llm', () => llmPortOf(ctx.get('llm'), runs))
  lazy('sessionQuery', () => ctx.get('sessionQuery'))
  lazy('workbench', () => ctx.get('workbench'))
  // 台账是同步的：动作拿到它就立刻能记一行，不必再等一个异步服务。
  if (runs !== undefined) ports.runs = runs
  return ports as DshPorts
}

/** 从路由对象里取模型名；形状不对时不给，别在标题里写 `undefined`。 */
function modelOf(route: unknown): string | undefined {
  if (typeof route !== 'object' || route === null) return undefined
  const model = (route as Record<string, unknown>)['model']
  return typeof model === 'string' && model !== '' ? model : undefined
}

/**
 * 把一次模型调用的收尾落进台账：正常读完算 done，抛错算 failed。
 *
 * 消耗方中途 `break` 也会走到收尾（生成器的 finally 语义），否则那一行会永远停在
 * running——这正是执行体页面最容易骗人的状态。
 */
function settleStream(
  inner: AsyncIterable<{ readonly type?: string; readonly text?: string }>,
  settle: (patch: RunPatch) => void,
  options: { readonly detailFromStream: boolean },
): AsyncIterable<{ readonly type?: string; readonly text?: string }> {
  return (async function* () {
    let text = ''
    let settled = false
    const finish = (patch: RunPatch): void => {
      if (settled) return
      settled = true
      settle(patch)
    }
    try {
      for await (const chunk of inner) {
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
        yield chunk
      }
      finish(donePatch(text, '模型没有返回文本'))
    } catch (error: unknown) {
      finish({ state: 'failed', failure: `调用模型失败：${describe(error)}` })
      throw error
    } finally {
      // 中途 break：调用确实发生了，但没读到底，按完成收口并说明。
      finish(donePatch(text, '调用方提前结束了读取'))
    }

    /**
     * 行上已有用途（`detail`）时就不该拿返回文本盖掉它——一行是「干什么活」，
     * 不是模型说了什么。没给用途时才用返回文本补一句，聊胜于无。
     */
    function donePatch(seen: string, empty: string): RunPatch {
      if (!options.detailFromStream) return { state: 'done' }
      return { state: 'done', detail: seen.trim() === '' ? empty : seen.trim().slice(0, 200) }
    }
  })()
}

/**
 * 把宿主的 `llm` 包成「会记账」的端口。
 *
 * 连接器（邮件分类这类）直接调模型时不会自己写执行体台账；包装层在调用方给出
 * `meta`（taskId/nodeId 等归属）时替它记一行，并把流结束/失败落定。没给 `meta`
 * 的调用原样透传——工作台自己的 `llm` 动作走 `ports.runs` 自记账，不能被记两遍。
 * @param service - 宿主的 `ctx.llm`。
 * @param runs - 执行体台账；没有台账时退化成原样透传。
 * @returns 端口；宿主没挂模型服务时给 undefined，由动作层说「未挂载」。
 */
export function llmPortOf(service: unknown, runs?: RunLedger): LlmLike | undefined {
  if (typeof service !== 'object' || service === null) return undefined
  if (typeof (service as { prepareCall?: unknown }).prepareCall !== 'function') return undefined
  const real = service as LlmLike
  return {
    prepareCall: async (route, signal, controls, meta) => {
      if (meta === undefined || runs === undefined) return real.prepareCall(route, signal, controls)
      const model = modelOf(route)
      const entry = runs.record({
        kind: 'llm',
        title: meta.title ?? meta.purpose ?? model ?? '模型调用',
        ...(model === undefined ? {} : { model }),
        ...(meta.purpose === undefined ? {} : { detail: meta.purpose }),
        origin: {
          source: meta.source ?? 'connector',
          ...(meta.taskId === undefined ? {} : { taskId: meta.taskId }),
          ...(meta.flowId === undefined ? {} : { flowId: meta.flowId }),
          ...(meta.nodeId === undefined ? {} : { nodeId: meta.nodeId }),
          ...(meta.ruleId === undefined ? {} : { ruleId: meta.ruleId }),
        },
      })
      let call: Awaited<ReturnType<LlmLike['prepareCall']>>
      try {
        call = await real.prepareCall(route, signal, controls)
      } catch (error: unknown) {
        // 连准备都没过（路由无效、适配器未注册）：这一行也要在，否则只有日志里有。
        runs.settle(entry.id, { state: 'failed', failure: `调用模型失败：${describe(error)}` })
        throw error
      }
      const settle = (patch: RunPatch): void => { runs.settle(entry.id, patch) }
      return {
        config: call.config,
        stream: (input) =>
          settleStream(call.stream(input), settle, { detailFromStream: meta.purpose === undefined }),
      }
    },
  }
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