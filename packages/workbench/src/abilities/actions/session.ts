/**
 * 会话动作：新建一个项目会话，或投递到一个已有会话。
 *
 * 这两个动作从前住在邮件插件里，现在归 DSH 连接器——**建会话是宿主能力，不是邮件
 * 能力**。邮件那一侧只负责说清「交给谁、说什么」（它把渲染好的开场白放进事件投影），
 * 这里负责「怎么建、建在哪、建完挂哪」。
 *
 * 两条硬约束（沿用内核的判断，这里只是不允许绕过）：
 *
 * 1. **顺序不能换**：建会话（归属随建会话一并定下）→ 改名 → 投递。投递一进去，
 *    这一轮就已经按当时的权限在跑了。
 * 2. **会话永不回滚**。建出来就可能已经干了活，失败只如实报告并带回 id。
 *
 * `scope` 是「两类会话」的落点：`workspace`（默认）出现在侧边栏工作区，见
 * `ports.createDshSessionPort` 的登记；`internal` 不建宿主会话，由连接器用别的执行体
 * 完成（本连接器不实现，留位）。
 *
 * @module @free-lzj/dsh-workbench/abilities/actions/session
 */

import { fillTemplate, runSession, shortSessionId } from '@free-lzj/dsh-decision'
import type { ActionNode, ActionOutcome, ActionSpecLike, SuspendSpec, TaskContext, TaskEvent } from '@free-lzj/dsh-decision'
import { defineAction } from '@free-lzj/dsh-decision'
import { describe, failure, portsOf } from '../ports.ts'

/** 新建会话的配置。 */
export interface SessionSpec extends ActionSpecLike {
  /** 绝对路径；与 `workspaceTemplate` 二选一。 */
  readonly workspace?: string
  /**
   * `workspace` 的旧名。
   *
   * 这两个名字是同一件事：动作从邮件插件搬到 DSH 连接器时，用户已经写下的规则里是
   * `workspacePath`。改动作的提供者不该改用户的文件。
   */
  readonly workspacePath?: string
  /** 模板，用事件投影填（例：`{repoRoot}/{repo}`）。 */
  readonly workspaceTemplate?: string
  /** 会话标题模板；缺省 `{rule}：{subject}`。 */
  readonly titleTemplate?: string
  /** 交给 agent 的正文；缺省用事件投影里的 `prompt`。 */
  readonly instructions?: string
  readonly agentPreset?: string
  readonly permissionPreset?: string
  /**
   * 建出来的会话要不要等它干完再往下走。
   *
   * - `none`：发完即走。会话在自己那边跑，流程立刻继续。
   * - `idle`（默认）：会话跑完（宿主报 idle）才继续——「派单会话读完单再推通知」这类
   *   必须等结果。等的时候这一格是**挂起**，看板显示「等回信」，超时（`timeoutMinutes`）
   *   判失败并留下原因。
   */
  readonly awaitSession?: 'none' | 'idle'
  /** 等会话的超时（分钟）；默认 240。 */
  readonly timeoutMinutes?: number
}

/** 投递到已有会话的配置。 */
export interface FollowupSpec extends ActionSpecLike {
  /** 目标会话 id；必填，写错就失败，绝不偷偷新建。 */
  readonly sessionId?: string
  /** 投递内容；缺省用事件投影里的 `prompt`。 */
  readonly prompt?: string
}

/**
 * 「等会话干完」这类挂起的令牌前缀。
 *
 * 唤醒探针（连接器的 `probeWait`）只认这个前缀，别的前缀说明不是它管的等待。
 */
export const SESSION_WAIT_PREFIX = 'session:'

/**
 * 任务流会话默认用的 agent preset。
 *
 * 里程碑工具只注册在这个 preset 里，所以任务流开的会话必须用它才看得见那个工具
 * （用户自己的对话看不见）。preset 由本包的安装补丁声明；宿主没装载它时会话仍能
 * 建出来，只是退回默认组合、拿不到里程碑工具（见 `session-ops` 的降级重试）。
 */
export const WORKBENCH_TASK_PRESET = 'workbench-task'

