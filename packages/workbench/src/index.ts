/**
 * Workbench for DSH — Host half.
 *
 * This is the wiring. It owns the long-lived things a home surface needs — the
 * `ctx.workbench` service other plugins talk to, the set of notification channels,
 * and the routes an open workbench polls and streams — and hands the rest to
 * modules that do not know about each other.
 *
 * The file is one of the workbench's extension points: a companion plugin that
 * registers another notification channel plugs into
 * `ctx.get('workbench').channels` the same way this file's own channels do, and
 * never edits this file.
 *
 * It deliberately does **not** enumerate the profile's plugins. The home list is
 * the workbench's own panels, and a panel exists only when its plugin declares
 * one through the workbench contract — so the list is the browser's to render from
 * the descriptors it was handed, and this half keeps two id lists about it.
 *
 * @module @free-lzj/dsh-workbench
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import Schema from '@deepseek-ai/schemastery'
import type { Context } from '@deepseek-ai/cordis'
// Type-only: the Loader's `loader/volatile-update` event merge.
import type {} from '@deepseek-ai/cordis-plugin-loader'
// Type-only: the `ctx.webServer` service merge the routes register on.
import type {} from '@deepseek-ai/dsh-host-webserver'
import { TaskEngine } from '@free-lzj/dsh-decision'
import { createDshConnector } from './abilities/connector.ts'
import { activateDesktopWindow } from './activate-window.ts'
import { customWaitProbe } from './abilities/custom/index.ts'
import { createDshPorts, type DshSessionPort } from './abilities/ports.ts'
import { registerRoutes as registerAbilitiesRoutes } from './abilities/routes.ts'
import { HANDED_TO_PAGE, registerBuiltinChannels } from './builtin-channels.ts'
import { LEGACY_STATE_DIR, migrateStateDir, type StateMigrationReport } from './state-migrate.ts'
import { STATE_DIR } from './store.ts'
import { WorkbenchHost } from './workbench-host.ts'
import { BUILTIN_CHANNELS, type WorkbenchLayout, type RunningSession } from './protocol.ts'
import { registerRoutes, type RouteHost } from './routes.ts'
import { registerTasksRoutes } from './tasks-routes.ts'
import { watchTaskFailures } from './task-failures.ts'
import { registerRulesRoutes, rulesHome } from './rules/index.ts'
import { registerAgentTools } from './tools.ts'
import {
  canReportActivity, runningSessionsOf, titleOfSession,
  type HarnessAgentsLike, type SessionRecordLike, type SessionTitleReaderLike,
} from './workbench/harness-session.ts'
import { createWorkbenchSessionPort } from './workbench/session-port.ts'
import { createSessionSignals, type SessionSignals } from './workbench/session-ops.ts'
import { RunLedger } from './runs/ledger.ts'
import { RUNS_LIMIT } from './runs/types.ts'

export { activateDesktopWindow, childEnvironment, PROTOCOL_REGISTRY_KEY, PROTOCOL_URL } from './activate-window.ts'
export type { ActivateAnswer, ActivateDeps, ActivateReason } from './activate-window.ts'
export { WorkbenchHost } from './workbench-host.ts'
export type { WorkbenchEvent, WorkbenchHostOptions } from './workbench-host.ts'
export { ChannelRegistry } from './channels.ts'
export type { DispatchResult, NoticeDelivery, NotificationChannel } from './channels.ts'
export { PresenceGate, registerBuiltinChannels } from './builtin-channels.ts'
export type { BuiltinChannelWiring, PageSurfaces } from './builtin-channels.ts'
export { registerRulesRoutes, rulesHome } from './rules/index.ts'
export type { RulesEngine, RulesRouteHost } from './rules/index.ts'
export * from './paths.ts'
export * from './protocol.ts'
export { STATE_DIR }
export type { WorkbenchPrefs } from './store.ts'
export { LEGACY_STATE_DIR, migrateStateDir, STATE_MIGRATION_MARKER } from './state-migrate.ts'
export type { StateMigrationReport } from './state-migrate.ts'
export { createWorkbenchSessionPort } from './workbench/session-port.ts'
export type { WorkbenchSessionPort } from './workbench/session-port.ts'

// Type-only: the `ctx.workbench` service every adopting plugin injects.
declare module '@deepseek-ai/cordis' {
  interface Context {
    /**
     * The workbench Host service. One kind of plugin meets here: an adopting
     * panel declares itself in its browser half, every plugin may notify.
     */
    workbench: WorkbenchHost
  }
}

