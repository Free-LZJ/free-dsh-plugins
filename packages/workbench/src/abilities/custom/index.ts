/**
 * 自定义能力的登记表：一份声明，三处派生。
 *
 * 这三条能力同时是**三样东西**，而它们必须同源：
 *
 * 1. 工作流动作（`action`）——规则文件里写 `kind: session.wait` 就能用；
 * 2. 目录条目（{@link customAbilities}）——总览页面按同一份声明画出来，参数不抄第二遍；
 * 3. 等待探针（{@link customWaitProbe}）——引擎级的跨连接器探针，邮件触发的任务靠它醒。
 *
 * 分开写会出现「页面上有、规则里没有」或者反过来的情况，那正是这次要消掉的一类问题。
 *
 * @module @free-lzj/dsh-workbench/abilities/custom
 */

import type { ActionNode, ActionSpecLike, TaskContext, WaitProbe } from '@free-lzj/dsh-decision'
import { paramsOf } from '../catalog/params.ts'
import type { AbilityEntry, AbilityGroup, AbilityParam } from '../protocol.ts'
import {
  interjectAction, relayAction, sessionWaitProbe, waitAction,
  type InterjectSpec, type RelaySpec, type SessionWaitSpec,
} from './session.ts'

export { sessionWaitProbe } from './session.ts'

/** 一条自定义能力：元数据 + 动作，参数从动作的配置派生。 */
export interface CustomAbility {
  /** 稳定 id；同时就是工作流动作的 `kind`。 */
  readonly id: string
  readonly title: string
  readonly group: AbilityGroup
  /** 一句话介绍（页面显示）。 */
  readonly summary: string
  /** 依赖的宿主服务（全部要有）；缺一个就标成「本部署没有」。 */
  readonly needs: readonly string[]
  /** 引擎里跑的那个动作。 */
  readonly action: ActionNode<ActionSpecLike, TaskContext>
  /** 参数摘要，从 {@link action} 的配置派生。 */
  readonly params: readonly AbilityParam[]
}

/** 三条能力的 id 列表（顺序即工作流动作的注册顺序）。 */
export const CUSTOM_ABILITY_IDS = ['session.interject', 'session.relay', 'session.wait'] as const

/** 一条自定义能力的 id。 */
export type CustomAbilityId = (typeof CUSTOM_ABILITY_IDS)[number]

/** 登记表。 */
export const CUSTOM_ABILITIES: readonly CustomAbility[] = [
  {
    id: 'session.interject',
    title: '向会话插话',
    group: 'session',
    summary: '往一个正在跑的会话里插一句话（steer），或在它空闲时排队（followup）。',
    needs: ['sessionController'],
    action: interjectAction as unknown as ActionNode<ActionSpecLike, TaskContext>,
    params: paramsOf((interjectAction as ActionNode<InterjectSpec, TaskContext>).config),
  },
  {
    id: 'session.relay',
    title: '会话间转述',
    group: 'session',
    summary: '把源会话的最后一条回复取出来转给目标会话——两条链之间传结论，不用人抄。',
    needs: ['sessionController', 'sessionQuery'],
    action: relayAction as unknown as ActionNode<ActionSpecLike, TaskContext>,
    params: paramsOf((relayAction as ActionNode<RelaySpec, TaskContext>).config),
  },
  {
    id: 'session.wait',
    title: '等会话干完',
    group: 'session',
    summary: '挂起当前任务，等目标会话跑完再继续；会话跑完即醒，不必等到超时。',
    needs: ['sessionController'],
    action: waitAction as unknown as ActionNode<ActionSpecLike, TaskContext>,
    params: paramsOf((waitAction as ActionNode<SessionWaitSpec, TaskContext>).config),
  },
]

/** 按 kind 找一条自定义能力。 */
export function customAbilityOf(kind: string): CustomAbility | undefined {
  return CUSTOM_ABILITIES.find(ability => ability.id === kind)
}

/** 一个 kind 是不是自定义能力的。 */
export function isCustomAbility(kind: string): boolean {
  return customAbilityOf(kind) !== undefined
}

/** 三条动作，给连接器注册用。 */
export function customActions(): readonly ActionNode<ActionSpecLike, TaskContext>[] {
  return CUSTOM_ABILITIES.map(ability => ability.action)
}

/**
 * 目录里的三行。
 * @param get - 取宿主服务（查不到就 undefined）；可用性靠它判断（目录是「这个 DSH
 *   理论上能做什么」，缺服务时条目仍然列出来，只是标成不可用）。
 * @returns 条目。
 */
export function customAbilities(get: (name: string) => unknown): readonly AbilityEntry[] {
  const has = (name: string): boolean => get(name) !== undefined
  return CUSTOM_ABILITIES.map(ability => ({
    id: ability.id,
    title: ability.title,
    group: ability.group,
    summary: ability.summary,
    source: 'custom' as const,
    callable: true,
    available: ability.needs.every(has),
    params: ability.params,
    needs: ability.needs,
  }))
}

/**
 * 引擎级等待探针。
 * @param ports - 与连接器共用的端口袋子。
 * @returns 认领 `session:*` 的探针。
 */
export function customWaitProbe(ports: Parameters<typeof sessionWaitProbe>[0]): WaitProbe {
  return sessionWaitProbe(ports)
}
