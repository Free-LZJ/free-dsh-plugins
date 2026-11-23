import { type ControllerInfo, controllerColor } from "@/lib/controller-info";
import { AGENT_WINDOW_HOME, type AgentWindowApi, chromeAgentWindowApi } from "./agent-window";
import { RefStore } from "./ref-store";

export interface SessionContext {
  controller?: ControllerInfo;
  /** Incognito sessions cannot borrow user tabs. Absent means a normal window. */
  incognito?: boolean;
  /** Remote connections retain dedicated windows, with explicit page ownership. */
  remote?: boolean;
  sessionId: string;
  agentWindowId: number;
  /**
   * False once the session adopted the person's own window instead of the one
   * created at start. Stop must never close a window this session does not own,
   * and a tab reordered inside that window is not a lost task page.
   */
  ownsWindow?: boolean;
  refStore: RefStore;
  /** Negotiated once per session; omitted clients retain strict observations. */
  controlPolicy?: "strict" | "target";
  borrowedTabs: Map<number, BorrowedTab>;
  /**
   * Tabs explicitly claimed by the agent because it created them. This
   * includes the Agent Window's home tab and tabs created by `tool.tab_create`.
   * Tabs opened through Chrome UI never enter this set.
   */
  agentCreatedTabs: Set<number>;
  /** Observed same-window popups: controllable, but preserved by session stop. */
  observedTabs?: Set<number>;
  /** Unclassified arrivals and failed external moves must not become implicit tool targets. */
  pendingRoutingTabs?: Set<number>;
  createdAtMs: number;
}

/** Whether this session has explicitly claimed control of `tabId`. */
export function isAgentControlledTab(ctx: SessionContext, tabId: number): boolean {
  // 默认目标解析现在每次都要问「这页是不是本会话的」，因此这里对残缺的上下文
  // 也要稳妥回答：没有登记簿就当未接管，绝不能因为缺字段把工具调用打崩。
  return (
    (ctx.agentCreatedTabs?.has(tabId) ?? false) ||
    (ctx.borrowedTabs?.has(tabId) ?? false) ||
    (ctx.observedTabs?.has(tabId) ?? false)
  );
}

export interface BorrowedTabGroupMetadata {
  title?: string;
  color?: chrome.tabGroups.ColorEnum;
  collapsed?: boolean;
}

export interface BorrowedTab {
  tabId: number;
  originalWindowId: number;
  originalIndex: number;
  /** Left-hand neighbor tab ID in the original window at borrow time. */
  leftNeighborTabId?: number;
  /** Right-hand neighbor tab ID in the original window at borrow time. */
  rightNeighborTabId?: number;
  /** Ordered left-hand neighbor tab IDs (closest to farthest) in the original window. */
  leftNeighborTabIds?: number[];
  /** Ordered right-hand neighbor tab IDs (closest to farthest) in the original window. */
  rightNeighborTabIds?: number[];
  /** Original Chrome Tab Group ID (>= 0 when grouped). */
  originalGroupId?: number;
  /** Snapshot of the original Tab Group's properties for recreating single-tab groups. */
  originalGroup?: BorrowedTabGroupMetadata;
  /** Whether the tab was pinned in the original window before borrowing. */
  originalPinned?: boolean;
}

export interface BorrowReservation {
  release(): void;
  commit(entry: BorrowedTab): void;
}

export interface SessionManagerOptions {
  remote?: () => boolean;
  agentWindow?: AgentWindowApi;
  now?: () => number;
}

/** Options for starting a session's Agent Window. */
export interface SessionStartOptions {
  controller?: ControllerInfo;
  /** Use Chrome's shared incognito browsing session. */
  incognito?: boolean;
  /** Optional Agent Window outer size in CSS pixels. */
  size?: { width: number; height: number };
  /** Background by default; true explicitly opens the window in front. */
  focused?: boolean;
  /** Cancellation for the transactional Agent Window startup sequence. */
  signal?: AbortSignal;
}

