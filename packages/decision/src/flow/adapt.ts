/**
 * 把连接器的动作节点接进图里。
 *
 * 连接器注册的是 `ActionNode`（`run(spec, TaskContext)`），图执行器只认 `FlowNode`
 * （`run(spec, FlowContext)`）。两者说的是同一件事，差别只在「上下文怎么造」。
 *
 * 这一层**只做转发**：真正跑动作的是图上下文里的 `executeAction`（由 runner 注入），
 * 撤销窗口、延迟排队、试运行、唤醒信号、引擎时钟全在那边。曾经这里还有一套「就地拼一个
 * TaskContext」的直连分支，结果是子图里的动作拿不到 signal（每次唤醒重做一遍）、用真实
 * 时钟、不排撤销窗口——能力只长在一条路径上。所以现在通道缺失时直接判失败，不再降级。
 *
 * @module @free-lzj/dsh-decision/flow/adapt
 */

import type { ActionSpecLike } from '../registry.ts'
import type { ActionNode } from '../task/node.ts'
import type { TaskContext } from '../task/context.ts'
import type { FlowNode, FlowNodeSpec, NodeResult } from './types.ts'

/**
 * 把一个动作包成图节点。
 * @param action - 连接器注册的动作。
 * @returns 图节点；执行时由上下文里的动作通道负责执行与记账。
 */
export function actionToFlowNode(action: ActionNode<ActionSpecLike, TaskContext>): FlowNode {
  return {
    type: action.kind,
    label: action.label ?? action.kind,
    group: 'action',
    sideEffect: action.sideEffect === true,
    // 动作自己声明的字段直接交给面板：桥只搬，不重新发明一份。
    ...(action.config === undefined ? {} : { config: action.config }),
    // 这一格由动作通道记（含 actionIndex、延迟的「先行格」），执行器不再记第二格。
    recordsInChannel: true,
    async run(spec: FlowNodeSpec, context): Promise<NodeResult> {
      if (context.executeAction === undefined) {
        return {
          ok: false,
          detail: '这一轮没有动作执行通道（executeAction），动作「' + action.kind + '」不能执行',
          failure: 'config',
        }
      }
      const outcome = await context.executeAction(action.kind, spec, context)
      if (outcome.ok) {
        // 派发成功但要等回信：转成挂起，链停在这一格。
        if (outcome.wait !== undefined) return { ok: true, suspend: outcome.wait }
        return {
          ok: true,
          detail: outcome.detail,
          ...(outcome.sessionId === undefined ? {} : { sessionId: outcome.sessionId }),
          // 动作产出的变量交给执行器写进 vars：会话报上来的结果要能被后面的节点读到。
          ...(outcome.output === undefined ? {} : { output: outcome.output }),
        }
      }
      return {
        ok: false,
        detail: outcome.detail,
        failure: outcome.failure ?? 'transient',
        ...(outcome.sessionId === undefined ? {} : { sessionId: outcome.sessionId }),
      }
    },
  }
}

/**
 * 批量适配。
 * @param actions - 连接器的动作。
 * @returns 图节点列表。
 */
export function actionsToFlowNodes(
  actions: readonly ActionNode<ActionSpecLike, TaskContext>[],
): readonly FlowNode[] {
  return actions.map(action => actionToFlowNode(action))
}
