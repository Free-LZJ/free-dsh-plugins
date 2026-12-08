/**
 * 执行器：事件 → 一个任务 → 一条节点链。
 *
 * 这里是「分级漏斗」的落地，每一级内部都是首命中：
 *
 * ```
 * L0  emit      触发器按 priority 追问，第一个接手的定任务（不扇出）
 * L1  classify  可选；一次模型调用（标签集为空就整个跳过）
 * L2  rule      按 priority 首命中；`stopOnMatch: false` 时后续命中追加动作
 * L3  action    then 顺序执行，五分支由这里处理（关掉/试运行/建议/延迟/执行）
 * ```
 *
 * 三条硬约束：
 *
 * 1. **一个事件至多一个任务**。所以 `emit` 一旦有人接手就 `return`，不会继续问后面的
 *    触发器；同一件事重复到达由 `dedupeKey` 挡住。
 * 2. **一个任务只有一条链**。同一 `key` 的后续事件**追加**节点，不新建任务——看板上
 *    因此永远只有一张卡。
 * 3. **核心不认识任何领域**。规则、条件、动作、端口全部从连接器来；这里只有「顺序」
 *    「记账」「重试」「撤销」。
 *
 * @module @free-lzj/dsh-decision/task/runner
 */

import { randomUUID } from 'node:crypto'
import { executeFlow } from '../flow/execute.ts'
import type { DecisionConfigBase } from '../config.ts'
import { ruleMatches } from '../match.ts'
import type { ActionSpecLike, ConditionSpecLike } from '../registry.ts'
import type { Rule } from '../types.ts'
import type { Flow, FlowContext, FlowNodeSpec, FlowProgress, FlowResult, PendingWait, SuspendSpec } from '../flow/types.ts'
import type { FlowNodeRegistry } from '../flow/registry.ts'
import type { TaskConnector, WaitProbe, WaitVerdict } from './connector.ts'
import type { TaskContext } from './context.ts'
import type { DeferredRecord, DeferredStore } from './deferred.ts'
import type { EmitAck, TaskEvent, TaskTrigger, TriggerOutcome } from './event.ts'
import type { ActionNode, FailureKind, NodeOutcome } from './node.ts'

import type { MilestoneAck, MilestoneReport, NodePatch, Outcome, RunPhase, Task, TaskNodeRecord, Wait, WaitProgress, WaitStop, WaitingPhase } from './record.ts'
import { shortSessionId } from './short-id.ts'
import type { OwnedRegistry, TriggerRegistry } from './registry.ts'
import type { TaskStore } from './store.ts'

/** 一次任务的运行环境。 */
export interface RunnerDeps {
  readonly store: TaskStore
  readonly deferred: DeferredStore
  readonly triggers: TriggerRegistry
  readonly actions: OwnedRegistry<ActionNode<ActionSpecLike, TaskContext>>
  readonly connectors: ReadonlyMap<string, TaskConnector>
  /** 跨连接器的等待探针：谁的令牌谁认，与任务由哪个连接器触发无关。 */
  readonly probes?: ReadonlyMap<string, WaitProbe>
  /** 当前生效的规则（已按 priority 排序、已补 connector）。 */
  readonly rules: () => readonly Rule<ConditionSpecLike, ActionSpecLike>[]
  /** 当前生效的节点图；v1 规则文件时为空数组。 */
  readonly flows: () => readonly Flow[]
  /** 按触发器取事件流；没有就是 undefined。 */
  readonly eventFlowOf?: (triggerId: string) => Flow | undefined
  /** 按 id 取子工作流。 */
  readonly workflowOf?: (id: string) => Flow | undefined
  readonly nodes: FlowNodeRegistry
  readonly config: () => DecisionConfigBase
  readonly log: (line: string) => void
  readonly warn: (line: string) => void
  readonly now: () => Date
  /** 结构变了：推进版本并推给订阅者。 */
  readonly changed: () => void
  /** 已登记的撤销闭包，按任务 id 归堆。 */
  readonly undos: Map<string, (() => Promise<void>)[]>
}

/** 一次撤销的结果。 */
export interface UndoResult {
  readonly ok: boolean
  readonly message: string
}

/** 一次动作执行的结果；`wait` 表示派发成功但还没做完。 */
export interface ActionRun {
  readonly ok: boolean
  readonly detail: string
  readonly sessionId?: string
  /** 这一格产出的变量；图执行器把它写进 `vars`，后面的节点读得到。 */
  readonly output?: Readonly<Record<string, unknown>>
  readonly wait?: SuspendSpec
  /** 失败的性质：透传给图，让它知道该不该中止这一轮。 */
  readonly failure?: FailureKind
}

/** 唤醒一条挂起的任务。 */
export interface ResumeInput {
  /** 按任务唤醒；与 `token` 二选一。 */
  readonly taskId?: string
  /** 按唤醒令牌找人；不知道任务 id 的调用方用它（例如等待的探针）。 */
  readonly token?: string
  /** 唤醒载荷：合进挂起时留的 `resume`，一起交给节点。 */
  readonly payload?: Readonly<Record<string, unknown>>
  /** 谁唤醒的（`probe` / `human` / 工具名），只用于记录。 */
  readonly actor?: string
}

/**
 * 从等待令牌里取会话 id。
 *
 * 令牌形如 `session:<id>` 或 `session:<id>:<第几次>`；后者是同一会话推进多个节点时
 * 用来区分「这次在等哪一回」的，取 id 时要把尾巴切掉。
 * @param token - 等待令牌。
 * @returns 会话 id；不是会话等待时 `''`。
 */
function sessionOfToken(token: string): string {
  const prefix = 'session:'
  if (!token.startsWith(prefix)) return ''
  const rest = token.slice(prefix.length)
  const cut = rest.lastIndexOf(':')
  return cut === -1 ? rest : rest.slice(0, cut)
}

/** 等待续期的窗口：探针说还在跑，就把到期时间往后推这么久。 */
const WAIT_RENEW_MS = 60 * 60_000

/** 续期的绝对上限（从任务诞生算）：再能跑也不能无限等，到点照旧判失败。 */
const WAIT_CEILING_MS = 24 * 60 * 60_000

/**
 * 挂起态收尾：清掉「停在哪一格、在等什么」，就绪队列一起撤。
 *
 * 不清的话，任务已经 failed，看板还照着 `suspendedAt` 把它画成「等待中」。
 * @param progress - 判失败时的进度。
 * @returns 收干净的进度（其余字段原样保留）。
 */
function clearWait(progress: FlowProgress): FlowProgress {
  const { suspendedAt: _suspendedAt, pending: _pending, ...rest } = progress
  return { ...rest, ready: [] }
}

/**
 * 续期：把「在等什么」的到期时间往后推，连子工作流里停着的那一格一起推。
 *
 * 只推外层会留下两份说法：外层说「还有一小时」，子工作流里那一格还说「早就到期」。
 * 恢复时不读那一层、功能上无害，但看板与排查读的是同一条记录——两处不一致，人只能猜。
 * @param wait - 在等什么。
 * @param dueAt - 新的到期时间（ISO）。
 * @returns 换过到期时间的副本（子工作流那层递归处理）。
 */
function renewWait(wait: PendingWait, dueAt: string): PendingWait {
  const nested = wait.nested
  return {
    ...wait,
    dueAt,
    ...(nested === undefined ? {} : { nested: { ...nested, progress: renewProgress(nested.progress, dueAt) } }),
  }
}

/** {@link renewWait} 的进度一侧：没有挂起就原样返回。 */
function renewProgress(progress: FlowProgress, dueAt: string): FlowProgress {
  const pending = progress.pending
  return pending === undefined ? progress : { ...progress, pending: renewWait(pending, dueAt) }
}

/** 执行器。 */
export class TaskRunner {
  /** 同一 `dedupeKey` 正在扇出时，第二次 emit 等它，别建两个任务。 */
  private readonly inFlight = new Map<string, Promise<EmitAck>>()
  /** 在后台跑的链；`flush` 用。 */
  private readonly running = new Set<Promise<void>>()

  /** @param deps - 存储、注册表、规则与配置。 */
  /**
   * 分类结果缓存：同一任务、同一个问法只问一次模型。
   *
   * 键里必须带上标签集与提示词。一张 `switch` 上的每条 `classifier` 出边问的是
   * **不同的问题**（`labels` 不同，模型给的答案也就不同），只按 `task.id` 缓存会让
   * 第一条边的问题套住后面每一条：命中的答案不在后几条边的标签集里，整张图就恒落到
   * 兜底那条边——这正是「GitHub 通知被判成兜底」的成因。
   */
  private readonly classifications = new Map<string, Promise<{ readonly label: string; readonly confidence: number }>>()

  constructor(private readonly deps: RunnerDeps) {}