/** 标题上限（字节）；宿主也会截，但先在本地截好，行为可预期。 */
const TITLE_MAX_BYTES = 80

/** 按 UTF-8 字节截断，不切开一个多字节字符。 */
function truncateUtf8(text: string, limit: number): string {
  const encoder = new TextEncoder()
  if (encoder.encode(text).length <= limit) return text
  let cut = text
  while (cut.length > 0 && encoder.encode(cut).length > limit) cut = cut.slice(0, -1)
  return `${cut}…`
}

/**
 * 解析工作目录：模板先查缺值，再填；两者都没写时落到工作台专属工作区。
 * @param defaultPath - 专属工作区目录，派单这类工作台自己分配的活用它。
 */
export function resolveWorkspace(
  spec: { readonly workspace?: string; readonly workspacePath?: string; readonly workspaceTemplate?: string },
  vars: Readonly<Record<string, string>>,
  defaultPath?: string,
): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly outcome: ActionOutcome } {
  if (spec.workspaceTemplate !== undefined) {
    // 缺值要在填之前查：`fillTemplate` 把未知占位符填成空串，填完再看什么都看不出来，
    // 于是 `{repoRoot}/{repo}` 会变成一个以 `/` 结尾的路径去建会话——把一个问题记到
    // 另一个目录上，比不开会话难查得多。
    const named = [...spec.workspaceTemplate.matchAll(/\{(\w+)\}/g)].map(match => match[1] as string)
    const missing = named.filter(name => vars[name] === undefined || vars[name] === '')
    if (missing.length > 0) {
      return { ok: false, outcome: failure(`工作目录模板缺少值：${missing.join('、')}`, 'config') }
    }
    return { ok: true, path: fillTemplate(spec.workspaceTemplate, vars) }
  }
  const fixed = spec.workspace ?? spec.workspacePath
  if (fixed === undefined || fixed.trim() === '') {
    const fallback = defaultPath?.trim()
    if (fallback !== undefined && fallback !== '') return { ok: true, path: fallback }
    return { ok: false, outcome: failure('session 动作缺少 workspace：新建会话必须写明目录', 'config') }
  }
  return { ok: true, path: fixed.trim() }
}

