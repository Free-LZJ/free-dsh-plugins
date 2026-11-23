import { isAgentControlledTab, type SessionManager } from "./manager";
import { watchPopupFocus } from "./popup-focus";
import { beginTabCreation } from "./tab-creation";

const INPUT_WINDOW_MS = 100;
const CANDIDATE_BUDGET_MS = 500;

/** Browser source relationships are not proof of creation by an agent.
 * Only observe a short interval starting at actual click/key dispatch. Same-window
 * targets may be controlled, but are never added to the destructive cleanup set.
 * Cross-window or late targets retain the explicit borrow flow. */
export async function withTaskPopups<T>(
  manager: SessionManager,
  params: { session_id?: string; tab_id?: number },
  run: (inputSent: (tabId: number) => void) => Promise<T>,
  onClaimed?: (tabId: number, windowId: number) => void,
  signal?: AbortSignal,
): Promise<T> {
  const task = params.session_id ? manager.get(params.session_id) : null;
  const targets = globalThis.chrome?.webNavigation?.onCreatedNavigationTarget;
  if (!task || !targets || signal?.aborted) return run(() => {});
  const focus = watchPopupFocus(task.agentWindowId);
  let observedPopup = false;
  let finishCreation: (() => void) | undefined;
  let active = true;
  let listening = false;
  let observationEnded = Promise.resolve();
  let finishObservation = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const invalid = new Set<number>();
  const candidates = new Map<number, Promise<boolean>>();
  const live = () =>
    active &&
    !signal?.aborted &&
    manager.get(task.sessionId) === task &&
    !manager.isWindowCloseExpected(task);
  const validSource = async (id: number) => {
    if (!live() || invalid.has(id)) return false;
    // fork：「来源是否属于本会话」由控制权判定，不再要求来源页留在任务窗口里 ——
    // 否则认领了跨窗口弹窗之后，在那一页上再点出的弹窗又跟不过去。
    // 这里不能用 task.remote 当开关：本机就地接管会话的 remote 是 false，而它们的
    // 来源页正是登记在 agentCreatedTabs / borrowedTabs / observedTabs 里的那些。
    if (isAgentControlledTab(task, id)) return true;
    if (task.remote) return false;
    // 非协作模式（没有控制权登记簿）仍退回上游的窗口归属判定。
    try {
      const tab = await chrome.tabs.get(id);
      return live() && !invalid.has(id) && tab.windowId === task.agentWindowId;
    } catch {
      return false;
    }
  };
  const created = ({
    sourceTabId,
    sourceFrameId,
    tabId,
  }: {
    sourceTabId: number;
    sourceFrameId: number;
    tabId: number;
  }) => {
    const parent = candidates.get(sourceTabId);
    if (!live() || !listening || sourceFrameId !== 0 || !parent || candidates.has(tabId)) return;
    const work = Promise.resolve()
      .then(async () => {
        if (!(await parent) || !(await validSource(sourceTabId))) return false;
        const tab = await chrome.tabs.get(tabId);
        if (
          !(await validSource(sourceTabId)) ||
          invalid.has(tabId) ||
          manager.findBorrowingSession(tabId, task.sessionId) ||
          manager.findControllingSession(tabId)
        )
          return false;
        // fork：点击派生出的窗口（target=_blank 新窗口、外链自带窗口）也认领。
        // 上游只认领同一任务窗口里的弹窗，跨窗口弹窗要求用户手动 borrow，
        // 于是「点外链跳到新窗口」就跟不过去。这里放宽 windowId 限制：只要有输入
        // 派生的证据（sourceFrameId===0 + 来源 tab 属于本会话 + 输入时间窗），
        // 新窗口里的页同样进 observedTabs（非破坏性：stop 只释放不关窗）。
        // Non-destructive authority: stop releases this tab and preserves its window.
        (task.observedTabs ??= new Set()).add(tabId);
        observedPopup = true;
        onClaimed?.(tabId, tab.windowId);
        return true;
      })
      .catch((error) => {
        console.warn("[bsk] popup observation failed", error);
        return false;
      });
    candidates.set(tabId, work);
  };
  const stopListening = () => {
    listening = false;
    clearTimeout(timer);
    targets.removeListener(created);
    finishObservation();
  };
  const invalidate = (id: number) => {
    invalid.add(id);
  };
  const abort = () => {
    active = false;
    stopListening();
    chrome.tabs.onRemoved?.removeListener(invalidate);
    chrome.tabs.onDetached?.removeListener(invalidate);
  };
  const inputSent = (tabId: number) => {
    if (!live()) return;
    if (params.tab_id !== undefined && tabId !== params.tab_id) return;
    focus.arm();
    finishCreation ??= beginTabCreation(task);
    candidates.set(tabId, Promise.resolve(true));
    if (!listening) {
      observationEnded = new Promise<void>((resolve) => {
        finishObservation = resolve;
      });
      targets.addListener(created);
    }
    listening = true;
    clearTimeout(timer);
    timer = setTimeout(stopListening, INPUT_WINDOW_MS);
  };
  chrome.tabs.onRemoved?.addListener(invalidate);
  chrome.tabs.onDetached?.addListener(invalidate);
  signal?.addEventListener("abort", abort, { once: true });
  try {
    return await run(inputSent);
  } finally {
    // Chrome may deliver navigation-target events after the input response.
    // Finish the interval armed by the last input; only input can extend it.
    await observationEnded;
    stopListening();
    await settleOrExpire(Promise.all(candidates.values()), signal);
    await focus.finish(() => observedPopup && live());
    active = false;
    signal?.removeEventListener("abort", abort);
    chrome.tabs.onRemoved?.removeListener(invalidate);
    chrome.tabs.onDetached?.removeListener(invalidate);
    finishCreation?.();
  }
}

async function settleOrExpire(work: Promise<unknown>, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return;
  let abort = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      work,
      new Promise<void>((resolve) => {
        abort = resolve;
        signal?.addEventListener("abort", abort, { once: true });
        timer = setTimeout(resolve, CANDIDATE_BUDGET_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}
