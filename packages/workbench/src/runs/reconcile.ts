/**
 * 把台账行对回宿主的现状：还在跑、已经跑完、还是已经不在了。
 *
 * 台账记的是「工作台把它拉起来了」这一下的事实，它自己不知道该什么时候结束——
 * 会话结束不是工作台的一个动作，而是发生在宿主里的一个时刻。所以由这里定期
 * 对照宿主的活跃会话表与会话库，把行落定。
 *
 * 纯函数：时间与宿主现状都从外面传进来，这样判定规则可以单独测。宿主读不到的
 * 那一半必须缺省，缺省时不碰对应的行——「不知道」不等于「没在跑」。
 *
 * @module @free-lzj/dsh-workbench/runs/reconcile
 */

import type { HiddenFile } from './hidden.ts'
import type { RunPatch } from './types.ts'
import type { RunRecord } from './types.ts'

/** 新行在宿主报状态之前的宽限：刚建出来的会话还没收到消息，此刻不能判「跑完了」。 */
export const RUN_START_GRACE_MS = 60_000

/** 一次模型调用超过这么久还没落定，就当它中断了——行不能永远停在 running。 */
export const RUN_CALL_STALE_MS = 10 * 60_000

/**
 * 宿主此刻的现状。
 *
 * 两个字段都可缺省：`agents` 服务可能不在（没有会话在跑的概念），`sessions`
 * 服务也可能不在（没有会话库的宿主）。缺省表示「这次不知道」，对账跳过相关判定，
 * 而不是当成空集把行全判死。
 */
export interface RunLiveness {
  /** 正在跑的会话 id。 */
  readonly active?: ReadonlySet<string>
  /** 某个会话在宿主会话库里是否还在。 */
  readonly exists?: (sessionId: string) => boolean
}

/** 对账要落定的一行。 */
export interface RunSettlePlan {
  readonly id: string
  readonly patch: RunPatch
}

/** 对账的时间参数。 */
export interface ReconcileWindow {
  /** 当前时间（毫秒）。 */
  readonly now: number
  /** 覆盖新行宽限，测试用。 */
  readonly graceMs?: number
  /** 覆盖调用超时，测试用。 */
  readonly callStaleMs?: number
}

/**
 * 算出该把哪些行改成什么状态。
 *
 * 只碰 `running` / `waiting` 的行，已落定的行不重启：
 * - 会话行：宿主还报活跃 → running；刚开始（没超过宽限）→ waiting；
 *   会话在库里已经没了 → stopped；否则 → done。
 * - 模型调用行：超过 `RUN_CALL_STALE_MS` 还没落定 → stopped（没有任何回调会来了）。
 * @param runs - 台账行。
 * @param liveness - 宿主现状。
 * @param window - 时间参数。
 * @returns 逐行的落定计划（可能为空）。
 */
export function planRunSettles(runs: readonly RunRecord[], liveness: RunLiveness, window: ReconcileWindow): readonly RunSettlePlan[] {
  const grace = window.graceMs ?? RUN_START_GRACE_MS
  const stale = window.callStaleMs ?? RUN_CALL_STALE_MS
  const plans: RunSettlePlan[] = []
  for (const row of runs) {
    if (row.state !== 'running' && row.state !== 'waiting') continue
    if (row.kind === 'llm') {
      if (window.now - startOf(row) >= stale) plans.push({ id: row.id, patch: { state: 'stopped', detail: '没有等到结果，可能已中断' } })
      continue
    }
    if (row.kind !== 'session') continue
    // 宿主不知道谁在跑时不能往下判：那会把正在跑的会话判成结束，用户点「打开会话」就跳到空页。
    if (liveness.active === undefined) continue
    if (row.sessionId !== undefined && liveness.active.has(row.sessionId)) {
      if (row.state !== 'running') plans.push({ id: row.id, patch: { state: 'running' } })
      continue
    }
    if (window.now - startOf(row) < grace) {
      if (row.state !== 'waiting') plans.push({ id: row.id, patch: { state: 'waiting' } })
      continue
    }
    if (row.sessionId !== undefined && liveness.exists !== undefined && !liveness.exists(row.sessionId)) {
      plans.push({ id: row.id, patch: { state: 'stopped', detail: '会话已经不在了' } })
      continue
    }
    plans.push({ id: row.id, patch: { state: 'done', ...(row.detail === undefined ? { detail: '会话已结束' } : {}) } })
  }
  return plans
}

/** 该从隐藏集合里清掉的条目。 */
export interface HiddenCleanup {
  readonly sessions: readonly string[]
}

/**
 * 算出隐藏集合里已经无从操作的会话条目。
 *
 * 「隐藏」是对一个还存在的会话做的选择；会话彻底没了（宿主会话库里查不到、台账里
 * 也没有行），这条记录留着只会让 id 越积越多，而且永远等不到被放回的那一天。
 *
 * 工作区条目**不在这里清**：整块隐藏的依据是「用户当时把它藏了」，不是「台账里还有
 * 一行指着它」。行会被淘汰（见 trimRuns），一旦拿行当依据，工作台专属工作区就会在
 * 行被挤掉之后自己冒回侧边栏——正是隐藏集合要独立落盘根治的那个 bug。工作区条目
 * 只在用户把最后一条钉住它的会话放回时由 ledger.reviseHidden 移除。
 *
 * 只在宿主能回答「会话还在不在」时清理——否则只能保守留着，因为删错了会让整个
 * 工作区从侧边栏冒出来。
 * @param runs - 台账行。
 * @param hidden - 当前隐藏集合。
 * @param liveness - 宿主现状。
 * @returns 要删的会话。
 */
export function planHiddenCleanup(runs: readonly RunRecord[], hidden: HiddenFile, liveness: RunLiveness): HiddenCleanup {
  if (liveness.exists === undefined) return { sessions: [] }
  const inLedger = new Set(runs.map((row) => row.sessionId).filter((id): id is string => id !== undefined))
  const sessions = hidden.sessions.filter((sessionId) => {
    if (inLedger.has(sessionId)) return false
    if (liveness.active?.has(sessionId) === true) return false
    return !liveness.exists?.(sessionId)
  })
  return { sessions }
}

/** 行的开始时间；解析不出来时当作「很久以前」，避免宽限把坏行永远护住。 */
function startOf(row: RunRecord): number {
  const at = Date.parse(row.at)
  return Number.isNaN(at) ? 0 : at
}
