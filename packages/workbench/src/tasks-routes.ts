/**
 * 任务路由：看板读写那一条链的唯一 HTTP 面。
 *
 * 与旧看板路由的区别是**它只认任务**：没有 ingest、没有派单、没有执行器。任务从哪
 * 来由连接器 `emit` 决定，任务做什么由规则决定——这里只负责「读一份快照」和
 * 「撤销/承认/批准一条建议」。
 *
 * 守卫沿用工作台自己的：读要同源，写还要 `x-dsh-workbench: 1` 与 JSON 类型。
 *
 * @module @free-lzj/dsh-workbench/tasks-routes
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
// Type-only: the `ctx.webServer` service merge these routes register on.
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { TaskConnectorInfo } from './protocol.ts'
import { HEARTBEAT_MS, isMutationRequest, isSameOrigin, readJsonBody, respond } from './routes.ts'
import { WORKBENCH_ACTION_PATH, WORKBENCH_EVENTS_PATH, WORKBENCH_STATE_PATH } from './paths.ts'

/** 这些路由从引擎与宿主拿到的全部东西。 */
export interface TasksRouteHost {
  /** 读：任务、连接器、版本。 */
  readonly view: () => {
    readonly tasks: readonly unknown[]
    readonly connectors: readonly TaskConnectorInfo[]
    readonly revision: number
  }
  /**
   * 任务引擎一动就叫一声（落了一步、改了状态）。
   *
   * 页面靠它把五秒一次的重读提前到「事情发生的那一刻」，一行都不推——
   * 推的是信号，内容是那一次读的事。
   */
  readonly subscribe: (listener: () => void) => () => void
  /** 记下「这个任务我看过了」：它仍是待一看的一轮，只是不再算新。 */
  readonly markSeen: (taskId: string) => Promise<{ readonly ok: boolean; readonly message?: string }>
  /** 把这条任务推到某个时刻再看。 */
  readonly snooze: (taskId: string, until: string) => Promise<{ readonly ok: boolean; readonly message?: string }>
  /** 收起这条任务（人工结束它这一轮）。 */
  readonly close: (taskId: string, reason?: string) => Promise<{ readonly ok: boolean; readonly message?: string }>
  /** 把收起的任务放回板上。 */
  readonly reopen: (taskId: string) => Promise<{ readonly ok: boolean; readonly message?: string }>
  /** 取消还在途的一轮（取消延后动作、逆序回滚，然后记为「人取消」）。 */
  readonly cancel: (taskId: string) => Promise<{ readonly ok: boolean; readonly message?: string }>
  /** 重跑一条失败的任务。 */
  readonly retry: (taskId: string) => Promise<{ readonly ok: boolean; readonly message?: string }>
  /** 批准一条排队中的建议。 */
  readonly applyDeferred: (deferredId: string) => Promise<{ readonly ok: boolean; readonly message: string }>
  /** 打开或关掉一个连接器的规则参与（不卸载插件）。 */
  readonly setConnector: (id: string, enabled: boolean) => Promise<{ readonly ok: boolean; readonly message?: string }>
}

/**
 * 挂载两个路由。
 * @param ctx - Host 上下文。
 * @param host - 引擎与宿主状态。
 */
