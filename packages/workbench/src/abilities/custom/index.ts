/**
 * 连接器动作的登记表：一份声明，四处派生。
 *
 * 每条动作同时是**四样东西**，它们必须同源：
 *
 * 1. 工作流动作——规则文件里写 `kind: session.wait` 就能用；
 * 2. 目录条目（{@link customAbilities}）——总览页面按同一份声明画出来，参数不抄第二遍；
 * 3. 等待探针（{@link customWaitProbe}）——引擎级的跨连接器探针，邮件触发的任务靠它醒；
 * 4. 名字与参数——**从动作自己身上取**（`label` 与 `config`），不在表里再写一份。
 *
 * 表里有两批：
 *
 * - {@link CUSTOM_ABILITIES}：本插件自己造的三条，由 {@link customActions} 交给连接器注册；
 * - {@link LEGACY_ABILITIES}：名字早就写在用户规则文件里的七个旧 kind，由 `actions/` 注册。
 *   它们**只进目录**，不重复注册——重复注册会覆盖同名动作，等于把整条链换掉。
 *
 * 分开写会出现「页面上有、规则里没有」或者反过来的情况，那正是要消掉的一类问题：
 * 页面上缺了 `notify`，写规则的人就只能靠记忆知道它存在。
 *
 * @module @free-lzj/dsh-workbench/abilities/custom
 */

import type { ActionNode, ActionSpecLike, TaskContext, WaitProbe } from '@free-lzj/dsh-decision'
import { httpAction, llmAction, mcpAction, notifyAction, scriptAction } from '../actions/generic.ts'
import { followupAction, sessionAction } from '../actions/session.ts'
import { paramsOf } from '../catalog/params.ts'
import type { AbilityEntry, AbilityGroup } from '../protocol.ts'
import { interjectAction, relayAction, sessionWaitProbe, waitAction } from './session.ts'

export { sessionWaitProbe } from './session.ts'

/** 一条动作在目录里的样子：元数据 + 动作，名字与参数从动作派生。 */
export interface CustomAbility {
  /** 稳定 id；同时就是工作流动作的 `kind`。 */
  readonly id: string
  readonly group: AbilityGroup
  /** 一句话介绍（页面显示）。 */
  readonly summary: string
  /** 依赖的宿主服务（全部要有）；缺一个就标成「本部署没有」。 */
  readonly needs: readonly string[]
  /** 引擎里跑的那个动作；`label` 当标题，`config` 当参数。 */
  readonly action: ActionNode<ActionSpecLike, TaskContext>
}

/** 一个具体动作节点收成登记表里的那一行。 */
const node = <TSpec extends ActionSpecLike>(action: ActionNode<TSpec, TaskContext>): ActionNode<ActionSpecLike, TaskContext> =>
  action as unknown as ActionNode<ActionSpecLike, TaskContext>

/** 本插件自己造、要注册进连接器的三条动作的 id。 */
export const CUSTOM_ABILITY_IDS = ['session.interject', 'session.relay', 'session.wait'] as const

/** 一条自定义能力的 id。 */
export type CustomAbilityId = (typeof CUSTOM_ABILITY_IDS)[number]

/** 本插件自造的动作：由 {@link customActions} 注册，不是宿主能力。 */
export const CUSTOM_ABILITIES: readonly CustomAbility[] = [
  {
    id: 'session.interject',
    group: 'session',
    summary: '往一个正在跑的会话里插一句话（steer），或在它空闲时排队（followup）。',
    needs: ['sessionController'],
    action: node(interjectAction),
  },
  {
    id: 'session.relay',
    group: 'session',
    summary: '把源会话的最后一条回复取出来转给目标会话——两条链之间传结论，不用人抄。',
    needs: ['sessionController', 'sessionQuery'],
    action: node(relayAction),
  },
  {
    id: 'session.wait',
    group: 'session',
    summary: '挂起当前任务，等目标会话跑完再继续；会话跑完即醒，不必等到超时。',
    needs: ['sessionController'],
    action: node(waitAction),
  },
]

/**
 * 历史上就有的七个动作 kind：**只进目录，不注册**。
 *
 * 它们已经由 `actions/session.ts` 与 `actions/generic.ts` 各自注册过一次。这里再列一遍
 * 只是为了让页面能看见它们——规则里能写的每一个 kind，目录里都该有一行；否则写规则的人
 * 只能靠记忆知道 `notify`、`script` 存在。
 */
