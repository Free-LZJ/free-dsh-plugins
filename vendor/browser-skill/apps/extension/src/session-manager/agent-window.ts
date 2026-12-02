/**
 * Wrapper around `chrome.windows.*` for creating / closing the
 * dedicated Agent Window each session owns.
 *
 * Kept behind an interface so the SessionManager can be unit-tested
 * with a fake chrome.windows implementation (see
 * `__tests__/manager.test.ts`).
 */

export interface AgentWindowApi {
  create(url: string, opts?: AgentWindowCreateOptions): Promise<AgentWindowCreation>;
  remove(windowId: number): Promise<void>;
  /**
   * Keep a freshly created window out of the person's way. The fork never asks
   * them to watch the agent work, and an adopted session closes the window soon
   * after it stops holding a page.
   */
  minimize?(windowId: number): Promise<void>;
  /**
   * 会话工作的窗口：用户最近聚焦的普通窗口。
   *
   * fork 改动：普通会话不再自己开窗，start 只认领一个已有窗口，第一个真正
   * 需要页面的动作才在那里新建标签页。返回 null 表示浏览器里没有普通窗口，
   * 调用方回退到自建窗口。测试替身可以省略，省略时保留旧的建窗行为。
   */
  findAnchorWindow?(incognito: boolean): Promise<number | null>;
  /**
   * Guarantee the Agent Window has an active, CDP-navigable tab.
   * `chrome://` pages (including the New Tab page) reject `Page.navigate`,
   * so sessions bootstrap with `about:blank` instead.
   *
   * Resolves with the id of the activated (or newly created) tab, so callers
   * can track the session's home tab without re-querying Chrome.
   */
  ensureActiveTab(windowId: number, url: string, ownedTabIds: ReadonlySet<number>): Promise<number>;
}

/** Resource identities captured from the creation result, before initialization. */
export interface AgentWindowCreation {
  windowId: number;
  initialTabIds: number[];
  incognito?: boolean;
}

/** Creation hints for a new Agent Window. */
export interface AgentWindowCreateOptions {
  /** Optional outer size in CSS pixels. */
  size?: { width: number; height: number };
  /** Background by default; explicit viewing and human help may take focus. */
  focused?: boolean;
  /** Start background Agent Windows minimized so they never paint a normal frame. */
  minimized?: boolean;
  /** Use Chrome's shared incognito browsing session. */
  incognito?: boolean;
  /** Live or initializing Agent Windows that must never donate a seed tab. */
  excludeWindowIds?: ReadonlySet<number>;
}

/** Initial tab URL for every new session's Agent Window. */
export const AGENT_WINDOW_HOME = "about:blank";

async function isLinuxPlatform(): Promise<boolean> {
  if (typeof chrome === "undefined" || typeof chrome.runtime?.getPlatformInfo !== "function") {
    return false;
  }
  const info = await chrome.runtime.getPlatformInfo().catch(() => undefined);
  return info?.os === "linux";
}