  /**
   * 发布一个事实：选出接手的触发器、建或取任务、在后台跑链。
   * @param event - 连接器发的事件。
   * @returns 谁接的、产出了哪个任务、谁没接。
   */
  async emit(event: TaskEvent): Promise<EmitAck> {
    const key = event.dedupeKey
    if (key !== undefined) {
      const running = this.inFlight.get(key)
      if (running !== undefined) return await running
      const existing = this.deps.store.byEventKey(key)
      if (existing !== undefined) {
        return {
          handled: true,
          taskId: existing.id,
          triggerId: existing.triggerId,
          duplicate: true,
          skipped: [{ triggerId: existing.triggerId, reason: 'duplicate' }],
        }
      }
    }
    const work = this.fanout(event)
    if (key === undefined) return await work
    this.inFlight.set(key, work)
    try {
      return await work
    } finally {
      this.inFlight.delete(key)
    }
  }

  /** 追问触发器，首个接手即停。 */
  private async fanout(event: TaskEvent): Promise<EmitAck> {
    const skipped: { triggerId: string; reason: string }[] = []
    const candidates = this.deps.triggers.candidates(event.type)
    if (candidates.length === 0) return { handled: false, skipped }
    for (const trigger of candidates) {
      const connector = this.deps.connectors.get(trigger.connector)
      if (connector === undefined) {
        skipped.push({ triggerId: trigger.id, reason: 'no-connector' })
        continue
      }
      if (trigger.match !== undefined && !trigger.match(event)) {
        skipped.push({ triggerId: trigger.id, reason: 'no-match' })
        continue
      }
      const outcome = await this.runTrigger(trigger, event)
      if (outcome.seed === undefined) {
        skipped.push({ triggerId: trigger.id, reason: outcome.ok ? 'declined' : 'error' })
        continue
      }
      const task = await this.ensureTask(trigger, event, outcome)
      const at = this.deps.now().toISOString()
      await this.deps.store.appendNode(task.id, {
        id: `node-${randomUUID()}`,
        kind: 'trigger',
        at,
        ok: true,
        detail: outcome.detail,
        data: { triggerId: trigger.id, eventType: event.type, source: event.source, ...(outcome.data ?? {}) },
      })
      // 触发器自己已经建好/指向了一个会话（`open_session` 工具就是这样）：链上补一格，
      // 让"工具发起的活"与"规则派出的活"在看板上一模一样。
      if (outcome.sessionId !== undefined) {
        await this.deps.store.appendNode(task.id, {
          id: `node-${randomUUID()}`,
          kind: 'session',
          at,
          ok: true,
          detail: `会话 ${shortSessionId(outcome.sessionId)}`,
          sessionId: outcome.sessionId,
          data: { scope: 'workspace', mode: 'followup', external: true },
        })
      }
      this.track(this.runChain(task.id))
      this.deps.changed()
      return { handled: true, taskId: task.id, triggerId: trigger.id, skipped }
    }
    return { handled: false, skipped }
  }

  /** 跑一个触发器；它不该抛，抛了也折成失败。 */
  private async runTrigger(trigger: TaskTrigger, event: TaskEvent): Promise<TriggerOutcome> {
    try {
      return await trigger.run(event, {
        event,
        ports: this.allPorts(),
        now: this.deps.now(),
        log: line => this.deps.warn(line),
      })
    } catch (error: unknown) {
      this.deps.warn(`触发器 ${trigger.id} 抛错：${describe(error)}`)
      return { status: 'halt', ok: false, detail: `触发器出错：${describe(error)}`, failure: 'config' }
    }
  }

  /** 建一个任务，或取同一 `key` 的既有任务（后续事件追加到同一条链）。 */
  private async ensureTask(trigger: TaskTrigger, event: TaskEvent, outcome: TriggerOutcome): Promise<Task> {
    const seed = outcome.seed as NonNullable<TriggerOutcome['seed']>
    const existing = this.deps.store.byKey(seed.key)
    if (existing !== undefined) return existing
    const at = this.deps.now().toISOString()
    return await this.deps.store.create({
      id: `task-${randomUUID()}`,
      connector: trigger.connector,
      triggerId: trigger.id,
      key: seed.key,
      ...(event.dedupeKey === undefined ? {} : { eventKey: event.dedupeKey }),
      title: seed.title,
      at,
      updatedAt: at,
      // 建出来只是占位：`runChain` 立刻接手，第一步就会把它推进到 running。
      phase: { phase: 'queued' },
      handling: { kind: 'unseen' },
      nodes: [],
      event,
      vars: seed.vars ?? {},
    })
  }

  /**
   * 跑完一个任务的链。
   *
   * 公共方法：延迟动作到期、建议被批准、重启后恢复都会重入这里。
   * @param taskId - 任务 id。
   */
  async runChain(taskId: string, signal?: Readonly<Record<string, unknown>>): Promise<void> {
    const task = this.deps.store.get(taskId)
    if (task === undefined) return
    const connector = this.deps.connectors.get(task.connector)
    if (connector === undefined) {
      const why = `触发它的连接器「${task.connector}」已经不在了`
      await this.finish(taskId, { kind: 'failed', failure: { kind: 'config', node: 'trigger', message: why } }, why)
      return
    }
    const config = this.deps.config()
    if (!config.enabled) {
      await this.appendNode(task, 'rule', false, '分诊已关闭（enabled: false）')
      await this.finish(taskId, { kind: 'skipped', reason: '分诊已关闭' }, '分诊已关闭')
      return
    }

    const ports = this.allPorts()
    // 先看有没有节点图：有就走图，没有走旧的规则列表。二者互斥，不是两套同时生效。
      const graph = this.pickFlow(connector.id, task.triggerId)
    if (graph !== undefined) {
      await this.runFlow(task, connector, graph, ports, config, signal)
      return
    }

    // 规则文件里没有能用的流程图。
    // **这不是失败，是「没配」**：内置连接器发的某些事件本来就可能没人接——`open_session`
    // 建完会话后发的 `workbench.tool.invoked` 就是这种。把「没配图」记成 failed，等于每开一次
    // 会话就往看板上挂一条红点，红色随即失去意义：真错和没配置混在一起，人就不再看它了。
    // 所以记一格「跳过」、任务标成 skipped：红色只留给真的执行出错。
    const detail = `没有接「${task.triggerId}」的事件流，这条事件跳过`
    await this.appendNode(task, 'rule', true, detail)
    await this.finish(taskId, { kind: 'skipped', reason: detail }, detail)
  }

  /**
   * 挑一张适用于这个连接器的图。
   *
   * 专属图优先，没有才轮到 `connector: '*'` 的兜底图——与旧规则「本域先跑、全局兜底」
   * 同一顺序。
   * @param connectorId - 连接器 id。
   * @returns 图，或 undefined（这份规则文件里没有图）。
   */
  private pickFlow(connectorId: string, triggerId?: string): Flow | undefined {
    // 事件流优先：一个连接器可以有多个事件，按触发器分才不串。
    if (triggerId !== undefined) {
      const byTrigger = this.deps.eventFlowOf?.(triggerId)
      if (byTrigger !== undefined) return byTrigger
    }
    // 回退到旧的「按连接器找图」，迁移期还在用。
    const flows = this.deps.flows()
    return flows.find(flow => flow.connector === connectorId) ?? flows.find(flow => flow.connector === '*')
  }

  /**
   * 用节点图跑一个任务。
   *
   * 与旧路径的关键差别：**执行有边界**。同一任务的新事实开新的一轮（`runId` 变了），
   * 而不是把整条链从头重跑一遍；同一轮的续跑靠 `task.progress`，已完成的节点不再执行。
   * @param task - 任务。
   * @param connector - 它归属的连接器。
   * @param flow - 要跑的图。
   * @param ports - 连接器端口。
   * @param config - 判定配置。
   */
  /**
   * 问一次模型「这属于哪一类」，结果按任务缓存。
   *
   * 判定层要的就是「一封邮件只判一次」：`switch` 上可能挂着好几条 `classifier` 出边，
   * 每条都问一次既慢又可能给出不一致的答案。
   *
   * 条件里的 `labels` / `prompt` 直接交给连接器的分类节点——核心不认识标签的含义，
   * 那是连接器（邮件词表）的事。
   * @param connector - 连接器。
   * @param task - 任务。
   * @param when - 正在求值的那组条件（从里面取 `classifier` 的标签与提示词）。
   * @param ports - 连接器端口。
   * @returns 标签与置信度；没有分类能力时返回 `uncertain`。
   */
  private async classifyOnce(
    connector: TaskConnector,
    task: Task,
    when: readonly ConditionSpecLike[],
    ports: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly label: string; readonly confidence: number }> {
    /** 从条件里找第一个 `classifier`，它带着这一条边的标签集与提示词。 */
    const spec = when.find(condition => condition.kind === 'classifier') as
      | { readonly labels?: readonly string[]; readonly prompt?: string }
      | undefined
    if (spec === undefined) return { label: 'uncertain', confidence: 0 }

    const cacheKey = classificationKey(task.id, spec.labels, spec.prompt)
    const cached = this.classifications.get(cacheKey)
    if (cached !== undefined) return await cached

    const pending = (async () => {
      const classify = connector.classify
      if (classify === undefined) return { label: 'uncertain', confidence: 0 }

      try {
        const outcome = await classify.node.run(
          {
            kind: 'classify',
            ...(spec.labels === undefined ? {} : { labels: spec.labels }),
            ...(spec.prompt === undefined ? {} : { prompt: spec.prompt }),
          } as never,
          {
            task,
            event: task.event,
            vars: task.vars,
            node: { id: 'classify', kind: 'classify' },
            ports,
            now: this.deps.now(),
            log: line => this.deps.log(line),
          },
        )
        const label = typeof outcome.label === 'string' ? outcome.label : 'uncertain'
        const confidence = typeof outcome.confidence === 'number' ? outcome.confidence : 0
        return { label, confidence }
      } catch (error: unknown) {
        this.deps.warn('分类失败：' + (error instanceof Error ? error.message : String(error)))
        return { label: 'uncertain', confidence: 0 }
      }
    })()

    this.classifications.set(cacheKey, pending)
    return await pending
  }

