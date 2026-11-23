import { isAgentControlledTab, type SessionManager } from "@/session-manager/manager";
import type { RequestFrame, RpcError } from "@/transport/types";
import { extractTargetTab } from "./extract";
import { toolPolicy } from "./policy";
import {
  type CdpRunner,
  type ChromeTabsApi,
  cdpBlockedUrlReason,
  isRpcError,
  resolveCdpAccessibleTargetTab,
  resolveTargetTab,
} from "./shared";

/** Prepare only explicitly controlled targets, before page reads or readiness waits.
 * Resolve once and pin the request to that tab; UI activation is never targeting. */
export async function prepareBackgroundExecution(
  manager: SessionManager,
  request: RequestFrame,
  cdp: CdpRunner | undefined,
  tabs: ChromeTabsApi,
  signal: AbortSignal,
): Promise<RpcError | undefined> {
  const policy = toolPolicy(request.method);
  if (!cdp?.acquireBackgroundExecution || !policy || policy.background === "none") return;
  const params = request.params as
    | { session_id?: string; tab_id?: number; target_id?: string }
    | undefined;
  if (!params?.session_id) return;
  const ctx = manager.get(params.session_id);
  if (!ctx) return;
  const extractionHandle =
    request.method === "tool.extract" && typeof params.target_id === "string";
  const tabId =
    params.tab_id ?? (extractionHandle ? extractTargetTab(ctx, params.target_id!) : undefined);
  // Let extraction report an expired/foreign handle before preparing a default tab.
  if (extractionHandle && tabId === undefined) return;
  const target = await (policy.background === "accessible"
    ? resolveCdpAccessibleTargetTab(manager, ctx, tabId, tabs, request.method)
    : resolveTargetTab(manager, ctx, tabId, tabs));
  if (isRpcError(target)) {
    // fork 改动：会话 start 不再预先建标签页，锚定到用户窗口的会话在第一次导航时
    // 窗口里还没有任何受控页——这不是错误，导航会就地补建一个后台标签页再加载
    // 目标地址（见 handleNavigate）。其它工具（read/click/fill…）保持报错，绝不把
    // 动作落到用户自己打开的页面上。
    if (request.method === "tool.navigate" && params.tab_id === undefined && target.code === "not_found")
      return;
    return target;
  }
  request.params = { ...params, tab_id: target.tabId };
  // Navigation owns preparation: an inaccessible source document must still
  // be able to leave through browser navigation before CDP becomes available.
  if (policy.background === "navigation") return;
  if (!isAgentControlledTab(ctx, target.tabId) || target.windowId !== ctx.agentWindowId) return;
  // Other page tools cannot establish execution on browser-internal documents.
  if (cdpBlockedUrlReason(target.url)) return;
  if (signal.aborted) return { code: "cancelled", message: "Background execution setup cancelled" };
  try {
    await cdp.acquireBackgroundExecution(ctx.sessionId, target.tabId);
    if (manager.get(ctx.sessionId) !== ctx || !isAgentControlledTab(ctx, target.tabId)) {
      await cdp.releaseSessionTab?.(ctx.sessionId, target.tabId);
      return {
        code: "cancelled",
        message: "Target control ended during background execution setup",
      };
    }
    if (signal.aborted)
      return { code: "cancelled", message: "Background execution setup cancelled" };
  } catch (error) {
    return {
      code: "cdp_failed",
      message: `Could not establish background execution for tab ${target.tabId}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
