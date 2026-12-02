import { describe, expect, it, vi } from "vitest";
import { SessionManager } from "@/session-manager/manager";
import type { RequestFrame } from "@/transport/types";
import { prepareBackgroundExecution } from "../background-execution";
import { createStubCdpRunner } from "../shared";

async function fixture(anchorWindowId?: number) {
  const manager = new SessionManager({
    agentWindow: {
      create: async () => ({ windowId: 100, initialTabIds: [] }),
      remove: async () => {},
      ensureActiveTab: async () => 1,
      ...(anchorWindowId === undefined
        ? {}
        : { findAnchorWindow: async () => anchorWindowId }),
    },
  });
  const ctx = await manager.start("agent");
  const tabs = {
    get: vi.fn(
      async (id: number) =>
        ({ id, windowId: 100, url: "https://fixture.test", active: false }) as chrome.tabs.Tab,
    ),
    query: vi.fn(
      async () =>
        [{ id: 1, windowId: 100, url: "https://fixture.test", active: true }] as chrome.tabs.Tab[],
    ),
  };
  const acquireBackgroundExecution = vi.fn(async () => {});
  const releaseSessionTab = vi.fn(async () => {});
  const cdp = Object.assign(
    createStubCdpRunner({
      send: vi.fn(),
    }),
    {
      acquireBackgroundExecution,
      releaseSessionTab,
    },
  );
  return { manager, ctx, tabs, cdp };
}

describe("background execution request boundary", () => {
  it.each([
    "tool.snapshot",
    "tool.observe",
    "tool.click",
    "tool.wait_for_navigation",
    "tool.wait_for_element",
  ])("prepares an explicit inactive controlled target before %s", async (method) => {
    const f = await fixture();
    f.ctx.agentCreatedTabs.add(7);
    const req: RequestFrame = { id: "r", method, params: { session_id: "agent", tab_id: 7 } };
    expect(
      await prepareBackgroundExecution(f.manager, req, f.cdp, f.tabs, new AbortController().signal),
    ).toBeUndefined();
    expect(f.cdp.acquireBackgroundExecution).toHaveBeenCalledWith("agent", 7);
    expect(f.tabs.query).not.toHaveBeenCalled();
  });

  it.each([
    "tool.navigate",
    "tool.reload",
    "tool.navigate_back",
    "tool.navigate_forward",
  ])("pins %s but delegates preparation to the navigation handler", async (method) => {
    const f = await fixture();
    f.ctx.agentCreatedTabs.add(7);
    f.cdp.acquireBackgroundExecution.mockRejectedValue(new Error("access denied"));
    const request = { id: "r", method, params: { session_id: "agent", tab_id: 7 } };
    expect(
      await prepareBackgroundExecution(
        f.manager,
        request,
        f.cdp,
        f.tabs,
        new AbortController().signal,
      ),
    ).toBeUndefined();
    expect(request.params.tab_id).toBe(7);
    expect(f.cdp.acquireBackgroundExecution).not.toHaveBeenCalled();
  });

  it("leaves the first navigation in an anchored user window to the navigate handler", async () => {
    // 会话锚定在用户窗口时，窗口里只有用户自己的页：导航必须自己补建任务页，
    // 所以预执行阶段不能先把“没有受控页”当成失败返回。
    const f = await fixture(200);
    f.tabs.query.mockResolvedValue([
      { id: 9, windowId: 200, url: "https://user.test", active: true },
    ] as chrome.tabs.Tab[]);
    const request: RequestFrame = { id: "r", method: "tool.navigate", params: { session_id: "agent" } };
    expect(
      await prepareBackgroundExecution(
        f.manager,
        request,
        f.cdp,
        f.tabs,
        new AbortController().signal,
      ),
    ).toBeUndefined();
    expect(request.params).not.toHaveProperty("tab_id");
  });

  it("still reports a missing controlled page for tools that cannot create one", async () => {
    const f = await fixture(200);
    f.tabs.query.mockResolvedValue([
      { id: 9, windowId: 200, url: "https://user.test", active: true },
    ] as chrome.tabs.Tab[]);
    expect(
      await prepareBackgroundExecution(
        f.manager,
        { id: "r", method: "tool.click", params: { session_id: "agent" } },
        f.cdp,
        f.tabs,
        new AbortController().signal,
      ),
    ).toMatchObject({ code: "not_found", message: expect.stringContaining("no controlled task page") });
    expect(
      await prepareBackgroundExecution(
        f.manager,
        { id: "r2", method: "tool.navigate_back", params: { session_id: "agent" } },
        f.cdp,
        f.tabs,
        new AbortController().signal,
      ),
    ).toMatchObject({ code: "not_found" });
  });

  it("does not infer control from same-window passive access", async () => {
    const f = await fixture();
    await prepareBackgroundExecution(
      f.manager,
      { id: "r", method: "tool.snapshot", params: { session_id: "agent", tab_id: 7 } },
      f.cdp,
      f.tabs,
      new AbortController().signal,
    );
    expect(f.cdp.acquireBackgroundExecution).not.toHaveBeenCalled();
  });

  it("releases a target returned while setup was pending", async () => {
    const f = await fixture();
    f.ctx.borrowedTabs.set(7, { tabId: 7, originalWindowId: 200, originalIndex: 1 });
    f.cdp.acquireBackgroundExecution.mockImplementation(async () => {
      f.ctx.borrowedTabs.delete(7);
    });
    expect(
      await prepareBackgroundExecution(
        f.manager,
        { id: "r", method: "tool.observe", params: { session_id: "agent", tab_id: 7 } },
        f.cdp,
        f.tabs,
        new AbortController().signal,
      ),
    ).toMatchObject({ code: "cancelled" });
    expect(f.cdp.releaseSessionTab).toHaveBeenCalledWith("agent", 7);
  });

  it("pins default targeting and reports setup failure instead of waiting for readiness", async () => {
    const f = await fixture();
    f.ctx.agentCreatedTabs.add(1);
    f.cdp.acquireBackgroundExecution.mockRejectedValue(new Error("unsupported"));
    const req: RequestFrame = { id: "r", method: "tool.observe", params: { session_id: "agent" } };
    expect(
      await prepareBackgroundExecution(f.manager, req, f.cdp, f.tabs, new AbortController().signal),
    ).toMatchObject({ code: "cdp_failed", message: expect.stringContaining("unsupported") });
    expect(req.params).toMatchObject({ tab_id: 1 });
  });
});
