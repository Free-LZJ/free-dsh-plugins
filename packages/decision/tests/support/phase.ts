/**
 * 测试读相位的小工具。
 *
 * 旧断言写的是 `task.status`，那是「一轮的状态」被压成单个字符串的老模型。新模型把它
 * 拆成相位 + 结局两轴，断言跟着拆：想看"跑完了没"问 {@link outcomeKind}，想看"停在等什么"
 * 问 {@link waitOn}，想看"为什么失败"问 {@link failureKind}。这样测试读的仍是意图，
 * 而不是某个字段的形状。
 *
 * @module tests/support/phase
 */

import type { Task, Wait } from '../../src/task/record.ts'

/** 相位名：queued / running / waiting / settled。 */
export function phaseName(task: Task | undefined): string | undefined {
  return task?.phase.phase
}

/** 结局种类；还没收场时是 undefined。 */
export function outcomeKind(task: Task | undefined): string | undefined {
  return task?.phase.phase === 'settled' ? task.phase.outcome.kind : undefined
}

/** 跳过/取消/失败的原因与说明；其余情况 undefined。 */
export function outcomeReason(task: Task | undefined): string | undefined {
  const phase = task?.phase
  if (phase?.phase !== 'settled') return undefined
  const outcome = phase.outcome
  switch (outcome.kind) {
    case 'skipped':
      return outcome.reason
    case 'abandoned':
      return outcome.reason
    case 'failed':
      return outcome.failure.message
    default:
      return undefined
  }
}

/** 失败性质（config / transient / input / internal）；不是失败时 undefined。 */
export function failureKind(task: Task | undefined): string | undefined {
  const phase = task?.phase
  if (phase?.phase !== 'settled' || phase.outcome.kind !== 'failed') return undefined
  return phase.outcome.failure.kind
}

/** 在等哪一类东西（session / human / time / external）；不在等时 undefined。 */
export function waitOn(task: Task | undefined): string | undefined {
  return task?.phase.phase === 'waiting' ? task.phase.wait.on : undefined
}

/** 这一轮在等的东西；不在等时 undefined。 */
export function waitOf(task: Task | undefined): Wait | undefined {
  return task?.phase.phase === 'waiting' ? task.phase.wait : undefined
}
