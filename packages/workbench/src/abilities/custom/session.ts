/**
 * 三条自己造的能力：向会话插话、会话之间转述、等一个会话干完。
 *
 * 它们不是「把宿主的某个工具换个名字」，而是把几个已有服务**组合**成新动词：
 *
 * - `session.interject` = `sessionController.resolveAgent` + `Agent.steer`
 *   （宿主有 steer，插件层一直没有用它；这正是「看见能力」和「用上能力」的差别）
 * - `session.relay` = `sessionQuery.readSurface` + 投递
 * - `session.wait` = 内核的挂起 + 本插件的等待探针
 *
 * 第三条是这次改造的动机：邮件触发的任务 `connector` 是 `mail`，而旧代码只问
 * 触发连接器要 `probeWait`——邮件那里没有，于是「等会话干完」永远等不到，只能等到
 * 超时判失败。现在它既是一个动作，也是一个登记在引擎上的跨连接器探针。
 *
 * @module @free-lzj/dsh-workbench/abilities/custom/session
 */

import { defineAction, shortSessionId } from '@free-lzj/dsh-decision'
import type { ActionNode, ActionOutcome, ActionSpecLike, SuspendSpec, TaskContext, WaitProbe } from '@free-lzj/dsh-decision'
import { milestoneOf, SESSION_WAIT_PREFIX } from '../actions/session.ts'
import {
  describe, failure, portsOf,
  type DshPorts, type DshSessionPort, type SessionQueryLike,
} from '../ports.ts'
import { lastAssistantText, userMessage } from '../../workbench/session-message.ts'

/** 等会话的默认超时（分钟），与 `session` 动作保持一致。 */
const DEFAULT_WAIT_MINUTES = 240

/** 转述默认最多带多少字。 */
export const DEFAULT_RELAY_CHARS = 4000

/** 投递方式。 */
export type DeliverMode = 'steer' | 'followup'

/** 会话 id 的短写法：与看板、日志共用 `shortSessionId`，别再各自 slice。 */
const shortId = shortSessionId

/**
 * 把一段话交给一个会话（不依赖任务上下文的那一半）。
 *
 * 抽出来是给 agent 工具（`session_interject` / `session_relay`）复用：工具调用
 * 不属于任何任务链，没有 `TaskContext`，但「怎么投、投不进去怎么退化」必须是同一份，
 * 否则两处会各自演化出不同的退化语义。
 * @param sessions - 会话端口。
 * @param target - 目标会话。
 * @param text - 要说的话。
 * @param mode - 想要的方式。
 * @param source - 消息出处（宿主会校验它的 `kind`）。
 * @returns 实际用了哪种方式。
 */
export async function deliverVia(
  sessions: DshSessionPort,
  target: string,
  text: string,
  mode: DeliverMode,
  source: Readonly<Record<string, unknown>>,
): Promise<DeliverMode> {
  // 插话那条直接交给 agent（不经过会话端口），消息得在这里造全：宿主只认带
  // `id` 与 `source.kind` 的消息，缺了它写进日志后整条会话读不出来。
  const full = { ...source, ...(mode === 'steer' ? { steer: true } : { followup: true }) }
  if (mode === 'followup') {
    await sessions.followup(target, text, full)
    return 'followup'
  }
  const agent = await sessions.agent(target)
  if (agent === undefined) throw new Error('会话已经不在了')
  const message = userMessage(text, full)
  if (agent.steer !== undefined) {
    agent.steer(message)
    return 'steer'
  }
  // 旧宿主只认 followup：退化成排队投递，别把一句话的事报成失败。
  agent.followup(message)
  return 'followup'
}

/**
 * 动作里的投递：出处记成「哪个任务投的」。
 * @param context - 动作上下文。
 * @param target - 目标会话。
 * @param text - 要说的话。
 * @param mode - 想要的方式。
 * @returns 实际用了哪种方式。
 */
async function deliver(context: TaskContext, target: string, text: string, mode: DeliverMode): Promise<DeliverMode> {
  return await deliverVia(portsOf(context).sessions as DshSessionPort, target, text, mode, {
    plugin: 'workbench',
    task: context.task.id,
  })
}

