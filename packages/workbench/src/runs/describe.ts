/**
 * 台账行的归属：这一格是哪个任务、哪张图、哪个节点发起的。
 *
 * @module @free-lzj/dsh-workbench/runs/describe
 */

import { basename } from 'node:path'
import type { RunOrigin } from './types.ts'

/**
 * 用目录末段当会话行的临时标题。
 *
 * 建会话的瞬间还没有标题（宿主稍后才由首条消息生成），但一行连名字都没有时
 * 用户没法把它和别的行区分开；目录名至少能回答「这是哪个仓库」。
 * @param cwd - 会话的工作目录。
 * @returns 末段目录名；空路径时给一个中性占位。
 */
export function titleFromPath(cwd: string): string {
  const name = basename(cwd.trim())
  return name === '' || name === '.' || name === '/' ? cwd.trim() : name
}

/** 动作上下文里台账用得上的那几格。 */
export interface OriginSource {
  readonly task?: { readonly id: string; readonly connector?: string; readonly nodes?: readonly { readonly flowId?: string }[] }
  readonly node?: { readonly id: string }
  readonly vars?: Readonly<Record<string, string>>
}

/**
 * 从动作上下文里提炼一条归属。
 *
 * `flowId` 不在任务上而在节点记录上（跨图执行靠它分归属），所以取最近一条带它的
 * 记录；取不到就只留任务与节点，页面按任务分组仍然成立。
 * @param context - 动作拿到的上下文。
 * @returns 归属；连任务都没有时只有动作来源。
 */
export function originOf(context: OriginSource, source: string): RunOrigin {
  const flowId = context.task?.nodes?.find((node) => node.flowId !== undefined)?.flowId
  const ruleId = context.vars?.['rule']
  return {
    source,
    ...(context.task?.id === undefined ? {} : { taskId: context.task.id }),
    ...(flowId === undefined ? {} : { flowId }),
    ...(context.node?.id === undefined ? {} : { nodeId: context.node.id }),
    ...(ruleId === undefined ? {} : { ruleId }),
  }
}