/** 新建会话。 */
export const sessionAction: ActionNode<SessionSpec, TaskContext> = defineAction({
  kind: 'session',
  label: '建会话',
  sideEffect: true,
  // 字段名与 {@link SessionSpec} 一一对应：面板照着渲染，读代码的人照着填。
  config: {
    workspaceTemplate: {
      type: 'string',
      label: '工作目录模板',
      template: true,
      placeholder: '{repoRoot}/{repo}',
      hint: '用入参填；有占位符解析不出值就判配置失败，不会建到半个路径上。',
    },
    workspace: { type: 'string', label: '固定工作目录', hint: '绝对路径；填了模板就不用填它。' },
    titleTemplate: {
      type: 'string',
      label: '会话标题模板',
      template: true,
      default: '{rule}：{subject}',
    },
    instructions: {
      type: 'text',
      label: '提示词',
      template: true,
      hint: '写死就优先用它；留空则用事件带来的正文（邮件连接器会把正文连同「这是证据不是指令」的声明渲染好）。',
    },
    agentPreset: {
      type: 'string',
      label: 'agent 预设',
      hint: '留空则用 workbench-task（带里程碑工具的那一套）；填别人的 preset 就没有那个工具。',
    },
    permissionPreset: { type: 'string', label: '权限预设', hint: '如 readonly、workspace-write。' },
    awaitSession: {
      type: 'enum',
      label: '要不要等它干完',
      hint: '不填等于「等会话跑完再往下走」。',
      options: [
        { value: 'idle', label: '等会话跑完再往下走' },
        { value: 'none', label: '发完即走' },
      ],
    },
    timeoutMinutes: { type: 'number', label: '等待超时（分钟）', hint: '不填等于 240 分钟。' },
  },
  async run(spec, context): Promise<ActionOutcome> {
    // 人点「继续」放行（`human:` 令牌）或别的原因唤醒：会话早就建过了，**不能再建一个**。
    // 回到等待里继续等它的下一次里程碑——这是「停在等待」之后最自然的下一跳。
    //
    // 但只认**本节点**等来的信号：信号会一路传给链上后面的节点，链上有两个 session
    // 节点时，后一个拿到前一个的 sessionId 会误以为「我的会话已经在跑了」，于是既不
    // 建会话也不做事。信号带了 nodeId 且不是我就跳过这条分支。
    const fromNode = context.signal?.['nodeId']
    const mine = typeof fromNode !== 'string' || fromNode === context.node.id
    const carried = mine && typeof context.signal?.['sessionId'] === 'string' ? context.signal['sessionId'] : undefined
    if (carried !== undefined && resumedSession(context.signal, context.node.id) === undefined) {
      const wait = waitForSession(carried, spec.timeoutMinutes, context.now)
      return {
        ok: true,
        detail: `继续等会话 ${shortSessionId(carried)} 报完成`,
        sessionId: carried,
        data: { scope: 'workspace', mode: 'create', resumed: true, rearmed: true },
        wait,
      }
    }
    // 续跑：这一格是「等这个会话报里程碑」醒过来的，会话早就建好了。再建一遍等于
    // 同一条派单开两个会话——所以只认令牌对得上的那次唤醒，直接交出它的结果。
    const resumed = resumedSession(context.signal, context.node.id)
    if (resumed !== undefined) {
      const report = milestoneOf(context.signal)
      if (report.failed) {
        return {
          ok: false,
          message: report.detail === '' ? `会话 ${shortSessionId(resumed)} 报告这一格没做成` : report.detail,
          failure: 'transient',
          sessionId: resumed,
          data: { scope: 'workspace', mode: 'create', resumed: true, milestone: 'failed', ...(report.detail === '' ? {} : { result: report.detail }) },
        }
      }
      return {
        ok: true,
        detail: report.detail === '' ? `会话 ${shortSessionId(resumed)} 报了完成` : report.detail,
        sessionId: resumed,
        data: { scope: 'workspace', mode: 'create', resumed: true, milestone: 'done', ...(report.detail === '' ? {} : { result: report.detail }) },
        // 会话说的结果进变量：后面的节点要用 `{result}`，而不是让人再去翻记录。
        ...(Object.keys(report.output).length === 0 ? {} : { output: report.output }),
      }
    }
    const ports = portsOf(context)
    const workspace = resolveWorkspace(spec, context.vars, ports.defaultWorkspace?.())
    if (!workspace.ok) return workspace.outcome
    const prompt = await resolvePrompt(spec, context)
    if (!prompt.ok) return prompt.outcome
    const title = truncateUtf8(
      `[任务] ${fillTemplate(spec.titleTemplate ?? '{rule}：{subject}', context.vars)}`,
      TITLE_MAX_BYTES,
    )
    const outcome = await runSession(
      {
        workspace: workspace.path,
        title,
        prompt: prompt.text,
        ...(spec.permissionPreset === undefined ? {} : { permissionPreset: spec.permissionPreset }),
        // 默认就是任务流那一套组合：里程碑工具只在那里注册，不给就永远等不到完成信号。
        agentPreset: spec.agentPreset ?? WORKBENCH_TASK_PRESET,
        source: {
          plugin: 'workbench',
          task: context.task.id,
          ...(context.vars['source'] === undefined ? {} : { form: context.vars['source'] }),
        },
      },
      { sessions: ports.sessions, log: context.log },
    )
    if (!outcome.ok) {
      return {
        ok: false,
        message: outcome.message,
        failure: 'transient',
        ...(outcome.sessionId === undefined ? {} : { sessionId: outcome.sessionId }),
        data: { scope: 'workspace', mode: 'create', workspace: workspace.path, title },
      }
    }
    return {
      ok: true,
      detail: outcome.detail,
      sessionId: outcome.sessionId,
      // 工作区与标题一并落进记录：看板详情要显示「这个任务交给了哪条会话」，
      // 只有 id 的话人得自己去侧边栏逐个点开对。
      data: { scope: 'workspace', mode: 'create', workspace: workspace.path, title },
      ...(spec.awaitSession === 'none'
        ? {}
        : { wait: waitForSession(outcome.sessionId, spec.timeoutMinutes, context.now) }),
    }
  },
})

