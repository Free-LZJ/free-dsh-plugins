/**
 * DSH 连接器：内置，但**不是特例**。
 *
 * 它注册的东西与第三方连接器完全同一套接口：一个触发器（工作台工具调用）、十个
 * 动作（七个旧名：会话、投递、通知、脚本、MCP、HTTP、大模型；三个本插件造的：
 * 插话、转述、等会话）、一组端口。工作台核心不认识「DSH」这个词，就像它不认识「邮件」。
 *
 * 动作 kind 沿用旧名，所以已有规则文件不用改——变的只是这些动作现在由谁提供。
 * 三个新 kind 用点号命名（`session.interject`），因为它们属于「会话」这一族，
 * 和旧的 `session` 排在一起看才知道是一套。
 *
 * **这个连接器由工作台自己注册**（见 `../index.ts` 的 `apply`），但它与第三方连接器
 * 走同一条注册通路——内置说的是「随包一起装进来」，不是「有特权」。
 *
 * @module @free-lzj/dsh-workbench/abilities/connector
 */

import { clamped, stringList } from '@free-lzj/dsh-decision'
import type { ActionNode, ActionSpecLike, TaskConnector, TaskContext, TaskTrigger } from '@free-lzj/dsh-decision'
import { capabilityActions } from './actions/generic.ts'
import { paramsOf } from './catalog/params.ts'
import { followupAction, sessionAction } from './actions/session.ts'
import { CUSTOM_ABILITY_IDS, customActions, customAbilityOf, sessionWaitProbe, type CustomAbility } from './custom/index.ts'
import { createDshFlowNodes } from './nodes.ts'
import { createDshPorts, type DshPorts, type ServiceLookup } from './ports.ts'

/** 历史上就有的七个动作 kind；规则文件里已经写了它们，改不得。 */
const LEGACY_ACTIONS = ['session', 'followup', 'notify', 'script', 'mcp', 'http', 'llm'] as const

/** 本连接器提供的动作 kind：七个旧名加三个自定义能力。 */
export const DSH_ACTIONS = [...LEGACY_ACTIONS, ...CUSTOM_ABILITY_IDS] as const

/** 一个 kind 是不是本连接器的。 */
export function isDshAction(kind: string): boolean {
  return (DSH_ACTIONS as readonly string[]).includes(kind)
}

/** 从一条原始配置里取一个清洗过的字符串。 */
function field(record: Readonly<Record<string, unknown>>, key: string, limit = 4000): string | undefined {
  return clamped(record[key], limit)
}

/** 编排字段：显式延迟，原样透传。 */
function orchestration(record: Readonly<Record<string, unknown>>): Partial<ActionSpecLike> {
  const delay = record['delaySeconds']
  return {
    ...(typeof delay === 'number' && Number.isInteger(delay) && delay >= 0 ? { delaySeconds: delay } : {}),
  }
}

/**
 * 把规则文件里的一段 `then` 收成 DSH 连接器的动作配置。
 *
 * 只认自己的十个 kind；别人的返回 undefined——这是多连接器共用一份规则文件的前提。
 * @param input - 规则文件里的原始值。
 * @returns 动作配置，或 undefined（不是本连接器的动作 / 写歪了）。
 */