export function registerTasksRoutes(ctx: Context, host: TasksRouteHost): void {
  ctx.inject(['webServer'], (inner) => {
    const register = (
      path: string,
      handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
      label: string,
    ): void => {
      inner.effect(() => inner.webServer.register({ kind: 'exact', path, handler }), label)
    }

    /** 包一层：同源校验 + 异常折成一句话。 */
    const guard = (
      handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
      what: string,
    ): ((req: IncomingMessage, res: ServerResponse) => Promise<void>) => {
      return async (req, res) => {
        if (!isSameOrigin(req)) {
          respond(res, 403, { error: 'cross-origin request refused' })
          return
        }
        try {
          await handler(req, res)
        } catch (error: unknown) {
          ctx.logger.warn(`tasks: ${what} failed: ${error instanceof Error ? error.message : String(error)}`)
          if (res.headersSent) {
            res.destroy()
            return
          }
          respond(res, 500, { error: `${what} failed` })
        }
      }
    }

    /** 写路由：POST + 页面头。 */
    const guardMutation = (
      handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
      what: string,
    ): ((req: IncomingMessage, res: ServerResponse) => Promise<void>) => {
      return guard(async (req, res) => {
        if (req.method !== 'POST') {
          res.setHeader('allow', 'POST')
          respond(res, 405, { error: 'method not allowed' })
          return
        }
        if (!isMutationRequest(req)) {
          respond(res, 403, { error: 'a mutating request needs x-dsh-workbench: 1 and a JSON content type' })
          return
        }
        await handler(req, res)
      }, what)
    }

    register(WORKBENCH_STATE_PATH, guard((req, res) => {
      if (req.method !== undefined && req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('allow', 'GET')
        respond(res, 405, { error: 'method not allowed' })
        return
      }
      const view = host.view()
      const since = queryOf(req).get('since')
      // 结构没变：只回一个短回答，页面不必重画。
      if (since !== null && since === String(view.revision)) {
        respond(res, 200, { unchanged: true, revision: view.revision })
        return
      }
      respond(res, 200, {
        tasks: view.tasks,
        connectors: view.connectors,
        revision: view.revision,
      })
    }, 'reading tasks'), 'workbench.tasks-state-route')

    // 执行中的推送：任务走到哪一步，引擎就 bump 一次，这里压成一条信号。
    // 与 /state 的分工和规则页一样——推信号，读内容，筛什么由那一次读决定。
    register(WORKBENCH_EVENTS_PATH, guard((req, res) => {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      res.write(': board stream\n\n')
      // 一步之内会连着 bump 好几次；并成一次，页面不必为每一跳重画一遍看板。
      let pending: ReturnType<typeof setTimeout> | undefined
      const flush = (): void => {
        pending = undefined
        if (!res.writableEnded) res.write('event: tasks\ndata: {}\n\n')
      }
      const unsubscribe = host.subscribe(() => {
        if (pending !== undefined) return
        pending = setTimeout(flush, 200)
        pending.unref?.()
      })
      const heartbeat = setInterval(() => {
        if (!res.writableEnded) res.write(': ping\n\n')
      }, HEARTBEAT_MS)
      heartbeat.unref?.()
      const finish = (): void => {
        clearInterval(heartbeat)
        if (pending !== undefined) clearTimeout(pending)
        unsubscribe()
      }
      req.on('close', finish)
      res.on('close', finish)
    }, 'streaming board changes'), 'workbench.tasks-events-route')

    register(WORKBENCH_ACTION_PATH, guardMutation(async (req, res) => {
      const body = await readJsonBody(req)
      if (!body.ok) {
        respond(res, body.status, { error: body.error })
        return
      }
      const value = (body.value ?? {}) as Record<string, unknown>
      const action = value['action']
      const taskId = typeof value['taskId'] === 'string' ? value['taskId'] : undefined
      const result = await runAction(host, action, taskId, value)
      respond(res, result.ok ? 200 : 400, result)
    }, 'running a task action'), 'workbench.tasks-action-route')
  })
}

/** 一个动作的结果。 */
interface ActionResult {
  readonly ok: boolean
  readonly message?: string
}

/**
 * 跑一个任务动作。
 *
 * 动作分两族：**处理**（看过 / 推迟 / 收起 / 放回 / 取消）改的是人这一轴，**重跑**
 * 改的是执行那一轴。名字用连字符，与请求体里的 action 一字不差。
 * @param host - 引擎与宿主状态。
 * @param action - `mark-seen` / `snooze` / `close` / `reopen` / `cancel` / `retry` / `apply` / `toggle-connector`。
 * @param taskId - 目标任务。
 * @param body - 原始请求体（`snooze` / `close` / `apply` / `toggle-connector` 要额外字段）。
 * @returns 结果。
 */
async function runAction(
  host: TasksRouteHost,
  action: unknown,
  taskId: string | undefined,
  body: Readonly<Record<string, unknown>>,
): Promise<ActionResult> {
  if (action === 'mark-seen') {
    if (taskId === undefined) return { ok: false, message: 'mark-seen needs a taskId' }
    return await host.markSeen(taskId)
  }
  if (action === 'snooze') {
    if (taskId === undefined) return { ok: false, message: 'snooze needs a taskId' }
    const until = typeof body['until'] === 'string' ? body['until'] : undefined
    if (until === undefined) return { ok: false, message: 'snooze needs an until timestamp' }
    return await host.snooze(taskId, until)
  }
  if (action === 'close') {
    if (taskId === undefined) return { ok: false, message: 'close needs a taskId' }
    const reason = typeof body['reason'] === 'string' ? body['reason'] : undefined
    return await host.close(taskId, reason)
  }
  if (action === 'reopen') {
    if (taskId === undefined) return { ok: false, message: 'reopen needs a taskId' }
    return await host.reopen(taskId)
  }
  if (action === 'cancel') {
    if (taskId === undefined) return { ok: false, message: 'cancel needs a taskId' }
    return await host.cancel(taskId)
  }
  if (action === 'retry') {
    if (taskId === undefined) return { ok: false, message: 'retry needs a taskId' }
    return await host.retry(taskId)
  }
  if (action === 'apply') {
    const deferredId = typeof body['deferredId'] === 'string' ? body['deferredId'] : undefined
    if (deferredId === undefined) return { ok: false, message: 'apply needs a deferredId' }
    return await host.applyDeferred(deferredId)
  }
  if (action === 'toggle-connector') {
    const connectorId = typeof body['connectorId'] === 'string' ? body['connectorId'] : undefined
    if (connectorId === undefined) return { ok: false, message: 'toggle-connector needs a connectorId' }
    return await host.setConnector(connectorId, body['enabled'] !== false)
  }
  return { ok: false, message: `unknown action "${String(action)}"` }
}

/** 解析查询串（不信任请求行）。 */
function queryOf(req: IncomingMessage): URLSearchParams {
  try {
    return new URL(req.url ?? '/', 'http://localhost').searchParams
  } catch {
    return new URLSearchParams()
  }
}