/** 向会话插话的配置。 */
export interface InterjectSpec extends ActionSpecLike {
  readonly sessionId?: string
  readonly text?: string
  readonly mode?: DeliverMode
}

/** 插一句话。 */
export const interjectAction: ActionNode<InterjectSpec, TaskContext> = defineAction({
  kind: 'session.interject',
  label: '向会话插话',
  sideEffect: true,
  config: {
    sessionId: { type: 'string', label: '目标会话 id', required: true, hint: '要插话的那个会话。' },
    text: { type: 'text', label: '要说的话', template: true, hint: '留空则用事件带来的正文。' },
    mode: {
      type: 'enum',
      label: '投递方式',
      default: 'steer',
      options: [
        { value: 'steer', label: '插到最近一步（正在跑的会话能当场改道）' },
        { value: 'followup', label: '排队等它空闲' },
      ],
      hint: '宿主不支持插话时会自动退化成排队投递。',
    },
  },
  async run(spec, context): Promise<ActionOutcome> {
    const target = spec.sessionId?.trim()
    if (target === undefined || target === '') {
      return failure('session.interject 缺少 sessionId：插话必须写明目标会话', 'config')
    }
    const text = spec.text ?? context.vars['prompt'] ?? ''
    if (text.trim() === '') {
      return failure('session.interject 没有可插的话（规则里没写 text，事件投影里也没有）', 'config')
    }
    const wanted = spec.mode ?? 'steer'
    try {
      const used = await deliver(context, target, text, wanted)
      return {
        ok: true,
        detail: used === 'steer'
          ? `已插话到会话 ${shortId(target)}`
          : `已投递到会话 ${shortId(target)}（宿主不支持插话，退化成排队）`,
        sessionId: target,
        data: { scope: 'workspace', mode: used, sessionId: target, external: true },
      }
    } catch (error: unknown) {
      return failure(`插话到会话 ${shortId(target)} 失败：${describe(error)}`, 'internal')
    }
  },
})

/** 会话间转述的配置。 */
export interface RelaySpec extends ActionSpecLike {
  readonly from?: string
  readonly to?: string
  readonly mode?: DeliverMode
  readonly prefix?: string
  readonly maxChars?: number
}

/** 一次转述要什么。 */
export interface RelayRequest {
  readonly from: string
  readonly to: string
  readonly prefix?: string
  readonly maxChars?: number
}

/** 读出来的转述稿；失败时带上「哪一类」失败，好让任务链区分「重试有用」与「配置不对」。 */
export type RelayPlan =
  | { readonly ok: true; readonly from: string; readonly to: string; readonly text: string; readonly chars: number }
  | { readonly ok: false; readonly reason: string; readonly failure: 'config' | 'transient' }

/**
 * 读源会话的最后回复并加上前缀（不投递）。
 *
 * 用 `readSurface` 而不是 `resolveAgent`：前者读日志、不激活会话，后者会顺手把死会话
 * 拉起来——转述不该有这个副作用。
 * @param query - 会话读服务；没有就是「这个部署读不了会话」。
 * @param request - 从哪、给谁、带多少字。
 * @returns 要投的话，或为什么读不出来。
 */
export async function planRelay(
  query: SessionQueryLike | undefined,
  request: RelayRequest,
): Promise<RelayPlan> {
  const from = request.from.trim()
  const to = request.to.trim()
  if (from === '') return { ok: false, reason: 'session.relay 缺少 from：要写明从哪个会话取结论', failure: 'config' }
  if (to === '') return { ok: false, reason: 'session.relay 缺少 to：要写明交给哪个会话', failure: 'config' }
  if (query === undefined) return { ok: false, reason: '这个部署没有会话读服务（sessionQuery），转述不了', failure: 'config' }
  let text: string | undefined
  try {
    const snapshot = await query.readSurface(from)
    text = lastAssistantText(snapshot.events)
  } catch (error: unknown) {
    return { ok: false, reason: `读会话 ${shortId(from)} 失败：${describe(error)}`, failure: 'transient' }
  }
  if (text === undefined) return { ok: false, reason: `会话 ${shortId(from)} 还没有回复可转`, failure: 'transient' }
  const limit = typeof request.maxChars === 'number' && Number.isInteger(request.maxChars) && request.maxChars > 0
    ? request.maxChars
    : DEFAULT_RELAY_CHARS
  const cut = text.length > limit ? `${text.slice(0, limit)}…（原文 ${String(text.length)} 字，已截断）` : text
  const prefix = request.prefix ?? `来自会话 ${shortId(from)}：`
  return { ok: true, from, to, text: prefix + cut, chars: cut.length }
}