/** Channel ids accepted by the configuration, in the settings row's order. */
const CHANNEL_IDS = [...BUILTIN_CHANNELS]

/** Connector ids accepted by the configuration, in the board's list order. */

/** Configuration as written by a user, before the schema resolves defaults. */
type ConfigInput = {
  channels?: string[]
  layout?: WorkbenchLayout
  runsWorkspace?: string
  hideWorkbenchSessions?: boolean
  hideAgentSessions?: boolean
}

/**
 * Live workbench configuration, resolved by the Loader row.
 *
 * 只有**外观**留在这里。看板用哪些连接器、跑什么动作，由注册上来的连接器自己决定
 * （`ctx.workbench.tasks`），不再是工作台的一行配置——一枚开关管不到别人包里的实现。
 */
export interface Config {
  /** Notification channels the dispatcher runs, in selection order. */
  channels: string[]
  /** View the home list opens with. */
  layout: WorkbenchLayout
  /**
   * Workspace the workbench assigns itself: dispatch, mail routing and the like.
   *
   * Sessions an agent opens in a directory of its own belong to that directory's
   * workspace, not here. Empty means <home>/workbench.
   */
  runsWorkspace: string
  /**
   * Whether sessions the workbench dispatched stay out of the sidebar.
   *
   * On by default: they are visible in the workbench's own execution page, which is
   * where dispatch belongs. Turning it off puts them back in the sidebar list.
   * Only the sessions the workbench assigns itself (dispatch, mail routing) obey
   * this switch; a session an agent opens for the user is governed separately by
   * {@link Config.hideAgentSessions}.
   */
  hideWorkbenchSessions: boolean
  /**
   * Whether a session an agent opened through the `open_session` tool stays hidden.
   *
   * Off by default, unlike dispatched sessions: an agent opening a session for the
   * user is an answer to what the user asked for, so it belongs in the sidebar where
   * the user can find it. Execution rows are recorded either way.
   */
  hideAgentSessions: boolean
}

export const Config = Schema.object({
  // Channel ids come from the registry, including channels registered by other
  // plugins after this package mounts, so the schema must not enumerate them.
  channels: Schema.array(Schema.string())
    .default([...CHANNEL_IDS])
    .description('Notification channels the workbench delivers through.'),
  layout: Schema.union(['grid', 'list', 'compact'] as const)
    .default('grid')
    .description('View the home list opens with.'),
  runsWorkspace: Schema.string()
    .default('')
    .description('Workspace for sessions the workbench assigns itself (dispatch, mail routing); empty means <DSH_HOME>/workbench. Sessions opened in their own directory attach to that directory instead.'),
  hideWorkbenchSessions: Schema.boolean()
    .default(true)
    .description('Keep sessions the workbench dispatched (dispatch, mail routing) out of the sidebar session list.'),
  hideAgentSessions: Schema.boolean()
    .default(false)
    .description('Keep sessions an agent opened through open_session out of the sidebar session list. Off by default: the user asked for that session.'),
}) as Schema<ConfigInput, Config>

/**
 * Mount the workbench.
 * @param ctx - the Host plugin context.
 * @param config - the Loader row configuration, live for its whole lifetime.
 */