export const LEGACY_ABILITIES: readonly CustomAbility[] = [
  {
    id: 'session',
    group: 'session',
    summary: '在指定目录建一个新会话并把开场白投递进去：可以等它跑完，也可以发完即走。',
    needs: ['sessionController'],
    action: node(sessionAction),
  },
  {
    id: 'followup',
    group: 'session',
    summary: '往一个已有会话再投一段话；会话 id 写错就失败，绝不偷偷新建。',
    needs: ['sessionController'],
    action: node(followupAction),
  },
  {
    id: 'notify',
    group: 'other',
    summary: '发一条工作台通知（桌面通知 + 通知中心 + 提示音）；不碰外部世界，不进撤销窗口。',
    // 门面就是本插件自己，页面能渲染出来就说明它在；不拿它当可用性判据，否则整页会自相矛盾。
    needs: [],
    action: node(notifyAction),
  },
  {
    id: 'script',
    group: 'exec',
    summary: '在宿主上跑一条命令；默认算有副作用，进撤销窗口。',
    needs: ['subprocess'],
    action: node(scriptAction),
  },
  {
    id: 'mcp',
    group: 'mcp',
    summary: '调一个 MCP 工具（工具名形如 server__tool），入参可用事件投影填。',
    needs: ['tools'],
    action: node(mcpAction),
  },
  {
    id: 'http',
    group: 'net',
    summary: '发一个 HTTP 请求；载荷是事件投影，故意不含正文。',
    // fetch 是运行时的全局能力，没有对应的宿主服务可探测。
    needs: [],
    action: node(httpAction),
  },
  {
    id: 'llm',
    group: 'model',
    summary: '问一次模型：一次请求、一段文本，调用也记进执行体台账。',
    needs: ['llm'],
    action: node(llmAction),
  },
]

/** 目录要画的全部动作（自造 + 旧 kind）。 */
const CATALOG_ABILITIES: readonly CustomAbility[] = [...CUSTOM_ABILITIES, ...LEGACY_ABILITIES]

/** 按 kind 找一条**本插件自造**的能力（只认自造的那三条：旧 kind 已由别处注册）。 */
export function customAbilityOf(kind: string): CustomAbility | undefined {
  return CUSTOM_ABILITIES.find(ability => ability.id === kind)
}

/** 一个 kind 是不是本插件自造的。 */
export function isCustomAbility(kind: string): boolean {
  return customAbilityOf(kind) !== undefined
}

/** 三条动作，给连接器注册用。 */
export function customActions(): readonly ActionNode<ActionSpecLike, TaskContext>[] {
  return CUSTOM_ABILITIES.map(ability => ability.action)
}

/**
 * 目录里的动作行。
 * @param get - 取宿主服务（查不到就 undefined）；可用性靠它判断（目录是「这个 DSH
 *   理论上能做什么」，缺服务时条目仍然列出来，只是标成不可用）。
 * @returns 条目；标题取动作的 `label`，参数取动作的 `config`。
 */
export function customAbilities(get: (name: string) => unknown): readonly AbilityEntry[] {
  const has = (name: string): boolean => get(name) !== undefined
  return CATALOG_ABILITIES.map(ability => ({
    id: ability.id,
    title: ability.action.label ?? ability.id,
    group: ability.group,
    summary: ability.summary,
    // 这三条动作是本插件造的：来源跟着包走，页面据此标「工作台」而不是「工具」。
    origin: { kind: 'plugin' as const, label: '工作台' },
    source: 'custom' as const,
    callable: true,
    available: ability.needs.every(has),
    params: paramsOf(ability.action.config),
    needs: ability.needs,
  }))
}

/** 目录要画的动作 kind（含只进目录的旧 kind），给契约测试用。 */
export function catalogAbilityIds(): readonly string[] {
  return CATALOG_ABILITIES.map(ability => ability.id)
}

/**
 * 引擎级等待探针。
 * @param ports - 与连接器共用的端口袋子。
 * @returns 认领 `session:*` 的探针。
 */
export function customWaitProbe(ports: Parameters<typeof sessionWaitProbe>[0]): WaitProbe {
  return sessionWaitProbe(ports)
}