export class SessionStartCleanupError extends Error {
  readonly windowId: number;
  readonly startupError: unknown;
  readonly cleanupError: unknown;

  constructor(windowId: number, startupError: unknown, cleanupError: unknown) {
    const startupMessage =
      startupError instanceof Error ? startupError.message : String(startupError);
    const cleanupMessage =
      cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
    super(
      `session_start failed (${startupMessage}) and cleanup of Agent Window ${windowId} failed: ${cleanupMessage}`,
    );
    this.name = "SessionStartCleanupError";
    this.windowId = windowId;
    this.startupError = startupError;
    this.cleanupError = cleanupError;
  }
}

function sessionStartAbortError(): Error {
  const error = new Error("session_start aborted");
  error.name = "AbortError";
  return error;
}

function throwIfSessionStartAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw sessionStartAbortError();
}

/**
 * Owner of all live agent sessions inside the extension.
 *
 * The daemon side has its own `SessionRegistry`; this class is the
 * extension-side mirror that holds the per-session Agent Window id,
 * ref-store, and borrowed-tab table. Tool implementations (M6+) read
 * from here to map a `session_id` back to "which Chrome window /
 * which ref / which borrowed tab".
 *
 * Designed to be unit-testable: chrome.* is injected via `AgentWindowApi`
 * so vitest never touches a real `chrome.windows` object.
 */
export class SessionManager {
  private readonly remote: () => boolean;
  private readonly sessions = new Map<string, SessionContext>();
  private readonly windowIndex = new Map<number, string>();
  private readonly borrowReservations = new Map<number, string>();
  private readonly expectedWindowClosures = new WeakSet<SessionContext>();
  private readonly agentWindow: AgentWindowApi;
  private readonly now: () => number;