export function normalizeDshAction(input: unknown): ActionSpecLike | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined
  const record = input as Record<string, unknown>
  const kind = field(record, 'kind', 40)
  if (kind === undefined || !isDshAction(kind)) return undefined
  const base = { kind, ...orchestration(record) }
  // 三条自定义能力用点号 id 直接当 kind：字段按它们自己声明的参数收，
  // 以后再加能力只需要往登记表里加一条，不用回到这里补 case。
  const ability = customAbilityOf(kind)
  if (ability !== undefined) return { ...base, ...customFields(ability, record) }
  switch (kind) {
    case 'session':
      return {
        ...base,
        ...optional('workspace', field(record, 'workspace', 1000)),
        ...optional('workspacePath', field(record, 'workspacePath', 1000)),
        ...optional('workspaceTemplate', field(record, 'workspaceTemplate', 1000)),
        ...optional('titleTemplate', field(record, 'titleTemplate', 200)),
        ...optional('instructions', field(record, 'instructions', 8000)),
        ...optional('agentPreset', field(record, 'agentPreset', 120)),
        ...optional('permissionPreset', field(record, 'permissionPreset', 120)),
        ...(record['awaitSession'] === 'none' || record['awaitSession'] === 'idle'
          ? { awaitSession: record['awaitSession'] }
          : {}),
        ...(typeof record['timeoutMinutes'] === 'number'
          && Number.isInteger(record['timeoutMinutes'])
          && record['timeoutMinutes'] > 0
          ? { timeoutMinutes: record['timeoutMinutes'] }
          : {}),
      }
    case 'followup':
      return {
        ...base,
        ...optional('sessionId', field(record, 'sessionId', 200)),
        ...optional('prompt', field(record, 'prompt', 8000)),
      }
    case 'notify': {
      const tone = record['tone']
      return {
        ...base,
        ...optional('title', field(record, 'title', 200)),
        ...optional('body', field(record, 'body', 1000)),
        ...optional('link', field(record, 'link', 1000)),
        ...(tone === 'info' || tone === 'success' || tone === 'warn' || tone === 'error' ? { tone } : {}),
      }
    }
    case 'script':
      return {
        ...base,
        ...optional('command', field(record, 'command', 1000)),
        ...optional('cwd', field(record, 'cwd', 1000)),
        ...(Array.isArray(record['args']) ? { args: stringList(record['args'], 1000) ?? [] } : {}),
      }
    case 'mcp':
      return {
        ...base,
        ...optional('tool', field(record, 'tool', 200)),
        ...(typeof record['input'] === 'object' && record['input'] !== null && !Array.isArray(record['input'])
          ? { input: record['input'] as Readonly<Record<string, unknown>> }
          : {}),
      }
    case 'http':
      return {
        ...base,
        ...optional('url', field(record, 'url', 2000)),
        ...optional('method', field(record, 'method', 20)),
      }
    case 'llm': {
      const maxTokens = record['maxTokens']
      return {
        ...base,
        ...optional('prompt', field(record, 'prompt', 8000)),
        ...optional('system', field(record, 'system', 4000)),
        ...optional('model', field(record, 'model', 200)),
        ...(typeof maxTokens === 'number' && Number.isInteger(maxTokens) && maxTokens > 0 ? { maxTokens } : {}),
      }
    }
    default:
      return undefined
  }
}

/**
 * 按能力声明收一条自定义能力的配置。
 *
 * 只收它自己声明过的参数名：规则文件里多写的字段一律丢掉，免得拼错一个名字
 * 之后动作拿到一个不属于它的字段、又不报错。
 * @param ability - 那条能力。
 * @param record - 规则文件里的原始值。
 * @returns 收好的字段。
 */
function customFields(ability: CustomAbility, record: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const spec: Record<string, unknown> = {}
  // 参数表从动作的 `config` 现取：登记表里不再各留一份，抄两遍就会漂。
  for (const param of paramsOf(ability.action.config)) {
    const raw = record[param.name]
    if (raw === undefined) continue
    if (param.type === 'number') {
      const value = typeof raw === 'number' ? raw : Number(raw)
      if (Number.isInteger(value) && value >= 0) spec[param.name] = value
      continue
    }
    // 一段话（text 类型、或名字就叫 text 的）留 8000 字，标识与枚举留 1000。
    const value = clamped(raw, param.type === 'text' || param.name === 'text' ? 8000 : 1000)
    if (value !== undefined) spec[param.name] = value
  }
  return spec
}

/** 省略 undefined 字段，配合 `exactOptionalPropertyTypes`。 */
function optional<K extends string>(key: K, value: string | undefined): Record<K, string> | Record<string, never> {
  return value === undefined ? {} : { [key]: value } as Record<K, string>
}

/**
 * 工作台工具触发的那个事件。
 *
 * `open_session` 工具在调用之前就把会话建好了（它要立刻返回 id），所以它把
 * `sessionId` 一起发过来，核心据此在任务链上补一格会话节点。
 *
 * **它不负责再造一条任务**：会话属于调它的那个任务，没有归属任务时就不挂。
 * 事件流里要开会话，应该写 `session` 动作（见 `actions/session.ts`），让流程自己
 * 拥有这个节点、自己决定等不等它跑完。
 */