  /**
   * 丢掉某个任务的分类缓存。
   *
   * 一轮跑完就该丢：同一个任务不会重入同一轮，留着只是让长跑的工作台一路上涨。
   * 任务重新跑（延迟动作到期、建议被批准）时标签可能已经变了，旧答案也不该复用。
   * @param taskId - 任务 id。
   */
  private forgetClassifications(taskId: string): void {
    const prefix = `${taskId}\u0000`
    for (const key of this.classifications.keys()) {
      if (key.startsWith(prefix)) this.classifications.delete(key)
    }
  }

  private async runFlow(
    task: Task,
    connector: TaskConnector,
    flow: Flow,
    ports: Readonly<Record<string, unknown>>,
    config: DecisionConfigBase,
    signal?: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    // 「续跑」的判据是相位在等，而不是「有没有进度」：新的一轮也可能先写进度。
    const resuming = task.phase.phase === 'waiting' && task.progress !== undefined
    const runId = resuming ? (task.activeRunId ?? `run-${randomUUID()}`) : `run-${randomUUID()}`
    const event = this.projectEvent(task)
    // 上一轮落盘的变量先进来打底：动作节点的产出只记在节点记录里、恢复时按
    // `recordsInChannel` 跳过（见 restoreFlowContext），只有 `task.vars` 这条路能把它带回来。
    const restored = this.restoreFlowContext(task, flow, resuming ? task.progress : undefined, { ...task.vars })

    if (!resuming) {
      // 新的一轮：换 runId，清掉上一轮的进度。节点记录靠 runId 分组，历史不动。
      await this.deps.store.patch(task.id, {
        activeRunId: runId,
        phase: { phase: 'running', startedAt: this.deps.now().toISOString() },
      })
    }

    /**
     * 正文只读一次。
     *
     * `judge.plan()` 每条出边求值都要重来（它依赖当次的 facts），但 `readBody` 背后是
     * 一次 IMAP 取信——一张 switch 五条出边就是五次连接。这里按「一次 runFlow」缓存住，
     * 谁先要谁付一次代价。
     */
    let bodyOnce: Promise<string> | undefined

    /**
     * 子工作流停在半路的那半张进度。
     *
     * 唤醒时父图会把 `pending.nested` 一起带回来，但 `runWorkflow` 闭包认不出「现在是
     * 不是当初那个节点在续跑」——所以这里只手递一次：第一个被调起来的子工作流拿走它，
     * 拿完就清掉，后面的调用（loop 里再调同一个工作流）不会误用别人的进度。
     */
    let nestedProgress = resuming ? task.progress?.pending?.nested : undefined

    const evaluate = async (
      when: readonly ConditionSpecLike[],
      context: { readonly facts: { label?: string; confidence?: number } },
    ): Promise<boolean> => {
      const judge = connector.judge
      if (judge === undefined) return false
      const runtime = judge.plan({
        task,
        event: task.event,
        ports,
        // 分类：图里跑过 classify 节点就用它的结果；没有就**现场问一次模型**并缓存。
        // 一张 switch 上有多条 classifier 出边时，这里保证只花一次调用。
        classification: async () => {
          if (context.facts.label !== undefined && context.facts.label !== '') {
            return { label: context.facts.label, confidence: context.facts.confidence ?? 0 }
          }
          return await this.classifyOnce(connector, task, when, ports)
        },
        facts: context.facts,
      })
      return await ruleMatches(
        { name: 'flow', when: when as never },
        {
          conditions: judge.conditions,
          context: runtime.context as never,
          readBody: () => (bodyOnce ??= runtime.readBody()),
          log: line => this.deps.warn(line),
        },
      )
    }

    const result = await executeFlow(
      flow,
      {
        taskId: task.id,
        runId,
        event,
        ...restored,
        task,
        ports,
        evaluate: evaluate as never,
        // 旧式动作交给 runner 跑：于是撤销窗口、延迟排队、试运行在图上也照旧生效。
        executeAction: async (kind: string, spec: FlowNodeSpec, context: FlowContext) => {
          const index = context.vars['__actionIndex']
          // 把「这一格属于图上的哪个方块、哪张图」交给记账的那一方：动作的一格由它写，
          // 于是画布能点亮、点开能看到产出，而不只是链上一行没有归属的日志。
          const outcome = await this.runAction(
            task.id,
            connector,
            { kind, ...(spec.config ?? {}) } as ActionSpecLike,
            typeof index === 'number' ? index : 0,
            ports,
            context.signal,
            { nodeId: spec.id, flowId: context.flowId },
            context.vars,
            // 正文这一层不落盘，只能顺着这条通道递进去：动作节点要投递的正文
            // 由上游 `mail.fetch` 写进 `memory`，它不在 `vars` 里。
            context.memory,
          )
          // `wait` 必须原样上去：它是「派发成功但要等回信」，丢在这一层就变成假完成了。
          const sessionId = outcome.sessionId === undefined ? {} : { sessionId: outcome.sessionId }
          // 产出也要原样上去：图执行器靠它把动作算出的变量写进 `vars`，后面的节点
          // 才拿得到（`{work_dir}`、`{dispatch}` 这些）。以前只传了 detail 和 sessionId，
          // 于是变量只进了节点记录、没进链上的 vars——2026-12-08 第二段会话因为
          // `{work_dir}` 缺值直接报 config 失败。
          const output = outcome.output === undefined ? {} : { output: outcome.output }
          return outcome.ok
            ? { ok: true, detail: outcome.detail, ...sessionId, ...output, ...(outcome.wait === undefined ? {} : { wait: outcome.wait }) }
            : { ok: false, detail: outcome.detail, failure: outcome.failure ?? ('transient' as const), ...sessionId }
        },
        // 子工作流：从 `workflows/` 找图，用同一个执行器跑，进度独立。
        runWorkflow: async (workflowId, vars, outer) => {
          const sub = this.deps.workflowOf?.(workflowId)
          if (sub === undefined) {
            return { ok: false, detail: '没有工作流「' + workflowId + '」', failure: 'config' as const }
          }
          // 唤醒后第一次调子工作流：把它上次停在哪一格接过来。接完就清，别传给下一次。
          const carry = nestedProgress !== undefined && nestedProgress.flowId === workflowId ? nestedProgress : undefined
          nestedProgress = undefined
          const nested = await executeFlow(sub, {
            taskId: outer.taskId,
            runId: outer.runId,
            event: outer.event,
            ...this.restoreFlowContext(task, sub, carry?.progress, vars, outer.facts),
            ...(outer.task === undefined ? {} : { task: outer.task }),
            ...(outer.ports === undefined ? {} : { ports: outer.ports }),
            ...(outer.evaluate === undefined ? {} : { evaluate: outer.evaluate }),
            // 动作通道必须跟着进子图：少了这一行，子图里的动作会退回「就地拼上下文」的
            // 老路——拿不到 signal、时钟与撤销窗口，每唤醒一次就重做一遍。
            ...(outer.executeAction === undefined ? {} : { executeAction: outer.executeAction }),
            ...(outer.signal === undefined ? {} : { signal: outer.signal }),
            ...(outer.runWorkflow === undefined ? {} : { runWorkflow: outer.runWorkflow }),
            ...(carry === undefined ? {} : { progress: carry.progress }),
          }, {
            registry: this.deps.nodes,
            dryRun: config.dryRun,
            log: line => this.deps.log(line),
            record: async (entry) => {
              await this.deps.store.appendNode(task.id, {
                id: 'node-' + randomUUID(),
                kind: entry.type,
                nodeId: entry.nodeId,
                ...(entry.flowId === undefined ? {} : { flowId: entry.flowId }),
                at: this.deps.now().toISOString(),
                ok: entry.ok,
                detail: entry.detail,
                runId,
                ...(entry.failure === undefined ? {} : { failure: entry.failure }),
                // 子图的一格也要带上会话与产出：看板把子流程摊进同一张图之后，
                // 「点开这格看它产出了什么 / 跳到它起的会话」全靠这两个字段；
                // 以前只有主图那条 record 记，子图里点开是一片空白。
                ...(entry.sessionId === undefined ? {} : { sessionId: entry.sessionId }),
                ...(entry.data === undefined ? {} : { data: entry.data }),
              } as never)
              this.deps.changed()
            },
            // 子图算出来的变量要冒泡回父图：子图的执行器拿的是一份 vars 副本，
            // 而落盘只发生在父图那一侧。不合并的话，子图里会话动作报回来的结论
            // （work_dir / dispatch / result）永远进不了任务记录——看板和后续节点
            // 都读不到，2026-12-08 的派单就是这样只剩事件投影。
            saveProgress: async (_progress, vars) => {
              if (vars !== undefined) Object.assign(outer.vars as Record<string, unknown>, vars)
            },
          })
          // 子图挂起不是失败：把它「在等什么」连同进度交给父图，父图照原样停在 workflow 这一格。
          if (nested.status === 'suspended') {
            const wait = nested.progress.pending
            return {
              ok: true,
              detail: `工作流 ${workflowId}：${wait?.detail ?? '在等信号'}`,
              wait: {
                on: wait?.on ?? 'event',
                ...(wait?.token === undefined ? {} : { token: wait.token }),
                ...(wait?.dueAt === undefined ? {} : { dueAt: wait.dueAt }),
                ...(wait?.resume === undefined ? {} : { resume: wait.resume }),
                detail: wait?.detail ?? `工作流 ${workflowId} 在等信号`,
                nested: { flowId: workflowId, progress: nested.progress },
              },
            }
          }
          return nested.status === 'done' || nested.status === 'skipped'
            ? { ok: true, detail: sub.name }
            // 子图失败的原话一路带上来：只写 'failed' 的话，看板上「工作流 github：failed」
            // 后面就没有下一格了（失败即停），真正的原因永远查不到。
            : { ok: false, detail: nested.failureDetail ?? nested.error ?? nested.matched ?? nested.status, failure: 'transient' as const }
        },
        ...(resuming && task.progress !== undefined ? { progress: task.progress } : {}),
        ...(signal === undefined ? {} : { signal }),
      },
      {
        registry: this.deps.nodes,
        dryRun: config.dryRun,
        log: line => this.deps.log(line),
        record: async (entry) => {
          await this.deps.store.appendNode(task.id, {
            id: `node-${randomUUID()}`,
            kind: entry.type,
            nodeId: entry.nodeId,
            ...(entry.flowId === undefined ? {} : { flowId: entry.flowId }),
            at: this.deps.now().toISOString(),
            ok: entry.ok,
            detail: entry.detail,
            runId,
            ...(entry.failure === undefined ? {} : { failure: entry.failure }),
            ...(entry.sessionId === undefined ? {} : { sessionId: entry.sessionId }),
            ...(entry.data === undefined ? {} : { data: entry.data }),
          })
          this.deps.changed()
        },
        saveProgress: async (progress, vars) => {
          // 每跑一步都会到这里：`startedAt` 必须沿用这一轮第一次进入 running 的时刻，
          // 否则「跑了多久」会随着进度回写一路归零。
          const current = this.deps.store.get(task.id)?.phase
          const startedAt = current?.phase === 'running' ? current.startedAt : this.deps.now().toISOString()
          const node = progress.running?.[progress.running.length - 1]
          // 节点产出并进任务的 `vars`：那是**落盘、看板和后续模板都读得到**的那一份。
          // 只写事件投影的话，上游抽出的工单号、会话报回来的结论都只活在内存里——
          // 一挂起、一重启就没了（2026-12-08 派单的通知标题空括号就是这么来的）。
          const merged = vars === undefined ? undefined : this.mergeVars(task.vars, vars)
          await this.deps.store.patch(task.id, {
            progress,
            ...(merged === undefined ? {} : { vars: merged }),
            phase: { phase: 'running', startedAt, ...(node === undefined ? {} : { node }) },
          })
        },
      },
    )

    await this.settleFlow(task, result)
    if (result.error !== undefined) this.deps.warn(`流程图执行出错：${result.error}`)
    this.forgetClassifications(task.id)
    this.deps.changed()
  }