/**
 * 把源会话的最后一条回复转给目标会话。
 *
 * 用 `readSurface` 而不是 `resolveAgent`：前者读日志、不激活会话，后者会顺手把死会话
 * 拉起来——转述不该有这个副作用。
 */
export const relayAction: ActionNode<RelaySpec, TaskContext> = defineAction({
  kind: 'session.relay',
  label: '会话间转述',
  sideEffect: true,
  config: {
    from: { type: 'string', label: '源会话 id', required: true, hint: '从哪个会话取结论。' },
    to: { type: 'string', label: '目标会话 id', required: true, hint: '交给哪个会话。' },
    mode: {
      type: 'enum',
      label: '投递方式',
      default: 'followup',
      options: [
        { value: 'followup', label: '排队等它空闲' },
        { value: 'steer', label: '插到最近一步' },
      ],
    },
    prefix: {
      type: 'string',
      label: '前缀',
      template: true,
      placeholder: '来自会话 …：',
      hint: '留空则用「来自会话 <id>：」。',
    },
    maxChars: { type: 'number', label: '最多带多少字', default: DEFAULT_RELAY_CHARS, hint: '超长截断并注明。' },
  },
  async run(spec, context): Promise<ActionOutcome> {
    const plan = await planRelay(portsOf(context).sessionQuery as SessionQueryLike | undefined, {
      from: spec.from ?? '',
      to: spec.to ?? '',
      ...(spec.prefix === undefined ? {} : { prefix: spec.prefix }),
      ...(spec.maxChars === undefined ? {} : { maxChars: spec.maxChars }),
    })
    if (!plan.ok) return failure(plan.reason, plan.failure)
    try {
      const used = await deliver(context, plan.to, plan.text, spec.mode ?? 'followup')
      return {
        ok: true,
        detail: `已把会话 ${shortId(plan.from)} 的最后回复转给会话 ${shortId(plan.to)}（${String(plan.chars)} 字，${used}）`,
        sessionId: plan.to,
        data: { from: plan.from, to: plan.to, mode: used, chars: plan.chars },
      }
    } catch (error: unknown) {
      return failure(`转给会话 ${shortId(plan.to)} 失败：${describe(error)}`, 'internal')
    }
  },
})

/** 等会话的配置。 */
export interface SessionWaitSpec extends ActionSpecLike {
  readonly sessionId?: string
  readonly minutes?: number
}

/**
 * 造一个「等这个会话干完」的挂起说明。
 * @param sessionId - 目标会话。
 * @param minutes - 超时分钟数；没写或写歪用 {@link DEFAULT_WAIT_MINUTES}。
 * @param now - 现在；跟着任务的时钟走，测试能钉死。
 * @returns 挂起说明。
 */
function waitForSession(sessionId: string, minutes: number | undefined, now: Date): SuspendSpec {
  const timeout = typeof minutes === 'number' && Number.isInteger(minutes) && minutes > 0 ? minutes : DEFAULT_WAIT_MINUTES
  return {
    on: 'event',
    token: `${SESSION_WAIT_PREFIX}${sessionId}`,
    dueAt: new Date(now.getTime() + timeout * 60_000).toISOString(),
    resume: { sessionId },
    detail: `等会话 ${shortId(sessionId)} 干完`,
  }
}

