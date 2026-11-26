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
 * @module @free-lzj/dsh-console/abilities/custom/session
 */

import { defineAction, shortSessionId } from '@free-lzj/dsh-decision'
import type { ActionNode, ActionOutcome, ActionSpecLike, SuspendSpec, TaskContext, WaitProbe } from '@free-lzj/dsh-decision'
import { SESSION_WAIT_PREFIX } from '../actions/session.ts'
import {
  describe, failure, lastAssistantText, portsOf, userMessage,
  type DshPorts, type DshSessionPort, type SessionQueryLike,
} from '../ports.ts'

/** 等会话的默认超时（分钟），与 `session` 动作保持一致。 */
const DEFAULT_WAIT_MINUTES = 240

/** 转述默认最多带多少字。 */
const DEFAULT_RELAY_CHARS = 4000

/** 投递方式。 */
export type DeliverMode = 'steer' | 'followup'

/** 会话 id 的短写法：与看板、日志共用 `shortSessionId`，别再各自 slice。 */
const shortId = shortSessionId

/**
 * 把一段话交给一个会话。
 *
 * `steer` 是「插到最近一步之前」，`followup` 是「排队等它空闲」。宿主没有
 * `steer` 时**退化成 followup 而不是失败**：话还是送到了，只是晚一点。
 * @param context - 动作上下文。
 * @param target - 目标会话。
 * @param text - 要说的话。
 * @param mode - 想要的方式。
 * @returns 实际用了哪种方式。
 */
async function deliver(context: TaskContext, target: string, text: string, mode: DeliverMode): Promise<DeliverMode> {
  const sessions = portsOf(context).sessions as DshSessionPort
  // 插话那条直接交给 agent（不经过会话端口），消息得在这里造全：宿主只认带
  // `id` 与 `source.kind` 的消息，缺了它写进日志后整条会话读不出来。
  const source = {
    plugin: 'console',
    task: context.task.id,
    ...(mode === 'steer' ? { steer: true } : { followup: true }),
  }
  if (mode === 'followup') {
    await sessions.followup(target, text, source)
    return 'followup'
  }
  const agent = await sessions.agent(target)
  if (agent === undefined) throw new Error('会话已经不在了')
  const message = userMessage(text, source)
  if (agent.steer !== undefined) {
    agent.steer(message)
    return 'steer'
  }
  // 旧宿主只认 followup：退化成排队投递，别把一句话的事报成失败。
  agent.followup(message)
  return 'followup'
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
    const from = spec.from?.trim()
    const to = spec.to?.trim()
    if (from === undefined || from === '') return failure('session.relay 缺少 from：要写明从哪个会话取结论', 'config')
    if (to === undefined || to === '') return failure('session.relay 缺少 to：要写明交给哪个会话', 'config')
    const query = portsOf(context).sessionQuery
    if (query === undefined) {
      return failure('这个部署没有会话读服务（sessionQuery），转述不了', 'config')
    }
    let text: string | undefined
    try {
      const snapshot = await (query as SessionQueryLike).readSurface(from)
      text = lastAssistantText(snapshot.events)
    } catch (error: unknown) {
      return failure(`读会话 ${shortId(from)} 失败：${describe(error)}`, 'transient')
    }
    if (text === undefined) {
      return failure(`会话 ${shortId(from)} 还没有回复可转`, 'transient')
    }
    const limit = typeof spec.maxChars === 'number' && Number.isInteger(spec.maxChars) && spec.maxChars > 0
      ? spec.maxChars
      : DEFAULT_RELAY_CHARS
    const cut = text.length > limit ? `${text.slice(0, limit)}…（原文 ${String(text.length)} 字，已截断）` : text
    const prefix = spec.prefix ?? `来自会话 ${shortId(from)}：`
    try {
      const used = await deliver(context, to, prefix + cut, spec.mode ?? 'followup')
      return {
        ok: true,
        detail: `已把会话 ${shortId(from)} 的最后回复转给会话 ${shortId(to)}（${String(cut.length)} 字，${used}）`,
        sessionId: to,
        data: { from, to, mode: used, chars: cut.length },
      }
    } catch (error: unknown) {
      return failure(`转给会话 ${shortId(to)} 失败：${describe(error)}`, 'internal')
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
    // 这次唤醒就是它跑完了：直接往下走，不再挂一次。
    if (context.signal?.['sessionId'] === target) {
      return { ok: true, detail: `会话 ${shortId(target)} 已经跑完`, sessionId: target, data: { sessionId: target, resumed: true } }
    }
    // 已经干完的会话就别挂起了（问一次很便宜，挂一轮是 15 秒起）。
    const verdict = await (portsOf(context).sessions as DshSessionPort).probe(target).catch(() => undefined)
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
    async probe(wait) {
      // 只认自己那类等待：别的令牌（工单回信、邮件回信）让提供方回答。
      if (!wait.token.startsWith(SESSION_WAIT_PREFIX)) return undefined
      const sessionId = wait.token.slice(SESSION_WAIT_PREFIX.length)
      const verdict = await sessions.probe(sessionId)
      return {
        ready: verdict.ready,
        // 状态要一直报出来，不只在 ready 时：执行器靠 running 给等待续期，
        // 否则跑得久的会话到点就被判失败。
        ...(verdict.status === undefined ? {} : { status: verdict.status }),
        ...(verdict.ready
          ? { payload: { sessionId, ...(verdict.status === undefined ? {} : { status: verdict.status }) } }
          : {}),
      }
    },
  }
}