export const chromeAgentWindowApi: AgentWindowApi = {
  async create(url: string, opts: AgentWindowCreateOptions = {}): Promise<AgentWindowCreation> {
    if (opts.incognito && !(await chrome.extension.isAllowedIncognitoAccess())) {
      throw new Error(
        "Incognito access is disabled. Open chrome://extensions → BrowserSkill → Details → Allow in incognito, then retry.",
      );
    }
    const focused = opts.focused ?? false;
    const minimized = !focused && Boolean(opts.minimized);
    const incognito = opts.incognito ?? false;
    const size = opts.size ? { width: opts.size.width, height: opts.size.height } : {};
    // On Linux/X11, `chrome.windows.create({ focused: false, url })` runs `Navigate()`
    // on an empty window (`kShowWindow` -> `X11Window::Show(false)`) before reaching
    // `ShowInactive()`, stealing X11 focus. Moving a pre-created inactive tab via
    // `tabId` skips `Navigate()` so `ShowInactive()` maps with `_NET_WM_USER_TIME=0`.
    let seedTabId: number | undefined;
    if (
      !focused &&
      typeof chrome.windows.getAll === "function" &&
      typeof chrome.tabs?.create === "function" &&
      (await isLinuxPlatform())
    ) {
      const windows = await chrome.windows.getAll({ windowTypes: ["normal"] }).catch(() => []);
      const candidates = windows.filter(
        (w) =>
          typeof w.id === "number" &&
          Boolean(w.incognito) === incognito &&
          !opts.excludeWindowIds?.has(w.id),
      );
      const donor = candidates.find((w) => w.focused) ?? candidates[0];
      if (typeof donor?.id === "number") {
        const seeded = await chrome.tabs
          .create({ windowId: donor.id, url, active: false })
          .catch(() => undefined);
        if (typeof seeded?.id === "number") seedTabId = seeded.id;
      }
    }
    let win: chrome.windows.Window | undefined;
    try {
      // Chromium rejects combining `state: "minimized"` with `width`/`height` on
      // `windows.create`. Create unsized background windows directly minimized, and
      // transition sized background windows immediately after creation.
      win = await chrome.windows.create({
        type: "normal",
        focused,
        ...(minimized && !opts.size ? { state: "minimized" } : {}),
        incognito,
        ...(seedTabId !== undefined ? { tabId: seedTabId } : { url }),
        ...size,
      });
      if (typeof win?.id !== "number") {
        throw new Error("[bh] chrome.windows.create returned no window id");
      }
    } catch (err) {
      if (seedTabId !== undefined) {
        await chrome.tabs?.remove?.(seedTabId).catch(() => {});
      }
      throw err;
    }
    if (minimized && opts.size && typeof chrome.windows.update === "function") {
      try {
        await chrome.windows.update(win.id, { state: "minimized" });
      } catch (err) {
        await chrome.windows.remove?.(win.id).catch(() => {});
        throw err;
      }
    }
    const tabIds = (win.tabs ?? []).flatMap((tab) => (typeof tab.id === "number" ? [tab.id] : []));
    return {
      windowId: win.id,
      incognito: win.incognito,
      initialTabIds: tabIds.length > 0 || seedTabId === undefined ? tabIds : [seedTabId],
    };
  },
  async minimize(windowId: number): Promise<void> {
    await chrome.windows.update(windowId, { state: "minimized" });
  },
  async findAnchorWindow(incognito: boolean): Promise<number | null> {
    const matches = (win: chrome.windows.Window | undefined) =>
      typeof win?.id === "number" && (win.incognito ?? false) === incognito;
    try {
      // getLastFocused 就是「用户最后待过的窗口」，比遍历更贴近直觉。
      if (typeof chrome.windows.getLastFocused === "function") {
        const last = await chrome.windows.getLastFocused({
          populate: false,
          windowTypes: ["normal"],
        });
        if (matches(last)) return last.id ?? null;
      }
    } catch {
      // 没有普通窗口时 Chrome 直接抛错，继续走下面的全量查询。
    }
    try {
      if (typeof chrome.windows.getAll === "function") {
        const windows = await chrome.windows.getAll({ populate: false, windowTypes: ["normal"] });
        const match = windows.find((win) => matches(win));
        return match?.id ?? null;
      }
    } catch {
      // 查询失败只说明拿不到窗口列表，不能把会话启动拖垮。
    }
    // 替身或受限环境没有 windows 查询 API 时返回 null，调用方退化成自建
    // Agent Window（旧行为），而不是在启动路径上抛 TypeError。
    return null;
  },
  async remove(windowId: number): Promise<void> {
    // Callers decide whether a missing/failed removal is benign. In
    // particular, transactional session-start cleanup must be able to
    // surface a window it could not remove instead of reporting a false
    // cancellation success while the Agent Window remains open.
    await chrome.windows.remove(windowId);
  },
  async ensureActiveTab(
    windowId: number,
    url: string,
    ownedTabIds: ReadonlySet<number>,
  ): Promise<number> {
    const tabs = await chrome.tabs.query({ windowId });
    // A user may have opened a tab while window initialization was pending.
    // Reuse only a tab whose identity came from our creation result.
    const first = tabs.find((t) => t.id !== undefined && ownedTabIds.has(t.id));
    if (first?.id !== undefined) {
      if (!first.active) {
        await chrome.tabs.update(first.id, { active: true });
      }
      return first.id;
    }
    // Creating an active tab directly in a background window steals OS window focus on macOS Chromium.
    const created = await chrome.tabs.create({ windowId, url, active: false });
    if (typeof created?.id !== "number") {
      throw new Error("[bh] chrome.tabs.create returned no tab id");
    }
    try {
      await chrome.tabs.update(created.id, { active: true });
    } catch (err) {
      await chrome.tabs.remove(created.id).catch(() => {});
      throw err;
    }
    return created.id;
  },
};