  /**
   * 把这一轮的变量并进任务记录的 `vars`。
   *
   * 任务记录的 `vars` 是**字符串表**（模板只吃字符串，落盘也只需要一份扁平投影），
   * 所以值统一转字符串；`__` 开头的是执行器的内部标记（动作序号），不属于任务。
   * 转不动（循环引用）就不记这一项：落盘失败会把整条任务卡住，比少一个变量糟得多。
   * @param base - 任务记录里已有的变量（事件投影）。
   * @param vars - 这一轮到此刻算出来的变量。
   * @returns 合并后的字符串表。
   */
  private mergeVars(
    base: Readonly<Record<string, string>>,
    vars: Readonly<Record<string, unknown>>,
  ): Record<string, string> {
    const out: Record<string, string> = { ...base }
    for (const [key, value] of Object.entries(vars)) {
      if (key.startsWith('__')) continue
      if (typeof value === 'string') out[key] = value
      else if (typeof value === 'number' || typeof value === 'boolean') out[key] = String(value)
      else if (value === undefined || value === null) continue
      else {
        try {
          out[key] = JSON.stringify(value)
        } catch {
          // 循环引用之类的：跳过这一项。
        }
      }
    }
    return out
  }

  /** Resume persisted outputs from their existing node records; memory outputs stay ephemeral. */
  private restoreFlowContext(
    task: Task,
    flow: Flow,
    progress: FlowProgress | undefined,
    initial: Readonly<Record<string, unknown>> = {},
    facts: { label?: string; confidence?: number } = {},
  ): { vars: Record<string, unknown>; facts: { label?: string; confidence?: number } } {
    const vars: Record<string, unknown> = { ...initial }
    const done = new Set(progress?.done ?? [])
    for (const entry of task.nodes) {
      if (!entry.ok || entry.runId !== task.activeRunId || entry.flowId !== flow.id || entry.nodeId === undefined || !done.has(entry.nodeId)) continue
      const node = this.deps.nodes.get(entry.kind)
      if (node === undefined || node.recordsInChannel === true) continue
      for (const [key, value] of Object.entries(entry.data ?? {})) {
        if (node.outputs?.find(output => output.key === key)?.persist !== false) vars[key] = value
      }
    }
    return {
      vars,
      facts: {
        ...facts,
        ...(typeof vars['label'] === 'string' ? { label: vars['label'] } : {}),
        ...(typeof vars['confidence'] === 'number' ? { confidence: vars['confidence'] } : {}),
      },
    }
  }

