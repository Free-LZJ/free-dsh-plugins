/**
 * The backlog — Host half.
 *
 * Leftovers outlive the session that produced them: a temp directory waiting to
 * be removed, a change waiting for someone to try it, a defect noticed and not
 * fixed. None of those fit a notice (which says "look at this now") or a task
 * (which is replayable work), so they get a list of their own that the workbench
 * shows as one more application.
 *
 * Three channels write to it, and all three write to the *same* document:
 *
 * - the agent tools ({@link registerAgentTools}), so a model can record one;
 * - the panel's routes ({@link registerRoutes}), so a person can add or tick off;
 * - the panel itself, which reads what either of them wrote.
 *
 * @module @free-lzj/dsh-backlog
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { BacklogHost } from './host.ts'
import { registerPolicy } from './policy.ts'
import { registerAgentTools } from './tools.ts'
import { registerRoutes } from './routes.ts'

export { BacklogHost } from './host.ts'
export { POLICY_SECTION, BACKLOG_POLICY, registerPolicy } from './policy.ts'
export { registerAgentTools } from './tools.ts'
export { registerRoutes, isSameOrigin, isMutationRequest, respond, readJsonBody } from './routes.ts'
export {
  BACKLOG_KINDS,
  BACKLOG_STATUSES,
  DISPATCH_PATH,
  ITEM_PATH,
  MAX_DISPATCH_LENGTH,
  NS,
  PANEL_ID,
  ROUTE_PREFIX,
  SCHEMA_VERSION,
  STATE_FILE,
  STATE_DIR,
  STATE_PATH,
  BacklogInputError,
} from './protocol.ts'
export type {
  BacklogAddInput,
  BacklogCloseInput,
  BacklogDispatchInput,
  BacklogDocument,
  BacklogEditInput,
  BacklogItem,
  BacklogKind,
  BacklogOrigin,
  BacklogSessionInfo,
  BacklogStatus,
} from './protocol.ts'
export { dispatchToSession, sessionInfos } from './sessions.ts'

/**
 * Mount the Host half.
 * @param ctx - the Host plugin context.
 */
export function apply(ctx: Context): void {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const host = new BacklogHost(home)
  // 读盘失败只该降级成空清单，不该让插件挂不上：Host 自己已经吞掉读取错误。
  ctx.effect(() => registerAgentTools(ctx, host), 'backlog: agent tools')
  registerPolicy(ctx)
  registerRoutes(ctx, host)
  ctx.logger.info(`backlog: 遗留项台账挂在 ${join(home, 'dsh-backlog', 'backlog.json')}`)
}