export const toolTrigger: TaskTrigger = {
  kind: 'trigger',
  id: 'workbench:tool',
  connector: 'dsh',
  listensTo: ['workbench.tool.invoked'],
  async run(event) {
    const payload = (typeof event.payload === 'object' && event.payload !== null ? event.payload : {}) as {
      readonly title?: unknown
      readonly sessionId?: unknown
      readonly workspace?: unknown
    }
    const title = typeof payload.title === 'string' && payload.title.trim() !== '' ? payload.title.trim() : '工作台任务'
    return {
      status: 'continue',
      ok: true,
      detail: '由工作台工具发起',
      seed: {
        key: event.dedupeKey ?? `workbench:tool:${String(payload.sessionId ?? title)}`,
        title,
        vars: {
          ...(typeof payload.workspace === 'string' ? { workspace: payload.workspace } : {}),
          ...(typeof payload.title === 'string' ? { subject: payload.title } : {}),
        },
      },
      ...(typeof payload.sessionId === 'string' && payload.sessionId !== '' ? { sessionId: payload.sessionId } : {}),
    }
  },
}

/** 装配一个 DSH 连接器。 */
export interface DshConnectorOptions {
  /**
   * 宿主家目录（`$DSH_HOME`）。
   *
   * 判重节点的登记簿落在它下面的状态目录里。这里是必填而不是可选：拿不到家目录就没有
   * 登记簿，一节判重都跑不了——与其让它悄悄退化成「每次都算新一轮」，不如装配时就缺。
   */
  readonly home: string
  /** 一句日志出口。 */
  readonly log?: (line: string) => void
  /**
   * 复用别人已经造好的端口袋子。
   *
   * 等待探针和连接器要共用同一份「这个会话跑过没有」的观察缓存，否则两边各记一份，
   * 探针会因为没看见会话跑起来而多等一个宽限期。插件装配时传同一份进来。
   */
  readonly ports?: DshPorts
}

/**
 * 造这个连接器。
 *
 * 端口是**惰性**的（属性 getter）：`subprocess` / `tools` / `llm` 可能比本插件晚挂载，
 * 注册时取一次会把它们永久记成 undefined。
 * @param ctx - Host 上下文。
 * @param options - 日志出口。
 * @returns 可以直接交给 `TaskCore.register` 的连接器。
 */
export function createDshConnector(ctx: ServiceLookup, options: DshConnectorOptions): TaskConnector {
  const log = options.log ?? (() => undefined)
  const ports = options.ports ?? createDshPorts(ctx, log)
  const actions: ActionNode<ActionSpecLike, TaskContext>[] = [
    sessionAction as ActionNode<ActionSpecLike, TaskContext>,
    followupAction as ActionNode<ActionSpecLike, TaskContext>,
    ...capabilityActions(),
    ...customActions(),
  ]
  return {
    id: 'dsh',
    label: 'DSH 宿主能力',
    directions: ['out'],
    implemented: true,
    note: '会话、投递、通知、脚本、MCP、HTTP、大模型，以及插话、会话间转述、等会话干完；会话按工作区登记，所以它出现在侧边栏对应目录下。',
    triggers: [toolTrigger],
    actions,
    // 判重是**节点**不是动作：动作没法往下游写变量（`adapt.ts` 把 `data` 丢了），
    // 而「这张单派到第几轮」必须先算出来再决定走哪条边。
    nodes: createDshFlowNodes({ home: options.home, log }),
    ports,
    // 只认自己那类等待：别的令牌（工单回信、邮件回信）让提供方回答。
    // 实现与引擎级探针同一份（见 `custom/session.ts`），两处不会跑偏。
    probeWait: sessionWaitProbe(ports).probe,
    vocabulary: {
      // 本连接器不提供条件：它的规则只能靠空 when 匹配，动作才是它的事。
      normalizeCondition: () => undefined,
      normalizeAction: normalizeDshAction,
    },
    defaultRules: '',
  }
}