  /**
   * 把任务事件摊平成模板可见的字符串投影。
   *
   * 触发器的变量（`from` / `subject` / `repo`）在前，事件 payload 顶层的原始值在后——
   * 后者补上 `accountId` / `folder` / `uid` 这类节点要用的坐标。
   * @param task - 任务。
   * @returns 投影。
   */
  private projectEvent(task: Task): Record<string, string> {
    const out: Record<string, string> = { ...this.varsOf(task) }
    const payload = task.event.payload
    if (typeof payload === 'object' && payload !== null) {
      for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
        if (typeof value === 'string') out[key] = value
        else if (typeof value === 'number' || typeof value === 'boolean') out[key] = String(value)
      }
    }
    out['taskId'] = task.id
    return out
  }



  /**
   * L3：一个动作，五分支。
   * @returns `false` 表示这个动作失败了（这一轮随即以 failed 收场）。
   */
  private async runAction(
    taskId: string,
    connector: TaskConnector,
    spec: ActionSpecLike,
    actionIndex: number,
    ports: Readonly<Record<string, unknown>>,
    signal?: Readonly<Record<string, unknown>>,
    origin?: { readonly nodeId: string; readonly flowId?: string },
    graphVars?: Readonly<Record<string, unknown>>,
    memory?: Readonly<Record<string, unknown>>,
  ): Promise<ActionRun> {
    const task = this.deps.store.get(taskId)
    if (task === undefined) return { ok: true, detail: '任务已经不在了' }
    const config = this.deps.config()
    const nodeId = `node-${randomUUID()}`
    const at = this.deps.now().toISOString()
    // 动作的一格由这里记，而且**只有这里**记：延迟路径要先落一格「已排队」、到期再
    // 回填同一格，只有排队的这一方拿得到那个 id。图的执行器因此对走通道的动作节点
    // 不再记第二格（见 flow/types 的 recordsInChannel）。
    const write = async (ok: boolean, detail: string, extra: Partial<TaskNodeRecord> = {}): Promise<void> => {
      await this.deps.store.appendNode(taskId, {
        id: nodeId,
        kind: spec.kind,
        ...(origin === undefined ? {} : { nodeId: origin.nodeId }),
        ...(origin?.flowId === undefined ? {} : { flowId: origin.flowId }),
        at,
        ok,
        detail,
        actionIndex,
        ...(extra.failure === undefined ? {} : { failure: extra.failure }),
        ...(extra.sessionId === undefined ? {} : { sessionId: extra.sessionId }),
        data: { ...(extra.data ?? {}) },
      })
      this.deps.changed()
    }

    if (config.dryRun) {
      await write(true, '试运行：只记录，未执行')
      return { ok: true, detail: '试运行：只记录，未执行' }
    }

    const action = this.deps.actions.get(spec.kind)
    if (action === undefined) {
      const detail = `本部署没有实现动作 ${spec.kind}`
      await write(false, detail, { failure: 'config' })
      return { ok: false, detail }
    }

    const delay = spec.delaySeconds ?? (action.sideEffect === true ? config.undoWindowSeconds : 0)
    // 醒来续跑时只有**当初挂住的那一格**不能重排：它上一次已经派发过，重排等于同一件事
    // 做两遍。这一轮里它之后的新动作没做过，撤销窗口照旧要给它——早先按「整轮有没有
    // signal」判断，于是一条「等会话完再归档」的链，归档永远拿不到撤销机会。
    let pending = task.progress?.pending
    while (pending?.nested?.progress.pending !== undefined) pending = pending.nested.progress.pending
    const replayed = signal !== undefined && signal['token'] === pending?.token && origin?.nodeId === pending?.nodeId
    if (delay > 0 && !replayed) {
      const dueAt = new Date(this.deps.now().getTime() + delay * 1000).toISOString()
      const detail = `已排队，${String(delay)} 秒后执行（此前可撤销）`
      const deferred = await this.deps.deferred.add({ taskId, nodeId, connector: connector.id, kind: 'delay', spec, dueAt })
      await write(true, detail)
      await this.deps.store.patch(taskId, { undoableUntil: dueAt })
      return { ok: true, detail, wait: { on: 'timer', dueAt, token: `deferred:${deferred.id}`, detail } }
    }

    let outcome: NodeOutcome
    try {
      // 上下文里的「这一格」用**图上的节点 id**（origin），不是这一格的记录 id：
      // 动作要靠它认出「这条信号是不是我等来的」，而信号里记的是图上节点 id。
      // 2026-12-08 传的是随机记录 id，于是每次唤醒都被当成「不是我的」，同一条链
      // 的同一个会话节点会反复建新会话。
      outcome = await action.run(
        spec,
        this.contextOf(task, ports, origin?.nodeId ?? nodeId, spec.kind, signal, graphVars, memory),
      )
    } catch (thrown: unknown) {
      // 契约要求动作不抛（折成失败结果），但真抛了也不能让它悄悄穿过去：这一格的
      // 记账在这一层，抛出去就没有记录了。
      const detail = `动作抛错：${describe(thrown)}`
      await write(false, detail, { failure: 'transient' })
      return { ok: false, detail, failure: 'transient' }
    }
    if (outcome.undo !== undefined) this.registerUndo(taskId, outcome.undo)
    await write(outcome.ok, outcome.detail, {
      ...(outcome.sessionId === undefined ? {} : { sessionId: outcome.sessionId }),
      ...(outcome.failure === undefined ? {} : { failure: outcome.failure }),
      // 产出与证据一起落在这一格上：点开记录能看到「这一步算出了什么」，而变量
      // 本身沿 output 流向后续节点，两处不打架。
      ...(outcome.data === undefined && outcome.output === undefined
        ? {}
        : { data: { ...(outcome.data ?? {}), ...(outcome.output ?? {}) } }),
    })
    // 续跑时会话节点第一遍就挂上了：再挂一格会让看板出现两个同名会话。
    if (outcome.sessionId !== undefined && signal?.['sessionId'] !== outcome.sessionId) {
      // 会话是链上的一格：它有自己的 id、状态、可点开，而不是动作身上一个字段。
      await this.deps.store.appendNode(taskId, {
        id: `node-${randomUUID()}`,
        kind: 'session',
        at,
        ok: outcome.ok,
        detail: `会话 ${shortSessionId(outcome.sessionId)}`,
        sessionId: outcome.sessionId,
        data: { ...(outcome.data ?? {}) },
      })
      this.deps.changed()
    }
    // `wait` 一路往回传：图上会因此挂起，而不是把「派发成功」当成「做完了」。
    return {
      ok: outcome.ok,
      detail: outcome.detail,
      ...(outcome.sessionId === undefined ? {} : { sessionId: outcome.sessionId }),
      ...(outcome.output === undefined ? {} : { output: outcome.output }),
      ...(outcome.wait === undefined ? {} : { wait: outcome.wait }),
      ...(outcome.failure === undefined ? {} : { failure: outcome.failure }),
    }
  }


  /** 把这一轮收场；给「没有规则」「连接器没了」这些早退路径用。 */
  private async finish(taskId: string, outcome: Outcome, detail: string): Promise<void> {
    await this.deps.store.patch(taskId, {
      phase: { phase: 'settled', at: this.deps.now().toISOString(), outcome },
    })
    this.deps.changed()
    if (detail !== '') this.deps.log(`任务 ${taskId}：${detail}`)
  }

  /**
   * 流程图跑完后落相位。
   *
   * 挂起与收场是两条路：挂起要留下「在等什么」，收场要留下「结果是什么」。这里只
   * 做翻译，不做判断——流程层已经决定了 status，世界长什么样由它说。
   * @param task - 刚跑完的任务。
   * @param result - 流程图的结果。
   */
  private async settleFlow(task: Task, result: FlowResult): Promise<void> {
    const at = this.deps.now().toISOString()
    if (result.status === 'suspended') {
      const pending = result.progress.pending
      if (pending !== undefined) {
        await this.deps.store.patch(task.id, {
          phase: { phase: 'waiting', since: at, wait: this.waitOfPending(pending) },
          progress: result.progress,
          updatedAt: at,
        })
        this.deps.changed()
        return
      }
      // 说挂起却没记在等什么：只能算失败，不能画成「在等」——等一个不知道的东西，
      // 谁也不会来唤醒它，看板上会永远挂着一张「进行中」的卡。
      await this.deps.store.patch(task.id, {
        phase: {
          phase: 'settled',
          at,
          outcome: {
            kind: 'failed',
            failure: { kind: 'internal', node: 'flow', message: '流程图挂起了，但没有记录在等什么' },
          },
        },
        progress: result.progress,
        updatedAt: at,
      })
      this.deps.changed()
      return
    }
    await this.deps.store.patch(task.id, {
      phase: { phase: 'settled', at, outcome: this.outcomeOfFlow(result, task) },
      progress: result.progress,
      updatedAt: at,
    })
    this.deps.changed()
  }

  /**
   * 流程图结果 → 这一轮的结局。
   * @param result - 流程图的结果。
   * @param task - 任务（用来找失败落在哪一格）。
   * @returns 结局。
   */
  private outcomeOfFlow(result: FlowResult, task: Task): Outcome {
    if (result.status === 'done') return { kind: 'succeeded' }
    if (result.status === 'skipped') {
      return { kind: 'skipped', reason: result.failureDetail ?? '流程图判定跳过' }
    }
    const failed = [...task.nodes].reverse().find(node => !node.ok)
    const message = result.failureDetail ?? result.error ?? '流程图执行失败'
    return {
      kind: 'failed',
      failure: {
        kind: result.failure ?? 'internal',
        node: failed?.nodeId ?? failed?.kind ?? 'flow',
        message,
      },
    }
  }

  /**
   * 流程挂起 → 新等待。
   *
   * 旧模型把「在等」摊在 `PendingWait` 的若干可空字段上；新模型要一个带判别字段的
   * 联合，看板才能只凭 `wait.on === 'human'` 决定要不要把人叫过来。`session:` 前缀
   * 是旧实现留下的唯一"谁在等"线索，映射与迁移函数保持一致。
   * @param pending - 流程层的挂起描述。
   * @returns 等待。
   */
  private waitOfPending(pending: PendingWait): Wait {
    const detail = pending.detail
    const token = pending.token
    const deadline = pending.dueAt
    switch (pending.on) {
      case 'human':
        return {
          on: 'human',
          token,
          detail,
          nodeId: pending.nodeId,
          question: detail,
          ...(deadline === undefined ? {} : { deadline }),
        }
      case 'timer':
        // `timer` 的 `dueAt` 是唤醒时刻，不是截止时间——所以它填 `time.dueAt`，
        // 不进 `deadline`：到点了是「该继续」，不是「等输了」。
        return {
          on: 'time',
          token,
          detail,
          dueAt: pending.dueAt ?? new Date(this.deps.now().getTime() + WAIT_RENEW_MS).toISOString(),
        }
      default:
        if (token.startsWith('session:')) {
          return {
            on: 'session',
            token,
            detail,
            sessionId: token.slice('session:'.length),
            ...(deadline === undefined ? {} : { deadline }),
          }
        }
        return { on: 'external', token, detail, ...(deadline === undefined ? {} : { deadline }) }
    }
  }

  /** 追加一格普通节点（规则/说明）。 */
  private async appendNode(
    task: Task,
    kind: string,
    ok: boolean,
    detail: string,
    extra: {
      readonly data?: Readonly<Record<string, unknown>>
      /**
       * 这一格属于图上的哪个方块。
       *
       * 「等超时 / 收到信号」不是流程图跑的，但它是**某一格**的结果；不带归属的话
       * 画布上没有它的位置，看板上就变成「图停在半路、失败记录无处可见」。
       */
      readonly origin?: { readonly nodeId: string; readonly flowId?: string }
    } = {},
  ): Promise<void> {
    await this.deps.store.appendNode(task.id, {
      id: `node-${randomUUID()}`,
      kind,
      at: this.deps.now().toISOString(),
      ok,
      detail,
      ...(extra.origin === undefined
        ? {}
        : { ...extra.origin, ...(task.activeRunId === undefined ? {} : { runId: task.activeRunId }) }),
      ...(extra.data === undefined ? {} : { data: extra.data }),
    })
    this.deps.changed()
  }

  /**
   * 把一格「补记」贴回它所属的那张图与那个方块。
   *
   * 只能从这一格**已有的记录**推：`PendingWait` 只存节点 id，不存图 id；而子流程里
   * 也有 `start__0` / `end__0` 这种跨图重名的格子，光写 `nodeId` 会点亮错图。
   * @param task - 任务。
   * @param nodeId - 挂起/收信号的那一格。
   * @returns 记录要带的归属；这一格还没有记录时只给 `nodeId`。
   */
  private originOf(task: Task, nodeId: string): { readonly nodeId: string; readonly flowId?: string } {
    for (let index = task.nodes.length - 1; index >= 0; index -= 1) {
      const record = task.nodes[index]
      if (record?.nodeId !== nodeId) continue
      return { nodeId, ...(record.flowId === undefined ? {} : { flowId: record.flowId }) }
    }
    return { nodeId }
  }

  /**
   * 执行到期的延迟动作。
   * @param now - 现在；测试可以钉死。
   * @returns 执行了几条。
   */
  async runDue(now: Date = this.deps.now()): Promise<number> {
    const due = await this.deps.deferred.takeDue(now)
    for (const record of due) await this.executeDeferred(record)
    const woken = await this.wakeWaits(now)
    return due.length + woken
  }

  /**
   * 看一遍所有挂起的任务：超时的判失败，等到东西的唤醒。
   *
   * 谁来判「等到了」由连接器回答（`probeWait`）：核心不认识会话，也不该认识。
   * @param now - 现在。
   * @returns 被唤醒的任务数。
   */
  private async wakeWaits(now: Date): Promise<number> {
    const nowIso = now.toISOString()
    let woken = 0
    for (const task of this.deps.store.list()) {
      const phase = task.phase
      if (phase.phase !== 'waiting') continue
      const wait = phase.wait
      // 已经转成人处理的等待不再自动探：会话被停止后就走这条路，不再由探针驱动。
      // 不跳过的话，会话令牌每几秒会被探一次（stopped 会被反复 patch 一次）。
      if (wait.on === 'human') continue
      // 定时唤醒：到点就是「该继续了」，不是「等输了」。这条分支永远不判失败——
      // 「等一会儿再跑」和「等一个可能永远不来的东西」是两件事，别混成一条超时线。
      if (wait.on === 'time') {
        if (wait.dueAt > nowIso) continue
        const roused = await this.resume({ taskId: task.id, token: wait.token, actor: 'probe' })
        if (roused.ok) woken += 1
        continue
      }
      const pending = task.progress?.pending
      // 相位说有等待、进度里却没有挂起记录：没人知道该从哪一格续跑。判失败，别让它
      // 永远留在看板的「在途」里——一个不会醒来的等待，比一条红色失败更糟。
      if (pending === undefined) {
        await this.deps.store.patch(task.id, {
          phase: {
            phase: 'settled',
            at: nowIso,
            outcome: {
              kind: 'failed',
              failure: {
                kind: 'internal',
                node: 'wait',
                message: `在等「${wait.detail}」，但没有记下从哪一格续跑`,
              },
            },
          },
          updatedAt: nowIso,
        })
        this.deps.changed()
        continue
      }
      // 先探再判超时：「到点了」和「它还活着」可能同时成立，后者优先。
      const verdict = await this.probeWait(task, pending)
      // 停止优先于超时与完成：人把会话停了，这一格就停下等人，不是等超时判失败，
      // 更不是当它干完了。转成人处理后下轮直接跳过探针（见上面的 human 分支）。
      if (verdict?.stopped !== undefined) {
        await this.holdForHuman(task, pending, verdict.stopped, nowIso)
        continue
      }
      // 进度只是给人看的：更新完继续往下走超时判断，不把它当成「还在跑」。
      if (verdict?.progress !== undefined) await this.noteProgress(phase, task, verdict.progress, nowIso)
      if (wait.deadline !== undefined && wait.deadline <= nowIso) {
        // 探针说还在跑就续一个窗口——干得久不等于干坏了。封顶用任务诞生时间：
        // 没有上限的话，一个永不结束的会话能让这条链一直挂着。
        const alive = verdict?.status === 'running' && now.getTime() - Date.parse(task.at) < WAIT_CEILING_MS
        if (alive && task.progress !== undefined) {
          const renewed = renewWait(pending, new Date(now.getTime() + WAIT_RENEW_MS).toISOString())
          await this.deps.store.patch(task.id, {
            phase: { phase: 'waiting', since: phase.since, wait: this.waitOfPending(renewed) },
            progress: { ...task.progress, pending: renewed },
          })
          this.deps.changed()
          continue
        }
        const why = `等超时：${wait.detail}`
        await this.appendNode(task, 'wait', false, why, { origin: this.originOf(task, pending.nodeId) })
        // 等会话/等人/等外部信号到期：这一轮以 transient 失败收场——重试有意义，
        // 但不该把人叫去改配置。挂起态一起收掉，否则看板还画成「在等」。
        await this.deps.store.patch(task.id, {
          phase: {
            phase: 'settled',
            at: nowIso,
            outcome: { kind: 'failed', failure: { kind: 'transient', node: pending.nodeId, message: why } },
          },
          updatedAt: nowIso,
          ...(task.progress === undefined ? {} : { progress: clearWait(task.progress) }),
        })
        this.deps.changed()
        continue
      }
      if (verdict?.ready !== true) continue
      const roused = await this.resume({
        taskId: task.id,
        token: wait.token,
        ...(verdict.payload === undefined ? {} : { payload: verdict.payload }),
        actor: 'probe',
      })
      if (roused.ok) woken += 1
    }
    return woken
  }

  /**
   * 等待方停了：把这一格从「自动等」转成「等人处理」。
   *
   * **不判失败、也不判完成**——人把会话停了，接下来是继续还是放弃该由人决定。
   * 令牌换成 `human:...`：会话探针不再认领它，这一格就此停在看板的「要我处理」里
   * （{@link Wait} 的 `human` 是唯一会把看板叫人的等待）。到期时间一并去掉，
   * 「不自动失败」是这一版的明确选择。
   * @param task - 停在这一格的任务。
   * @param pending - 流程层记下的等待。
   * @param stop - 停止原因（来自探针）。
   * @param at - 现在（ISO）。
   */
  private async holdForHuman(task: Task, pending: PendingWait, stop: WaitStop, at: string): Promise<void> {
    const sessionId = sessionOfToken(pending.token)
    const why = stop.reason === 'blocked'
      ? '说它卡住了'
      : stop.reason === 'user' ? '被手动停止' : `被中断（${stop.reason}）`
    const said = stop.detail === undefined || stop.detail.trim() === '' ? '' : `：${stop.detail.trim()}`
    const detail = sessionId === ''
      ? `等待方${why}${said}，等你处理`
      : `会话 ${shortSessionId(sessionId)} ${why}${said}，等你处理`
    const { dueAt: _dueAt, ...rest } = pending
    const human: PendingWait = { ...rest, on: 'human', token: `human:${task.id}:${pending.nodeId}`, detail }
    const since = task.phase.phase === 'waiting' ? task.phase.since : at
    await this.appendNode(task, 'wait', true, detail, {
      origin: this.originOf(task, pending.nodeId),
      data: { stopped: { ...stop, ...(stop.detail === undefined ? {} : { detail: stop.detail }) } },
    })
    await this.deps.store.patch(task.id, {
      phase: {
        phase: 'waiting',
        since,
        // waitOfPending 已经会给出 question/nodeId；贴上停止原因，看板据此说「为什么停」。
        wait: { ...this.waitOfPending(human), stopped: stop },
      },
      ...(task.progress === undefined ? {} : { progress: { ...task.progress, pending: human } }),
      updatedAt: at,
    })
    this.deps.changed()
  }

  /**
   * 记下等待方报的进度（会话每轮结束报一次）。
   *
   * 只改显示，不改等待：完成仍以探针的 `ready` 为准。同一条上报不重复落盘。
   * @param phase - 当前等待相位。
   * @param task - 任务。
   * @param progress - 上报内容。
   * @param at - 现在（ISO）。
   */
  private async noteProgress(phase: WaitingPhase, task: Task, progress: WaitProgress, at: string): Promise<void> {
    const before = phase.wait.progress
    if (before?.at !== undefined && before.at === progress.at && before.status === progress.status && before.detail === progress.detail) return
    await this.deps.store.patch(task.id, {
      phase: { phase: 'waiting', since: phase.since, wait: { ...phase.wait, progress } },
      updatedAt: at,
    })
    this.deps.changed()
  }

  /**
   * 问「这条任务等的东西到了没有」。
   *
   * 顺序是硬性的：**先问它自己的连接器**（连接器最懂自己的令牌），返回 `undefined`
   * 说明不认识，才依次问引擎级探针。任一台给出结论就停——两个实现都认领同一类令牌时，
   * 以先问到的为准，而不是让它们互相覆盖或各说各话。
   *
   * 这条顺序就是「邮件触发的任务等一个会话」能醒来的原因：邮件连接器不认识 `session:`，
   * 于是让给 dsh 那侧的探针。
   * @param task - 挂起的任务。
   * @param wait - 它在等什么。
   * @returns 结论；没人认识就是 undefined（照旧按时间判超时）。
   */
  private async probeWait(task: Task, wait: PendingWait): Promise<WaitVerdict | undefined> {
    const own = this.deps.connectors.get(task.connector)?.probeWait
    if (own !== undefined) {
      const verdict = await this.askProbe(own, task.connector, task, wait)
      if (verdict !== undefined) return verdict
    }
    const probes = this.deps.probes
    if (probes === undefined) return undefined
    for (const probe of probes.values()) {
      // 连接器自己刚被问过；同名的引擎探针没必要再问一遍。
      if (probe.id === task.connector) continue
      const verdict = await this.askProbe(probe.probe, probe.id, task, wait)
      if (verdict !== undefined) return verdict
    }
    return undefined
  }

  /**
   * 问一台探针，把它的失败关在它自己身上。
   *
   * 探针是三方的代码（连接器、能力插件），一个抛错不能牵连别的探针，也不能让整轮到期
   * 扫描中断——那会让所有在等的任务一起卡住。
   */
  private async askProbe(
    probe: (wait: PendingWait, task: Task) => Promise<WaitVerdict | undefined>,
    owner: string,
    task: Task,
    wait: PendingWait,
  ): Promise<WaitVerdict | undefined> {
    try {
      return await probe(wait, task)
    } catch (error: unknown) {
      this.deps.warn(`探「${wait.detail}」时出错（${owner}）：${describe(error)}`)
      return undefined
    }
  }

  /**
   * 唤醒一条挂起的任务。
   *
   * 挂起是「这条链停在这一格，等一个信号」；唤醒就是把当初留的载荷交给它、让它从那一格
   * 接着跑。令牌对不上就拒绝——否则两条都在等的任务会互相唤醒。
   * @param input - 按任务或令牌找人，可带唤醒载荷。
   * @returns 结果与一句说明。
   */
  async resume(input: ResumeInput): Promise<UndoResult> {
    const task = input.taskId !== undefined ? this.deps.store.get(input.taskId) : this.findWait(input.token)
    if (task === undefined) {
      return { ok: false, message: input.token === undefined ? '没有这条任务' : '没有在等这个信号的任务' }
    }
    if (task.phase.phase !== 'waiting') {
      return { ok: false, message: `任务 ${task.id} 不在等待状态（${phaseLabel(task.phase)}）` }
    }
    const wait = task.phase.wait
    const pending = task.progress?.pending
    // 唤醒要的是流程层那个「停在哪一格、拿什么续」的记录；相位只存给人看的等待描述。
    if (pending === undefined) return { ok: false, message: '这条任务没记下在等什么，没法唤醒' }
    if (input.token !== undefined && input.token !== wait.token) {
      return { ok: false, message: '信号对不上这条任务在等的东西' }
    }
    // 真正挂起的那一格在最里层：事件流 → 子工作流这条路上，父图的 `pending` 是
    // workflow 节点（`call-ticket`），它的 `nested.progress.pending` 才是
    // 子图里那个会话节点。信号要是带成父图的 id，子图里的动作永远对不上自己，
    // 于是每唤醒一次就再做一遍（2026-12-08：同一条派单反复建会话）。
    let innermost = pending
    while (innermost.nested?.progress.pending !== undefined) innermost = innermost.nested.progress.pending
    const signal: Record<string, unknown> = {
      ...(innermost.resume ?? {}),
      ...(input.payload ?? {}),
      ...(input.actor === undefined ? {} : { actor: input.actor }),
      token: wait.token,
      // 这个信号是**哪一格**等来的（最内层那个）。信号会一路传给链上后面的节点，
      // 而它们不该把「上一格的会话回来了」当成「我这一格的会话回来了」——2026-12-08
      // 的派单拆成两个 session 节点后，第二格就是这样把第一格的完成信号认成了
      // 自己的，于是它压根没建会话。
      nodeId: innermost.nodeId,
    }
    await this.appendNode(task, 'signal', true, `收到信号：${wait.detail}`, { origin: this.originOf(task, pending.nodeId) })
    await this.runChain(task.id, signal)
    const after = this.deps.store.get(task.id)
    return { ok: true, message: `已唤醒，现在是 ${phaseLabel(after?.phase)}` }
  }

  /**
   * 会话报了一次里程碑；推进或记录等它的那一格。
   *
   * 找法是「哪条任务正停在一个 `session:<id>` 的等待上」——不需要会话在建出来时
   * 记住归属，也不需要任务在会话那边登记。找不到就如实说没人接：这不是错误，
   * 只是这条会话不在任务流里（普通对话、已经走过这一格的会话都会落到这里）。
   * @param sessionId - 报上来的会话。
   * @param report - 它说这一轮干到哪了。
   * @returns 结果与一句人话。
   */
  async reportMilestone(sessionId: string, report: MilestoneReport): Promise<MilestoneAck> {
    const task = this.waitingOnSession(sessionId)
    if (task === undefined) {
      return { ok: false, message: '当前没有任务在等这个会话（可能不是任务流打开的会话，或这一格已经走过去了）' }
    }
    const at = this.deps.now().toISOString()
    if (report.status === 'working') {
      if (task.phase.phase !== 'waiting') return { ok: false, message: '这一格已经不在等待了' }
      await this.noteProgress(task.phase, task, {
        status: 'working',
        ...(report.result === undefined ? {} : { detail: report.result }),
        at,
      }, at)
      return { ok: true, message: `已记下进度：${report.result ?? '进行中'}` }
    }
    if (report.status === 'blocked') {
      const pending = task.progress?.pending
      if (pending === undefined) return { ok: false, message: '这一格没有记下在等什么，没法转人工' }
      await this.holdForHuman(task, pending, { reason: 'blocked', ...(report.result === undefined ? {} : { detail: report.result }), at }, at)
      return { ok: true, message: '会话说它卡住了，已经转到「等你处理」' }
    }
    // done / failed 走同一条唤醒路径：节点从载荷里读出结局，再决定这一格是成了还是失败。
    const roused = await this.resume({
      taskId: task.id,
      payload: {
        milestone: report.status,
        ...(report.result === undefined ? {} : { result: report.result }),
        ...(report.data === undefined ? {} : { data: report.data }),
      },
      actor: 'milestone',
    })
    return { ok: roused.ok, message: roused.ok ? `会话报${report.status === 'done' ? '完成' : '失败'}，任务已继续` : roused.message }
  }

  /** 正停在一个会话等待上的那条任务。 */
  private waitingOnSession(sessionId: string): Task | undefined {
    return this.deps.store.list().find(
      task => task.phase.phase === 'waiting'
        && task.phase.wait.on === 'session'
        && task.phase.wait.sessionId === sessionId,
    )
  }

  /** 按令牌找在等它的那条任务。 */
  private findWait(token: string | undefined): Task | undefined {
    if (token === undefined) return undefined
    return this.deps.store.list().find(
      task => task.phase.phase === 'waiting' && task.phase.wait.token === token,
    )
  }

  /**
   * 执行一条已排队的动作（到期，或建议被批准）。
   * @param deferredId - 队列记录 id。
   * @returns 结果，或为什么不能执行。
   */
  async applyDeferred(deferredId: string): Promise<UndoResult> {
    const record = this.deps.deferred.list().find(item => item.id === deferredId)
    if (record === undefined) return { ok: false, message: '这条排队项已经不在了' }
    await this.deps.deferred.remove(record.id)
    return await this.executeDeferred(record)
  }

  /** 真正执行一条排队项，并把结果就地回填到它的节点上。 */
  private async executeDeferred(record: DeferredRecord): Promise<UndoResult> {
    const task = this.deps.store.get(record.taskId)
    // 延迟只是流程的一次挂起；由原节点续跑才能保留后续出边和动作返回的等待。
    if (task?.phase.phase === 'waiting' && task.phase.wait.token === `deferred:${record.id}`) {
      return await this.resume({ taskId: task.id, token: task.phase.wait.token, actor: 'timer' })
    }
    const action = this.deps.actions.get(record.spec.kind)
    if (task === undefined) return { ok: false, message: `任务 ${record.taskId} 已经不在了` }
    if (action === undefined) {
      await this.patchNode(record.taskId, record.nodeId, {
        ok: false,
        detail: `本部署没有实现动作 ${record.spec.kind}`,
        failure: 'config',
      })
      return { ok: false, message: `本部署没有实现动作 ${record.spec.kind}` }
    }
    const outcome = await action.run(record.spec, this.contextOf(task, this.allPorts(), record.nodeId, record.spec.kind))
    if (outcome.undo !== undefined) this.registerUndo(record.taskId, outcome.undo)
    await this.patchNode(record.taskId, record.nodeId, {
      ok: outcome.ok,
      detail: outcome.detail,
      ...(outcome.failure === undefined ? {} : { failure: outcome.failure }),
      ...(outcome.data === undefined ? {} : { data: outcome.data }),
    })
    // 到期才执行的动作失败了也算这条任务失败：它同样是「该做的事没做成」，
    // 不该因为已经过了撤销窗口就降级成「部分成功」。
    if (!outcome.ok) {
      await this.deps.store.patch(record.taskId, {
        phase: {
          phase: 'settled',
          at: this.deps.now().toISOString(),
          outcome: {
            kind: 'failed',
            failure: {
              kind: outcome.failure ?? 'internal',
              node: record.nodeId,
              message: outcome.detail,
            },
          },
        },
      })
    }
    this.deps.changed()
    return { ok: outcome.ok, message: outcome.detail }
  }

  /** 就地改一格。 */
  private async patchNode(taskId: string, nodeId: string, patch: NodePatch): Promise<void> {
    await this.deps.store.patchNode(taskId, nodeId, patch)
  }

  /**
   * 撤销一个任务：窗口内取消、窗口外回滚（逆序）。
   * @param taskId - 任务 id。
   * @returns 结果与一句说明。
   */
  async undo(taskId: string): Promise<UndoResult> {
    const task = this.deps.store.get(taskId)
    if (task === undefined) return { ok: false, message: `没有这个任务：${taskId}` }
    if (task.phase.phase === 'settled' && task.phase.outcome.kind === 'abandoned') {
      return { ok: false, message: '这个任务已经撤销过了' }
    }
    const cancelled = await this.deps.deferred.cancelByTask(taskId)
    const undos = this.deps.undos.get(taskId) ?? []
    let reversed = 0
    const failures: string[] = []
    for (const undo of [...undos].reverse()) {
      try {
        await undo()
        reversed += 1
      } catch (error: unknown) {
        const why = describe(error)
        failures.push(why)
        this.deps.warn(`撤销 ${taskId} 时出错：${why}`)
      }
    }
    if (cancelled === 0 && reversed === 0) {
      return {
        ok: false,
        message: failures.length === 0
          ? '这个任务里的动作都撤不回来（例如已经建出的会话；重启过的实例也会忘掉回滚记录）'
          : `这个任务里的动作都撤不回来：${failures[0] ?? ''}`,
      }
    }
    const parts: string[] = []
    if (cancelled > 0) parts.push(`取消 ${String(cancelled)} 个未执行的动作`)
    if (reversed > 0) parts.push(`回滚 ${String(reversed)} 个已执行的动作`)
    // 回滚失败不是成功的一部分：单独说出来，界面才不会在只回滚了一半时报「都撤了」。
    if (failures.length > 0) parts.push(`${String(failures.length)} 个没撤成：${failures[0] ?? ''}`)
    // 撤销就是「人把它放弃了」：不是失败，也不该再看成「等下一次重试」。
    await this.deps.store.patch(taskId, {
      phase: {
        phase: 'settled',
        at: this.deps.now().toISOString(),
        outcome: {
          kind: 'abandoned',
          by: 'human',
          reason: parts.join('，'),
          ...(task.undoableUntil === undefined ? {} : { undoableUntil: task.undoableUntil }),
        },
      },
    })
    this.deps.changed()
    return { ok: true, message: parts.join('，') }
  }

  /** 登记一个回滚闭包。 */
  registerUndo(taskId: string, undo: () => Promise<void>): void {
    const existing = this.deps.undos.get(taskId) ?? []
    this.deps.undos.set(taskId, [...existing, undo])
  }

  /** 所有在跑的链都结束；测试用，生产不需要。 */
  async flush(): Promise<void> {
    while (this.running.size > 0) {
      await Promise.allSettled([...this.running])
    }
  }

  /** 各连接器的端口合并成一个袋子；动作按需取自己那份。 */
  private allPorts(): Readonly<Record<string, unknown>> {
    const merged: Record<string, unknown> = {}
    for (const connector of this.deps.connectors.values()) {
      if (connector.ports !== undefined) Object.assign(merged, connector.ports)
    }
    return merged
  }

  /** 造一个节点上下文。 */
  private contextOf(
    task: Task,
    ports: Readonly<Record<string, unknown>>,
    nodeId: string,
    kind: string,
    signal?: Readonly<Record<string, unknown>>,
    graphVars?: Readonly<Record<string, unknown>>,
    memory?: Readonly<Record<string, unknown>>,
  ): TaskContext {
    return {
      task,
      event: task.event,
      // 图这一轮算出来的变量排在后面：动作节点与图节点必须看到同一份变量，
      // 否则「上游格子抽出了工单号、下游动作的模板里却是空的」——链上看每一步都成功，
      // 只有投递出去的那句话是残的。
      vars: { ...this.varsOf(task), ...(graphVars === undefined ? {} : flattenVars(graphVars)) },
      node: { id: nodeId, kind },
      ports,
      ...(memory === undefined ? {} : { memory }),
      ...(signal === undefined ? {} : { signal }),
      now: this.deps.now(),
      log: line => this.deps.warn(line),
    }
  }

  /**
   * 模板变量：**通用三项**在前，事件自己的变量在后。
   *
   * `title` / `source` / `event` 任何事件都有，所以一条全局兜底规则的文案不必知道
   * 触发它的是邮件还是别的什么——它只说「{source} · {title}」。连接器提供的变量
   * （邮件的 `{from}`、`{subject}`…）覆盖同名的通用项，因为它们更具体。
   * @param task - 任务。
   * @returns 可填充的变量表。
   */
  private varsOf(task: Task): Record<string, string> {
    const label = this.deps.connectors.get(task.connector)?.label ?? task.connector
    return {
      title: task.title,
      source: label,
      event: task.event.type,
      ...task.vars,
    }
  }

  /** 把一个后台链记进 running，好让 `flush` 等它。 */
  private track(work: Promise<void>): void {
    const guarded = work.catch((error: unknown) => {
      this.deps.warn(`任务链失败：${describe(error)}`)
    })
    this.running.add(guarded)
    void guarded.finally(() => { this.running.delete(guarded) })
  }
}