/** 挂起，等一个已有会话跑完。 */
export const waitAction: ActionNode<SessionWaitSpec, TaskContext> = defineAction({
  kind: 'session.wait',
  label: '等会话干完',
  // 不改外部世界：它只是让这条链在这里等。
  sideEffect: false,
  config: {
    sessionId: { type: 'string', label: '要等的会话 id', required: true, hint: '通常是上一步 session 动作建出来的。' },
    minutes: { type: 'number', label: '最长等多久（分钟）', default: DEFAULT_WAIT_MINUTES, hint: '到点判失败并留下原因。' },
  },
  async run(spec, context): Promise<ActionOutcome> {
    const target = spec.sessionId?.trim()
    if (target === undefined || target === '') {
      return failure('session.wait 缺少 sessionId：要写明等哪个会话', 'config')
    }
    // 人点「继续」放行（`human:` 令牌）：回到等待，别把「放行」当成「它报完成」。
    if (context.signal?.['sessionId'] === target && typeof context.signal['token'] === 'string' && !context.signal['token'].startsWith(SESSION_WAIT_PREFIX)) {
      const wait = waitForSession(target, spec.minutes, context.now)
      return { ok: true, detail: wait.detail, sessionId: target, data: { sessionId: target, resumed: true, rearmed: true }, wait }
    }
    // 这次唤醒就是它报了里程碑：直接往下走，不再挂一次。
    if (context.signal?.['sessionId'] === target) {
      const report = milestoneOf(context.signal)
      if (report.failed) {
        return {
          ok: false,
          message: report.detail === '' ? `会话 ${shortId(target)} 报告这一格没做成` : report.detail,
          failure: 'transient',
          sessionId: target,
          data: { sessionId: target, resumed: true, milestone: 'failed' },
        }
      }
      return {
        ok: true,
        detail: report.detail === '' ? `会话 ${shortId(target)} 报了完成` : report.detail,
        sessionId: target,
        data: { sessionId: target, resumed: true, milestone: 'done' },
        ...(Object.keys(report.output).length === 0 ? {} : { output: report.output }),
      }
    }
    // 已经报过完成的会话就别挂起了（问一次很便宜，挂一轮是 15 秒起）。
    const since = context.task.phase.phase === 'waiting' ? context.task.phase.since : undefined
    const verdict = await (portsOf(context).sessions as DshSessionPort).probe(target, since).catch(() => undefined)
    if (verdict?.ready === true) {
      return { ok: true, detail: `会话 ${shortId(target)} 本来就干完了`, sessionId: target, data: { sessionId: target, ready: true } }
    }
    const wait = waitForSession(target, spec.minutes, context.now)
    return { ok: true, detail: wait.detail, sessionId: target, data: { sessionId: target }, wait }
  },
})

/**
 * 「等会话干完」的跨连接器探针。
 *
 * 引擎先问任务自己的连接器，问不出来再问这里登记的探针——邮件/工单触发的任务就是靠
 * 这条通路醒来的。
 * @param ports - 端口袋子（与连接器共用同一个实例，探视缓存才是同一份）。
 * @returns 探针。
 */
export function sessionWaitProbe(ports: DshPorts): WaitProbe {
  const sessions = ports.sessions as DshSessionPort
  return {
    id: 'session',
    prefix: SESSION_WAIT_PREFIX,
    async probe(wait, task) {
      // 只认自己那类等待：别的令牌（工单回信、邮件回信）让提供方回答。
      if (!wait.token.startsWith(SESSION_WAIT_PREFIX)) return undefined
      const sessionId = wait.token.slice(SESSION_WAIT_PREFIX.length)
      // 只看「这次等待开始之后」发生的停止：上一轮被停过、人又让会话继续跑了的，
      // 不该让下一次等待一上来就判成停止。
      // 契约上 `task` 一定有 `phase`，但探针也被单测直接调用；读不到就当「不知道开始时间」，
      // 那只会让「停止」这条判据更保守（不认历史停止），不会凭空判完成。
      const phase = (task as { readonly phase?: { readonly phase?: string; readonly since?: string } } | undefined)?.phase
      const since = phase?.phase === 'waiting' ? phase.since : undefined
      const verdict = await sessions.probe(sessionId, since)
      return {
        ready: verdict.ready,
        // 状态要一直报出来，不只在 ready 时：执行器靠 running 给等待续期，
        // 否则跑得久的会话到点就被判失败。
        ...(verdict.status === undefined ? {} : { status: verdict.status }),
        // 停止是明确事实：执行器据此把这一格转成人处理，不判完成、也不判超时失败。
        ...(verdict.stop === undefined
          ? {}
          : { stopped: { reason: verdict.stop.reason, detail: verdict.detail, at: verdict.stop.at } }),
        ...(verdict.ready
          ? { payload: { sessionId, ...(verdict.status === undefined ? {} : { status: verdict.status }) } }
          : {}),
      }
    },
  }
}