export function apply(ctx: Context, config: Config): void {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  // 先搬家再读盘：规则引擎、执行体台账、宿主一构造就去打开自己那份文件，晚一步就会
  // 先读到空状态。旧目录（dsh-console）只复制不删，规则文件里的旧事件名同时改掉。
  const migration = migrateStateDir(home)
  if (migration !== undefined) noteStateMigration(ctx, migration)
  /**
   * 规则引擎：事件流、任务链、任务记录与撤销都归工作台持有。
   *
   * 它是库而不是插件的一半——没有连接器时它安静地什么都不做，`ctx.workbench.tasks`
   * 仍然在，连接器（邮件…）把自己的触发器、词表与动作注册进来。**只有这一个实例**：连接器
   * 优先用它，这是「规则文件只有一份状态」的实现方式。
   */
  const decision = new TaskEngine({
    home: rulesHome(home),
    log: (line) => { ctx.logger.info(line) },
    warn: (line) => { ctx.logger.warn(line) },
  })
  // 记下这一句，好在它落定之后再挂「失败喊一声」——基线要在历史任务读进来之后才准。
  const started = decision.start()
  ctx.effect(() => () => { decision.stop() }, 'workbench: stop the rule engine')
  /**
   * 执行体台账：工作台起的会话与模型调用各记一行。
   *
   * 文件跟工作台其它状态放在一起（$DSH_HOME/dsh-workbench/runs.json），因为它描述的是
   * 「这个工作台干了什么」，而不是某个会话自己的事。
   */
  const runs = new RunLedger({
    home,
    limit: RUNS_LIMIT,
    warn: (line) => { ctx.logger.warn(line) },
  })
  ctx.effect(() => () => { void runs.flush() }, 'workbench: flush the run ledger')
  const host = new WorkbenchHost(ctx, {
    homeDir: home,
    channels: () => config.channels,
    layout: () => config.layout,
    runningSessions: async () => await readRunningSessions(ctx),
    tasks: decision,
  })

  /**
   * The consequences a *page* performs: the Web Notification and the tone exist
   * only in the browser. This half reports them as handed over — the page asks
   * for the enabled channels and performs them itself, and the presence gate has
   * already established that a page is there to do it.
   */
  registerBuiltinChannels(host.channels, { gate: host.presence, pages: HANDED_TO_PAGE })

  // 看板的真相是任务链：连接器通过 `ctx.workbench.tasks` 把事件喂进来，规则与编排在
  // 引擎里。装配只做两件事——把会话能力挂给工具，把任务读写给页面。
  host.attachRuns(runs)
  // 会话「怎么结束的」只记一份：工具侧与连接器侧共用，停止信号才不会各记各的。
  // 它只在内存里——重启后旧任务无从判断（宁可继续等，也别把「不知道」当「跑完了」）。
  const sessionSignals: SessionSignals = createSessionSignals()
  const hiddenWorkbenchSessions = (): boolean => config.hideWorkbenchSessions !== false
  // agent 用 open_session 建会话是「人让它开的」，默认就该在侧边栏里看得见；
  // 派单/邮件路由那种「工作台自己分配」的会话才默认藏起来。两者共用同一套端
  // 口，所以隐藏与否只能由各自的入口分别决定。
  const hiddenAgentSessions = (): boolean => config.hideAgentSessions === true
  /** 工作台自己分配的那些会话（派单、邮件路由）归这个专属工作区，空的 config 落到 <home>/workbench。 */
  const workbenchWorkspace = (): string => config.runsWorkspace.trim() === '' ? join(home, 'workbench') : config.runsWorkspace
  // open_session 指定了目录，会话就归那个目录的工作区——专属工作区只接工作台自己分配的活。
  host.attachSessions(createWorkbenchSessionPort(ctx, (line) => { ctx.logger.warn(line) }, runs, { hidden: hiddenAgentSessions, workspace: workbenchWorkspace, signals: sessionSignals }))

  /**
   * 执行体对账：台账只在建会话/投话/改名时写过状态，会话自己跑完不会回来落定。
   *
   * 每 15 秒问一次宿主「哪些会话还活着」：过期的 running 收成 done/stopped，隐藏集合
   * 里指向已消失会话的条目顺手清掉——否则侧边栏会为一个早就不存在的会话留个空洞。
   * `exists` 只在宿主提供会话表时才给：判不了「不在了」就退回按活会话判断，不猜。
   */
  const RUNS_RECONCILE_MS = 15_000
  let reconciling = false
  let activityWarned = false
  const reconcileRuns = async (): Promise<void> => {
    // 上一轮还没问完（宿主卡住时）就跳过：同一份台账不能并发改。
    if (reconciling) return
    reconciling = true
    try {
      await runs.ready()
      const agents = ctx.get('agents') as HarnessAgentsLike | undefined
      // 宿主不能报告「谁在跑」时 active 必须缺省：拿空集去对账会把这些行全判成结束。
      const active = canReportActivity(agents) ? new Set(runningSessionsOf(agents).map((run) => run.sessionId)) : undefined
      if (active === undefined && agents !== undefined && !activityWarned) {
        activityWarned = true
        ctx.logger.warn('workbench: 宿主的 agent 服务不报告活跃状态，执行体不会自动落定会话行（状态停在「进行中」）')
      }
      const table = ctx.get('sessions') as { get?(sessionId: string): unknown } | undefined
      const get = table?.get
      runs.reconcile({
        ...(active === undefined ? {} : { active }),
        ...(typeof get !== 'function' ? {} : { exists: (sessionId: string) => get.call(table, sessionId) !== undefined }),
      })
    } catch (error: unknown) {
      ctx.logger.warn(`workbench: 执行体对账失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      reconciling = false
    }
  }
  ctx.effect(() => {
    void reconcileRuns()
    const timer = setInterval(() => { void reconcileRuns() }, RUNS_RECONCILE_MS)
    timer.unref()
    return () => { clearInterval(timer) }
  }, 'workbench: settle finished runs')

  // 内置的 DSH 连接器：建会话 / 投递 / 通知 / 脚本 / MCP / HTTP / 大模型，外加三条会话能力。
  // 它与第三方连接器注册的是同一套接口（`ctx.workbench.tasks`），工作台核心不认识「DSH」
  // 这个词——内置只是「随工作台一起装进来」，不是特例。
  const lookup = { get: (name: string): unknown => ctx.get(name as never) }
  const log = (line: string): void => { ctx.logger.warn(line) }
  const ports = createDshPorts(lookup, log, runs, { hidden: hiddenWorkbenchSessions, workspace: workbenchWorkspace, signals: sessionSignals })
  // 会话日志是「它这一轮怎么结束的」的唯一权威记录：完成只能由会话自己报里程碑，
  // 而「被停止」必须从 `turn/end` 的 reason 里认出来——宿主只报 idle，分不清
  // 「跑完了」和「用户按了停止」。这两者正是任务卡片误判的来源。
  ctx.effect(() => {
    const events = ctx as unknown as {
      on(
        event: string,
        listener: (session: { readonly id?: string }, event: { readonly type?: string; readonly data?: unknown }) => void,
      ): () => void
    }
    const off = events.on('session/event', (session, event) => {
      const sessionId = session?.id
      if (typeof sessionId !== 'string' || sessionId === '') return
      ;(ports.sessions as DshSessionPort).observe(sessionId, event?.type, event?.data)
    })
    return () => { off() }
  }, 'workbench: remember how a session ends')
  ctx.effect(() => decision.register(createDshConnector(lookup, { log, ports, home })), 'workbench: the built-in DSH connector')
  // 等会话能不能醒，靠的是引擎级探针：它同时是连接器那侧「会话跑完了」与判活超时之间的桥梁。
  ctx.effect(() => decision.registerProbe(customWaitProbe(ports)), 'workbench: the built-in wait probe')
  // 能力目录的只读路由；页面（`AbilitiesPanel`）读的就是这条。
  registerAbilitiesRoutes(ctx, lookup.get)
  registerTasksRoutes(ctx, {
    view: () => {
      const state = decision.view()
      return { tasks: state.tasks, connectors: state.connectors, revision: state.revision }
    },
    // 引擎每走一步都会 bump：看板靠这条信号把「五秒后看到」变成「当场看到」。
    subscribe: (listener) => decision.subscribe(() => { listener() }),
    markSeen: async (taskId) => await decision.markSeen(taskId),
    snooze: async (taskId, until) => await decision.snooze(taskId, until),
    close: async (taskId, reason) => await decision.close(taskId, reason),
    reopen: async (taskId) => await decision.reopen(taskId),
    cancel: async (taskId) => await decision.cancel(taskId),
    retry: async (taskId) => await decision.retry(taskId),
    applyDeferred: async (deferredId) => await decision.applyDeferred(deferredId),
    setConnector: async (id, enabled) => await decision.setConnectorEnabled(id, enabled),
  })

  /**
   * 失败即停之后，一条链断了不会自己再动，得有人喊一声——否则只有人主动点开看板才
   * 知道会话没建起来。等引擎 `start()` 落定再挂：那一刻已经在失败的任务算旧账，记成
   * 基线不补发，免得每次开 DSH 都弹一遍。
   */
  let stopFailures: (() => void) | undefined
  // 插件可能在 start() 落定之前就被卸载（Loader 行改一次就重来）；那时不能再挂订阅。
  let disposed = false
  void started.then(() => {
    if (disposed) return
    stopFailures = watchTaskFailures({
      view: () => decision.view(),
      subscribe: listener => decision.subscribe(listener),
      notify: async notice => await host.notify(notice),
    })
  })
  ctx.effect(() => () => {
    disposed = true
    stopFailures?.()
  }, 'workbench: shout when a task fails')

  // The Loader row can be re-applied live; reflect the new view preference
  // without a restart.
  ctx.on('loader/volatile-update', () => {
    void host.applyConfig(config.layout).catch(() => undefined)
  })

  const routeHost: RouteHost = {
    workbench: host,
    state: () => host.state(),
    setChannels: async (channels) => {
      // 存进偏好而不是只改内存：配置行是「新装的默认值」，用户选过之后要活过重启。
      // Host 按注册表丢弃未知 id 并告警。
      await host.setChannels(channels)
    },
    setLayout: async (layout) => {
      await host.setLayout(layout)
    },
    setView: async (view) => {
      await host.setView(view)
    },
    // 激活是「试着办一下」而不是「必须办到」：非桌面端、协议未注册都只是原因，
    // 页面照常把自己那份降级做完，不该在这里抛错。
    activate: async () => {
      const answer = await activateDesktopWindow()
      // 点一次通知就一行：点击到底有没有走到宿主，是「点了没反应」唯一的现场线索。
      ctx.logger.info(`workbench: window activation ${answer.ok ? 'started' : `declined (${answer.reason ?? 'unknown'})`}`)
      return answer
    },
  }

  registerRoutes(ctx, routeHost)
  registerRulesRoutes(ctx, { engine: decision })

  // 工具注册表可能比本插件晚挂载（Loader 行的顺序由用户的 profile 决定），所以跟随它
  // 出现，而不是在 apply 时判断一次就放弃（`rules/design-patterns.md`）。
  ctx.inject(['tools'], (inner) => {
    inner.effect(() => registerAgentTools(inner, host), 'workbench: agent tools')
  })

  ctx.logger.info(`workbench: workbench mounted (channels: ${host.channels.list().map((channel) => channel.id).join(', ')})`)
}

/**
 * 把这次状态升级说清楚。
 *
 * 升级本身是静默的（用户没做错什么），但两件事必须留下痕迹：旧目录还留着，所以磁盘上
 * 会同时存在两份；跳过的文件意味着新目录里那份更新，别让人以为数据丢了。
 * @param ctx - Host 上下文。
 * @param report - 升级做了什么。
 */
function noteStateMigration(ctx: Context, report: StateMigrationReport): void {
  if (report.from !== undefined) {
    ctx.logger.info(
      `workbench: 状态已从 ${LEGACY_STATE_DIR} 搬到 ${STATE_DIR}`
      + `（${String(report.copied.length)} 个文件；旧目录保留，确认无误后可自行删除）`,
    )
  }
  if (report.skipped.length > 0) {
    ctx.logger.warn(
      `workbench: ${String(report.skipped.length)} 个文件在新目录里已存在，没有覆盖：${report.skipped.join(', ')}`,
    )
  }
  if (report.retriggered.length > 0) {
    ctx.logger.info(`workbench: ${String(report.retriggered.length)} 个规则文件里的事件名已改成 workbench:*`)
  }
}

/**
 * 现在有哪些会话在干活，以及它们叫什么。
 *
 * 从 **`agents`** 注册表读「正在跑」；**创建**会话走 `sessionController`
 * （2026-10-30 实测它在 Host 侧可用，`agents.createSession` 不存在）。
 * 标题来自 `sessions` 里那条会话的标题投影，取不到时退到首条用户消息；两者都没有时
 * 返回空串，页面把它显示成「未命名会话 · 短 id」，而不是一串 UUID。
 * 结构化声明而不是 import 宿主类型：那是**可选**依赖，没挂它的部署只是首页少一块。
 * @param ctx - Host 上下文。
 * @returns 正在运行的会话；读不到时给空数组。
 */
function readRunningSessions(ctx: Context): readonly RunningSession[] {
  const sessions = ctx.get('sessions') as { get?(id: string): SessionRecordLike | undefined } | undefined
  const titles = ctx.get('sessionTitle') as SessionTitleReaderLike | undefined
  return runningSessionsOf(ctx.get('agents') as HarnessAgentsLike | undefined)
    .map((agent) => {
      const session = sessions?.get?.(agent.sessionId)
      return {
        sessionId: agent.sessionId,
        title: titleOfSession(session, titles),
        ...(agent.cwd === undefined ? {} : { cwd: agent.cwd }),
      }
    })
}