  constructor(options: SessionManagerOptions = {}) {
    this.remote = options.remote ?? (() => false);
    this.agentWindow = options.agentWindow ?? chromeAgentWindowApi;
    this.now = options.now ?? Date.now;
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  get(sessionId: string): SessionContext | null {
    return this.sessions.get(sessionId) ?? null;
  }

  isWindowCloseExpected(ctx: SessionContext): boolean {
    return this.expectedWindowClosures.has(ctx);
  }

  /** Mark only the committed window/tab removal stage of session.stop. */
  async withExpectedWindowClose<T>(ctx: SessionContext, close: () => Promise<T>): Promise<T> {
    this.expectedWindowClosures.add(ctx);
    try {
      return await close();
    } finally {
      // Failed teardown must not hide a later user-initiated close.
      this.expectedWindowClosures.delete(ctx);
    }
  }

  findByWindowId(windowId: number): SessionContext | null {
    const id = this.windowIndex.get(windowId);
    return id ? (this.sessions.get(id) ?? null) : null;
  }

  list(): SessionContext[] {
    return Array.from(this.sessions.values());
  }

  invalidateTabRefs(tabId: number): void {
    for (const ctx of this.sessions.values()) ctx.refStore.invalidateTab(tabId);
  }

  remapTabChildFrames(tabId: number, remapped: ReadonlyMap<string, string>): void {
    for (const ctx of this.sessions.values()) {
      ctx.refStore.remapChildFrameSessions(tabId, remapped);
    }
  }

  invalidateTabChildFrames(
    tabId: number,
    stale: { sessionIds: ReadonlySet<string>; frameIds: ReadonlySet<string> },
  ): void {
    for (const ctx of this.sessions.values()) {
      const ownsTab = isAgentControlledTab(ctx, tabId) || Boolean(ctx.observedTabs?.has(tabId));
      ctx.refStore.invalidateChildFrames(tabId, stale, ownsTab);
    }
  }

  /**
   * Forget a tab Chrome has removed, including any uncommitted borrow.
   * Whole-window closures keep committed borrows until the window-removed
   * handler reports which user tabs could not be returned.
   */
  forgetClosedTab(tabId: number, { isWindowClosing = false } = {}): void {
    this.borrowReservations.delete(tabId);
    this.invalidateTabRefs(tabId);
    for (const ctx of this.sessions.values()) {
      ctx.agentCreatedTabs.delete(tabId);
      ctx.observedTabs?.delete(tabId);
      if (!isWindowClosing) ctx.borrowedTabs.delete(tabId);
    }
  }

  /** All kinds of committed control, not just borrowed tabs. */
  findControllingSession(tabId: number): string | null {
    return this.list().find((ctx) => isAgentControlledTab(ctx, tabId))?.sessionId ?? null;
  }

  /** Observation does not follow a page moved out by the browser user. */
  releaseObservedTab(tabId: number): string[] {
    const released: string[] = [];
    for (const ctx of this.sessions.values()) {
      if (ctx.observedTabs?.delete(tabId)) {
        ctx.refStore.invalidateTab(tabId);
        released.push(ctx.sessionId);
      }
    }
    return released;
  }

  /**
   * Look up whether `tabId` is currently borrowed by some *other*
   * session than the one calling. Used by M8 `tab_borrow` to refuse
   * a second borrow on the same Chrome tab, and by `tab_close` to
   * tell apart "user tab" from "another session's borrowed tab"
   * (which we must not allow direct access to).
   *
   * Returns the borrowing session id when applicable, otherwise null.
   */
  findBorrowingSession(tabId: number, currentSessionId: string | null): string | null {
    for (const ctx of this.sessions.values()) {
      if (ctx.sessionId === currentSessionId) continue;
      if (ctx.borrowedTabs.has(tabId)) return ctx.sessionId;
    }
    const reservedBy = this.borrowReservations.get(tabId);
    if (reservedBy && reservedBy !== currentSessionId) return reservedBy;
    return null;
  }

  /**
   * Reserve a tab for `tool.tab_borrow` before the handler performs any
   * awaited Chrome work. This closes the cross-session race between the
   * "is anyone borrowing this tab?" check and the eventual borrowedTabs
   * write after `chrome.tabs.move`.
   */
  tryReserveBorrow(tabId: number, sessionId: string): BorrowReservation | { borrowedBy: string } {
    const borrowedBy =
      this.borrowReservations.get(tabId) ??
      this.findControllingSession(tabId) ??
      this.findBorrowingSession(tabId, sessionId);
    if (borrowedBy) return { borrowedBy };
    this.borrowReservations.set(tabId, sessionId);
    let closed = false;
    const release = () => {
      if (closed) return;
      closed = true;
      if (this.borrowReservations.get(tabId) === sessionId) {
        this.borrowReservations.delete(tabId);
      }
    };
    return {
      release,
      commit: (entry) => {
        if (closed) return;
        const ctx = this.sessions.get(sessionId);
        if (!ctx) {
          release();
          throw new Error(`session ${sessionId} disappeared during tab_borrow`);
        }
        if (this.borrowReservations.get(tabId) !== sessionId) {
          throw new Error(`tab ${tabId} borrow reservation disappeared before commit`);
        }
        ctx.borrowedTabs.set(tabId, entry);
        release();
      },
    };
  }

  /**
   * Register a session on the window it will work in.
   *
   * fork 改动：普通会话不再每次新开浏览器窗口。start 只认领用户最近聚焦的
   * 普通窗口（不建标签页、不动焦点），第一个真正需要页面的动作才在这个窗口
   * 里补一个标签页。远程任务与无痕会话仍需要独占窗口，浏览器一个普通窗口都
   * 没有时也只能自建。
   */
  async start(sessionId: string, opts: SessionStartOptions = {}): Promise<SessionContext> {
    if (this.sessions.has(sessionId)) {
      throw new Error(`[bh] session ${sessionId} already exists`);
    }
    throwIfSessionStartAborted(opts.signal);
    const incognito = opts.incognito === true;
    if (!incognito && !this.remote() && this.agentWindow.findAnchorWindow) {
      const anchor = await this.agentWindow.findAnchorWindow(incognito);
      throwIfSessionStartAborted(opts.signal);
      if (anchor !== null) {
        const ctx: SessionContext = {
          controller: this.controllerFor(sessionId, opts.controller),
          sessionId,
          agentWindowId: anchor,
          // 窗口是用户的：stop 不会关闭它，窗口里的标签页移动也不算任务丢失。
          ownsWindow: false,
          refStore: new RefStore(),
          borrowedTabs: new Map(),
          agentCreatedTabs: new Set(),
          createdAtMs: this.now(),
        };
        this.sessions.set(sessionId, ctx);
        // 不写 windowIndex：窗口要等会话真的在里面拿到第一个页面才算任务窗口，
        // 否则用户自己的窗口会被当成 Agent Window，标签页路由全部失效。
        return ctx;
      }
    }
    return this.startWithAgentWindow(sessionId, opts);
  }

  /**
   * Fallback: create a dedicated window (remote tasks, incognito, or a browser
   * with no normal window at all).
   */
  private async startWithAgentWindow(
    sessionId: string,
    opts: SessionStartOptions = {},
  ): Promise<SessionContext> {

    let windowId: number | null = null;
    const agentCreatedTabs = new Set<number>();
    try {
      const { signal: _signal, controller: _controller, ...createOptions } = opts;
      const created = await this.agentWindow.create(AGENT_WINDOW_HOME, createOptions);
      windowId = created.windowId;
      for (const tabId of created.initialTabIds) agentCreatedTabs.add(tabId);
      if (opts.incognito && !created.incognito) {
        throw new Error(
          "The browser did not create an incognito Agent Window; session start refused.",
        );
      }
      throwIfSessionStartAborted(opts.signal);
      const homeTabId = await this.agentWindow.ensureActiveTab(
        windowId,
        AGENT_WINDOW_HOME,
        agentCreatedTabs,
      );
      agentCreatedTabs.add(homeTabId);
      throwIfSessionStartAborted(opts.signal);
      // Never make the person watch: the window exists to hold task pages, and
      // once a page is adopted in place it has nothing to hold at all.
      try {
        await this.agentWindow.minimize?.(windowId);
      } catch (error) {
        console.debug("[bsk] could not minimize the Agent Window", error);
      }

      const ctx: SessionContext = {
        controller: this.controllerFor(sessionId, opts.controller),
        incognito: created.incognito ?? false,
        ...(this.remote() ? { remote: true } : {}),
        sessionId,
        agentWindowId: windowId,
        ownsWindow: true,
        refStore: new RefStore(),
        borrowedTabs: new Map(),
        // Capture ownership at creation, before initialization can fail.
        // Later tabs remain free until `tab_create` or `tab_borrow` identifies
        // them by their concrete Chrome tab id.
        agentCreatedTabs,
        createdAtMs: this.now(),
      };
      this.sessions.set(sessionId, ctx);
      this.windowIndex.set(windowId, sessionId);
      return ctx;
    } catch (startupError) {
      if (windowId !== null) {
        try {
          await this.agentWindow.remove(windowId);
        } catch (cleanupError) {
          // The daemon may retry stop after a failed startup rollback. Retain
          // the exact window handle until closure is confirmed.
          const pending: SessionContext = {
            controller: this.controllerFor(sessionId, opts.controller),
            incognito: opts.incognito ?? false,
            ...(this.remote() ? { remote: true } : {}),
            sessionId,
            agentWindowId: windowId,
            // 窗口是 start 自己建的：即使启动失败、会话只剩这个待清理的句柄，
            // stop 也必须有权再关它一次。
            ownsWindow: true,
            refStore: new RefStore(),
            borrowedTabs: new Map(),
            agentCreatedTabs,
            createdAtMs: this.now(),
          };
          this.sessions.set(sessionId, pending);
          this.windowIndex.set(windowId, sessionId);
          throw new SessionStartCleanupError(windowId, startupError, cleanupError);
        }
      }
      throw startupError;
    }
  }

  private controllerFor(
    sessionId: string,
    controller?: ControllerInfo,
  ): ControllerInfo | undefined {
    if (!controller) return undefined;
    return {
      ...controller,
      color: controllerColor(
        sessionId,
        controller,
        Array.from(this.sessions.values(), (ctx) => ctx.controller?.color),
      ),
    };
  }

  /**
   * Move the session onto the window that holds the page it now controls.
   *
   * 就地借用可能发生在另一个用户窗口里，会话的锚点要跟着页面走；这里只改
   * 记账，绝不新建或关闭任何窗口。窗口登记为任务窗口后，重叠层、标签页路由
   * 与「停任务不关用户窗口」的三条规则才有一致的依据。
   * @param sessionId - the live session adopting the window.
   * @param windowId - the user window that holds the adopted tab.
   */
  async adoptUserWindow(sessionId: string, windowId: number): Promise<void> {
    const ctx = this.sessions.get(sessionId);
    if (!ctx) return;
    const previous = ctx.agentWindowId;
    if (previous !== windowId) {
      // 只回收本会话自己的登记：另一个会话可能正锚定在同一个用户窗口上。
      if (this.windowIndex.get(previous) === sessionId) this.windowIndex.delete(previous);
      ctx.agentWindowId = windowId;
    } else if (this.windowIndex.get(windowId) === sessionId) {
      return;
    }
    ctx.ownsWindow = false;
    if (!this.windowIndex.has(windowId)) this.windowIndex.set(windowId, sessionId);
  }

  /**
   * Tear down a session: close its Agent Window and drop the context.
   *
   * `dropOnly = true` skips closing the window — used when the user
   * already closed it manually (M5.4 path) so we don't accidentally
   * close a window that has been re-purposed.
   */
  async stop(
    sessionId: string,
    options: { dropOnly?: boolean } = {},
  ): Promise<SessionContext | null> {
    const ctx = this.sessions.get(sessionId);
    if (!ctx) return null;
    if (!options.dropOnly) {
      // fork 改动：只有会话自己创建的窗口（远程/无痕/兜底/启动失败待清理）才关；
      // 锚定到用户窗口的会话一定显式登记了 ownsWindow: false，永远不关。
      if (ctx.ownsWindow !== false) {
        try {
          await this.agentWindow.remove(ctx.agentWindowId);
        } catch (error) {
          // 关窗失败不能当成功：窗口还在，会话登记也必须在，daemon 才能重试
          // stop 把残留的 Agent Window 与标签页收干净。
          console.debug("[bsk] could not close the session window", error);
          throw error;
        }
      }
    }
    if (this.sessions.get(sessionId) === ctx) this.release(sessionId);
    return ctx;
  }

  /** End ownership synchronously, without moving or closing any browser page. */
  release(sessionId: string): SessionContext | null {
    const ctx = this.sessions.get(sessionId);
    if (!ctx) return null;
    this.sessions.delete(sessionId);
    // 只回收本会话的窗口登记：锚定到同一个用户窗口的其他会话还要靠它路由。
    if (this.windowIndex.get(ctx.agentWindowId) === sessionId) {
      this.windowIndex.delete(ctx.agentWindowId);
    }
    for (const [tabId, owner] of this.borrowReservations) {
      if (owner === sessionId) this.borrowReservations.delete(tabId);
    }
    return ctx;
  }

  /**
   * Best-effort cleanup of every live session (emergency brake / SW
   * shutdown). Returns the set of `session_id`s that were removed.
   */
  async stopAll(options: { dropOnly?: boolean } = {}): Promise<string[]> {
    const ids = Array.from(this.sessions.keys());
    for (const id of ids) {
      await this.stop(id, options);
    }
    return ids;
  }
}