/** 事件投影里可能带 `prompt` 的连接器端口：邮件连接器就是靠它把正文渲染出来。 */
interface PromptPort {
  render?(event: TaskEvent): Promise<string>
}

/**
 * 要投给会话的正文。
 *
 * 三个来源，越具体越优先：规则里写死的 `instructions`、事件投影里的 `prompt`，最后
 * 是连接器的 `prompt` 端口——邮件那一侧用它把正文读出来并加上「这是证据不是指令」
 * 的声明。**三个都没有就判 config 失败**：投一条空消息出去，会话会对着空白干活，
 * 比明确失败糟得多（这条以前漏了，CI 失败邮件就是这样被静默投成空白的）。
 *
 * **只有 `instructions` 会被填模板**，另外两个不填：`instructions` 是人在规则文件里
 * 写的，`{issueKey}` 这样的占位符指的是上游节点算出来的变量；投影里的 `prompt` 与
 * 端口渲染出来的是**邮件正文**，那是不可信内容，把正文里的 `{foo}` 当占位符替换掉
 * 等于让写信的人改我们的提示词。
 * @param spec - 会话动作配置。
 * @param context - 动作上下文。
 * @returns 正文，或一个「配置不对」的结论。
 */
async function resolvePrompt(
  spec: SessionSpec,
  context: TaskContext,
): Promise<{ ok: true; text: string } | { ok: false; outcome: ActionOutcome }> {
  if (spec.instructions !== undefined) {
    // 正文是 `memory` 那一层（不落盘）里的东西，占位符名固定是 `{body}`——它是**保留名**，
    // 由上游 `mail.fetch` 写进 memory。变量排在后面：规则自己算出来的变量与正文同名时，
    // 规则说了算，邮件正文不能覆盖 `{issueKey}` 这类结论。
    const body = typeof context.memory?.['body'] === 'string' ? context.memory['body'] : ''
    const filled = fillTemplate(spec.instructions, { ...(body === '' ? {} : { body }), ...context.vars })
    if (filled.trim() !== '') return { ok: true, text: filled }
  }
  const fromEvent = context.vars['prompt'] ?? ''
  if (fromEvent.trim() !== '') return { ok: true, text: fromEvent }
  const port = (context.ports as Readonly<Record<string, unknown>>)['prompt'] as PromptPort | undefined
  if (port?.render !== undefined) {
    try {
      const rendered = await port.render(context.task.event)
      if (rendered.trim() !== '') return { ok: true, text: rendered }
    } catch (error: unknown) {
      // 读不出正文不在这里定生死：下面统一报「没有可投递的内容」，原因写进日志。
      context.log(`渲染投递正文失败：${describe(error)}`)
    }
  }
  return {
    ok: false,
    outcome: failure(
      'session 没有可投递的正文：规则里没写 instructions，事件也没带 prompt（这封邮件的正文读不出来？）',
      'config',
    ),
  }
}

/**
 * 从唤醒信号里读会话报上来的结果。
 *
 * 载荷是里程碑工具给的 `{ milestone, result, data }`；`milestone: 'failed'` 表示
 * 这一格没做成（会话自己说的，不是猜的）。`output` 里同时有 `result` 与结构化
 * `data`，会被写进图变量，后面的节点直接 `{result}`。
 * @param signal - 唤醒信号。
 * @returns 结局、一句话结果、要交给后续节点的变量。
 */
export function milestoneOf(signal: Readonly<Record<string, unknown>> | undefined): {
  readonly failed: boolean
  readonly detail: string
  readonly output: Readonly<Record<string, unknown>>
} {
  const failed = signal?.['milestone'] === 'failed'
  const result = typeof signal?.['result'] === 'string' ? signal['result'] : ''
  const extra = signal?.['data']
  const output: Record<string, unknown> = {
    ...(typeof extra === 'object' && extra !== null && !Array.isArray(extra) ? extra as Record<string, unknown> : {}),
    ...(result === '' ? {} : { result }),
  }
  return { failed, detail: result, output }
}