/**
 * 图这一轮算出来的变量，摊成模板能用的字符串表。
 *
 * 图里 `vars` 是 `unknown`（节点产出可以是任意值），模板只认字符串；数字与布尔按字符串
 * 参与替换，剩下的类型跳过——它们没法安全地变成一句话。`__` 开头的键是执行器自己的
 * 内部账（`__actionIndex` 之类），不往模板面上漏。
 */
function flattenVars(graphVars: Readonly<Record<string, unknown>>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(graphVars)) {
    if (key.startsWith('__')) continue
    if (typeof value === 'string') out[key] = value
    else if (typeof value === 'number' || typeof value === 'boolean') out[key] = String(value)
  }
  return out
}

/** 一个抛出物作为一句话。 */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 一轮的状态，一句话。
 *
 * 只给日志和唤醒回执用；看板有自己的措辞（要带按钮与颜色），不共用这份文案。
 * @param phase - 相位。
 * @returns 中文短语。
 */
function phaseLabel(phase: RunPhase | undefined): string {
  if (phase === undefined) return '任务已不存在'
  switch (phase.phase) {
    case 'queued':
      return '排队中'
    case 'running':
      return '执行中'
    case 'waiting':
      return `等待 ${phase.wait.detail}`
    case 'settled':
      return outcomeLabel(phase.outcome)
  }
}

/**
 * 结局，一句话。
 * @param outcome - 结局。
 * @returns 中文短语。
 */
function outcomeLabel(outcome: Outcome): string {
  switch (outcome.kind) {
    case 'succeeded':
      return '已完成'
    case 'skipped':
      return `已跳过（${outcome.reason}）`
    case 'abandoned':
      return outcome.by === 'human' ? '已取消' : '已超时放弃'
    case 'failed':
      return `失败（${outcome.failure.message}）`
  }
}

/**
 * 分类缓存的键。
 *
 * 同一任务 + 同一问法（标签集与提示词都一样）才算同一件事：模型被问的是「从这些标签里
 * 选一个」，标签集变了答案就可能变，不能复用。标签顺序不影响问题本身，排序后再拼。
 * @param taskId - 任务 id。
 * @param labels - 这一条边声明的标签集。
 * @param prompt - 这一条边的提示词。
 * @returns 缓存键。
 */
function classificationKey(
  taskId: string,
  labels: readonly string[] | undefined,
  prompt: string | undefined,
): string {
  return `${taskId}\u0000${[...(labels ?? [])].sort().join('\u0000')}\u0000${prompt ?? ''}`
}

export type { NodeOutcome }