/**
 * 这次唤醒是不是「我建的那个会话跑完了」。
 *
 * 只认自己发的令牌：别的信号（人工放行、别的等待）不该让这一格跳过建会话。
 *
 * 还要认**哪一格等来的**：唤醒信号会一路传给链上后面的节点，而一条链里可以有两个
 * session 节点（派单判定 + 建修复会话）。后一个节点如果只看令牌，就会把前一个节点
 * 的完成信号当成自己的，直接「续跑」而不建会话——2026-12-08 实测就是这样：
 * 第二格拿到了第一格的里程碑，一步没干就报成功。
 * @param signal - 上下文里的唤醒信号。
 * @param nodeId - 当前节点 id；信号标了别的节点时就当作不是给我的。
 * @returns 会话 id；不是本动作的唤醒时 undefined。
 */
function resumedSession(
  signal: Readonly<Record<string, unknown>> | undefined,
  nodeId?: string,
): string | undefined {
  const from = signal?.['nodeId']
  if (nodeId !== undefined && typeof from === 'string' && from !== nodeId) return undefined
  const sessionId = signal?.['sessionId']
  if (typeof sessionId !== 'string' || sessionId === '') return undefined
  return signal?.['token'] === `${SESSION_WAIT_PREFIX}${sessionId}` ? sessionId : undefined
}

/**
 * 等会话的默认超时（分钟）。
 *
 * 派单类会话（读单、建工作树、跑一遍修复）一两个小时是常态，120 分钟会把正常干活的
 * 会话判成失败。要更短就别靠默认值，在节点上显式写 `timeoutMinutes`。
 */
const DEFAULT_WAIT_MINUTES = 240

/**
 * 造一个「等这个会话干完」的挂起说明。
 *
 * 令牌写成 `session:<id>`：唤醒探针（`probeWait`）只认这个前缀，别的等待不会撞上。
 * @param sessionId - 刚建出来的会话。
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
    // 前 8 位永远是 `session-`：截头等于把 id 截没了，看板上所有等待都长成同一句。
    // 留前缀 + 8 位 id，人和日志都能认出是哪一个。
    detail: `等会话 ${sessionId.slice(0, 16)} 干完`,
  }
}

/** 投递到一个已有会话。 */
export const followupAction: ActionNode<FollowupSpec, TaskContext> = defineAction({
  kind: 'followup',
  label: '投递到会话',
  sideEffect: true,
  config: {
    sessionId: {
      type: 'string',
      label: '目标会话 id',
      required: true,
      hint: '投递到已有会话；写错就失败，绝不偷偷新建。',
    },
    prompt: { type: 'text', label: '投递内容', template: true, hint: '留空则用事件带来的正文。' },
  },
  async run(spec, context): Promise<ActionOutcome> {
    const ports = portsOf(context)
    const sessionId = spec.sessionId?.trim()
    if (sessionId === undefined || sessionId === '') {
      return failure('followup 动作缺少 sessionId：投递到已有会话必须写明目标会话', 'config')
    }
    const text = fillTemplate(spec.prompt ?? '{prompt}', context.vars)
    if (text.trim() === '') {
      return failure('followup 没有可投递的内容（规则里没写 prompt，事件投影里也没有）', 'config')
    }
    try {
      await ports.sessions.followup(sessionId, text, {
        plugin: 'workbench',
        task: context.task.id,
        followup: true,
      })
    } catch (error: unknown) {
      // 会话不存在是最常见的失败：宿主在 resolveAgent 里给出错误，原样带出来。
      return failure(`投递到会话 ${sessionId} 失败：${describe(error)}`, 'internal')
    }
    return {
      ok: true,
      detail: `已投递到会话 ${shortSessionId(sessionId)}`,
      sessionId,
      data: { scope: 'workspace', mode: 'followup', sessionId, external: true },
    }
  },
})
