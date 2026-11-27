/**
 * The workbench, browser half: the seats it takes and the service it offers.
 *
 * Three seats and one service.
 *
 * - `main:workbench` — the home list, drawn by `WorkbenchShell`.
 * - `sidebar.panellist` (id `workbench`, order 0) — the workbench row; the shell
 *   draws it and routes its click through `ctx.layout.selectPanel`.
 * - `settings.general.item` — the notification multi-select.
 * - `workbench` (a client service) — what an adopting plugin's browser half
 *   injects. See `./contract.ts`; this file only provides it.
 *
 * The home list is assembled here from two facts that live in different places:
 * the adopted panels (this side — a panel's title and glyph are declared by its
 * own plugin's browser half) and the stored pin list (the Host). That
 * is why the list contains the workbench's own panels and nothing else.
 *
 * @module @free-lzj/dsh-workbench/client
 */

// Type-only: the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: ctx.layout and the layout's `main` keyed-slot declaration.
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only: the renderer's Context merge, which publishes `ctx.slots`.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: the settings slot types (`settings.general.item`).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: the sidebar's `sidebar.panellist` declaration.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createElement } from 'react'
import { IconSparkleRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  WORKBENCH_FOCUS_PANEL_ID, WORKBENCH_PANEL_ID, type WorkbenchLayout,
  type WorkbenchNoticeRecord, type WorkbenchView, type RunOp, type RunRecord, type WorkbenchState,
} from '../protocol.ts'
import type { WorkbenchClientService, WorkbenchPanelDescriptor } from './contract.ts'
import { bindSelector, link } from './link.ts'
import { WorkbenchLink } from './workbench/link.ts'
import type { BoardFace, WorkbenchFace } from './workbench/board.tsx'
import { PanelRegistry, panelRows, type PanelRow } from './registry.ts'
import { createTriageSource } from './rules.tsx'
import { WorkbenchIcon, WorkbenchShell, FocusShell, type WorkbenchShellProps } from './shell.tsx'
import { withPanelBoundary } from './boundary.tsx'
import { WorkbenchSettingsRow } from './settings-row.tsx'
import { createPageFace, desktopBlockedReason } from './surfaces.ts'
import { installWorkbenchStyles } from './styles.ts'
import { en, zh, type WorkbenchLocaleKey } from './locales.ts'
import { AbilitiesPanel } from './abilities/AbilitiesPanel.tsx'
import { en as abilitiesEn, zh as abilitiesZh, type AbilitiesLocaleKey } from './abilities/locales.ts'
import { installStyles as installAbilitiesStyles } from './abilities/styles.ts'

/** The workbench's two main panels, as the seat that speaks. */
type WorkbenchSeat = 'workbench' | 'workbench-focus'

export type { WorkbenchClientService, WorkbenchPanelDescriptor, StandalonePanelOptions } from './contract.ts'
export { WORKBENCH_SERVICE, workbenchService } from './contract.ts'
export { useWorkbenchPanel } from './register.ts'
export type { ChannelInfo, WorkbenchLayout, WorkbenchNotice, WorkbenchNoticeRecord, WorkbenchHostState } from '../protocol.ts'
export type { PanelRow } from './registry.ts'
export { WORKBENCH_PANEL_ID } from '../protocol.ts'
export { WorkbenchIcon } from './shell.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Workbench copy. */
    workbench: WorkbenchLocaleKey
    /** 内置能力目录页的文案。 */
    'panel.abilities': AbilitiesLocaleKey
  }
}

/** Dictionary namespace owned by this plugin. */
export const NS = 'workbench'

/** 内置能力目录页的词典命名空间：页面文案自成一套，不混进工作台主词典。 */
const ABILITIES_NS = 'panel.abilities'

/** 内置能力目录页的面板 id（`main` 槽的 key，也是首页那一行的 id）。 */
const ABILITIES_PANEL_ID = 'abilities'

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'layout']

/** Id of the notification settings row this plugin contributes. */
export const SETTINGS_ROW_ID = 'workbench.notifications'

/** How many notices this page keeps before the Host's stored list takes over. */
const LIVE_NOTICE_LIMIT = 50

/**
 * Mount the workbench.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'workbench: dictionaries')
  ctx.effect(() => installWorkbenchStyles(), 'workbench: styles')
  // 内置能力目录页有自己的词典命名空间与样式表：它长得像一块面板，不借工作台主词典。
  const at = ctx.locale.bind(ABILITIES_NS)
  ctx.effect(() => ctx.locale.register(ABILITIES_NS, { zh: abilitiesZh, en: abilitiesEn }), 'workbench: abilities dictionaries')
  ctx.effect(() => installAbilitiesStyles(), 'workbench: abilities styles')

  const registry = new PanelRegistry()
  // 规则视图的数据源：引擎由本包的 Host 半边持有，页面读 `/dsh-workbench/rules/*`。
  const triage = createTriageSource()
  const face = createPageFace()
  const workbenchLink = new WorkbenchLink()
  const useBoard = bindSelector<WorkbenchState | undefined>(workbenchLink)
  /**
   * 会话导航（可选）。
   *
   * 由工作区页提供：`openSession(sessionId)` 精确打开一条会话。没装它、或它比本页晚
   * 挂载，都只意味着聚焦页少一个按钮——不是工作台起不来（同 `rules/design-patterns.md`
   * 对可选依赖的要求）。
   */
  let sessionNavigation: { openSession?(target: string): void } | undefined
  ctx.inject(['uiWorkspace'], (inner) => {
    sessionNavigation = inner.get('uiWorkspace') as typeof sessionNavigation
    inner.effect(() => () => {
      sessionNavigation = undefined
    }, 'workbench: session navigation')
  })

  let liveNotices: readonly WorkbenchNoticeRecord[] = []

  /**
   * The rows the home list draws.
   *
   * Both inputs move independently — a plugin can adopt at any moment, and the
   * user can pin from another tab — so the join happens per read and the
   * snapshot reference changes only when a row actually differs.
   */
  const rows: { getSnapshot(): readonly PanelRow[]; subscribe(fn: () => void): () => void } = (() => {
    const listeners = new Set<() => void>()
    let snapshot: readonly PanelRow[] = []
    const recompute = (): void => {
      const state = link.getSnapshot()
      const next = panelRows(registry.getSnapshot(), state?.pinned ?? [])
      if (sameRows(snapshot, next)) return
      snapshot = next
      for (const listener of [...listeners]) listener()
    }
    registry.subscribe(recompute)
    link.subscribe(recompute)
    return {
      getSnapshot: () => snapshot,
      subscribe: (fn) => {
        listeners.add(fn)
        return () => {
          listeners.delete(fn)
        }
      },
    }
  })()
  const useRows = bindSelector<readonly PanelRow[]>(rows)
  const notices = {
    getSnapshot: (): readonly WorkbenchNoticeRecord[] => link.getSnapshot()?.notices ?? [],
    subscribe: (fn: () => void) => link.subscribe(fn),
  }
  const useNotices = bindSelector<readonly WorkbenchNoticeRecord[]>(notices)
  const runs = {
    getSnapshot: (): readonly RunRecord[] => link.getSnapshot()?.runs ?? [],
    subscribe: (fn: () => void) => link.subscribe(fn),
  }
  const useRuns = bindSelector<readonly RunRecord[]>(runs)
  // 看板数据面只有读：写动作全在 boardFace 上，按任务 id 一个一个来。
  const workbenchFace: WorkbenchFace = {
    useBoard,
    setConnector: async (id, enabled) => {
      const ok = await workbenchLink.act({ action: 'toggle-connector', connectorId: id, enabled })
      return ok ? { ok: true } : { ok: false, message: '连接器开关没有生效' }
    },
  }
  const openSession = (sessionId: string): { readonly ok: boolean; readonly message?: string } => {
    const open = sessionNavigation?.openSession
    if (open === undefined) return { ok: false as const, message: t('focusOpenFailed', { message: '' }) }
    try {
      open.call(sessionNavigation, sessionId)
      return { ok: true as const }
    } catch (error: unknown) {
      return { ok: false as const, message: error instanceof Error ? error.message : String(error) }
    }
  }
  const canOpenSession = (): boolean => typeof sessionNavigation?.openSession === 'function'

  /**
   * 看板的数据面。
   *
   * 只读任务链：Host 已经把它们折好了（一个事件一个任务，链在 `nodes` 里），页面不再
   * 按事件 key 聚合——那是「同一件事变成好几张卡」的老病根。
   */
  /**
   * 一条任务上的写动作。
   *
   * 每个动作只发一条请求：Host 那边按 task id 改一个字段，成功与否都回一句话，
   * 页面照着显示——不做「一次改一批」，因为那会把半个任务的状态留成谜。
   */
  const actOnTask = async (
    action: 'mark-seen' | 'snooze' | 'close' | 'reopen' | 'cancel',
    taskId: string,
    extra?: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly ok: boolean; readonly message?: string }> => {
    const ok = await workbenchLink.act({ action, taskId, ...extra })
    return ok ? { ok: true } : { ok: false, message: '操作没有生效' }
  }
  const boardFace: BoardFace = {
    tasks: () => workbenchLink.getSnapshot()?.tasks ?? [],
    canOpenSession,
    openSession,
    markSeen: async (taskId) => await actOnTask('mark-seen', taskId),
    snooze: async (taskId, until) => await actOnTask('snooze', taskId, { until }),
    close: async (taskId) => await actOnTask('close', taskId),
    reopen: async (taskId) => await actOnTask('reopen', taskId),
    cancel: async (taskId) => await actOnTask('cancel', taskId),
    retry: async (taskId) => await workbenchLink.retry(taskId),
    // 看板与规则页都在 `main:workbench` 里，切视图是改一个记住的值，不是换面板。
    openRules: () => { link.setView('rules') },
    /**
     * 执行流程图的定义。
     *
     * 与编排页同一份数据（同一个 `triage`），所以实例里点亮的那张图，就是用户
     * 在规则页改的那张；两处各自读一遍会读到不同版本。
     */
    flow: async () => {
      const [graph, nodeTypes] = await Promise.all([triage.flow(), triage.nodeTypes()])
      return { flows: graph.flows, bands: graph.bands, nodeTypes, ...(graph.error === undefined ? {} : { error: graph.error }) }
    },
    canJumpTo: (target) => registry.findTaskOpener(target) !== undefined,
    /** 切到认领它的面板，再让它自己定位那条记录（邮件面板按 `mail:...` 找那封信）。 */
    jumpTo: (target) => {
      const panel = registry.findTaskOpener(target)
      if (panel === undefined) return { ok: false, message: '没有插件能打开这条记录' }
      const opened = openPanel({
        id: panel.id,
        title: panel.descriptor.title(),
        order: panel.descriptor.order ?? 0,
        pinned: false,
      })
      if (!opened.ok) return opened
      panel.descriptor.openTask?.(target)
      return { ok: true }
    },
  }

  /**
   * 把工作台首页的「现在要你处理的」显示出来。
   *
   * 点通知之后总得落到某个地方：没有会话、没有任务、没有外链的条目，落点就是它自己
   * 待着的那一屏。selectPanel 在页面还没注册时会抛，抛了也不该丢掉「已读」这一步，
   * 所以这里只把原因交回去，让调用方决定要不要说。
   * @returns 成功，或者一句能显示给人看的原因。
   */
  const revealAttention = (): { readonly ok: boolean; readonly message?: string } => {
    try {
      ctx.layout.selectPanel(WORKBENCH_PANEL_ID as Parameters<typeof ctx.layout.selectPanel>[0])
    } catch (error: unknown) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    link.setView('notify')
    return { ok: true }
  }

  /**
   * 打开一条通知的**来源**。
   *
   * 桌面通知是窗口不在前台时唯一看得见的东西，所以点它要一次做三件事：把窗口叫回前台
   * （只 window.focus() 对一个收进托盘的桌面客户端无效，见 activate-window.ts）、记成
   * 已读、再跳到它说的是哪件事。
   *
   * 落点按信息的强弱排：能精确打开的会话 > 看板上的那条任务 > 外链 > 通知列表本身。
   * @param notice - 被点开的那一条。
   * @returns 成功，或者一句能显示给人看的原因。
   */
  const openNotice = (notice: WorkbenchNoticeRecord): { readonly ok: boolean; readonly message?: string } => {
    if (notice.seenAt === undefined) link.markSeen(notice.id)
    void link.activate()
    if (notice.sessionId !== undefined && canOpenSession()) return openSession(notice.sessionId)
    if (notice.task !== undefined) {
      const jumped = boardFace.jumpTo(notice.task)
      if (jumped.ok) return jumped
    }
    if (notice.link !== undefined) {
      window.open(notice.link, '_blank', 'noreferrer')
      return { ok: true }
    }
    return revealAttention()
  }
  const views = {
    getSnapshot: (): WorkbenchView => link.viewPreference(),
    subscribe: (fn: () => void) => link.subscribe(fn),
  }
  const useView = bindSelector<WorkbenchView>(views)

  ctx.provide('workbench', {
    register: (descriptor) => registry.register(descriptor),
  } satisfies WorkbenchClientService)

  // The stream is the fast path; the Host's stored list is what survives a
  // reload. The page also performs what only a page can — the desktop
  // notification and the tone — for the notices the Host says it delivered.
  ctx.effect(() => link.onNotice(({ notice }) => {
    liveNotices = [notice, ...liveNotices].slice(0, LIVE_NOTICE_LIMIT)
    if (notice.delivered.includes('desktop')) {
      void face.raise({
        title: notice.title,
        ...(notice.body === undefined ? {} : { body: notice.body }),
        ...(notice.tone === undefined ? {} : { tone: notice.tone }),
      }, () => { openNotice(notice) })
    }
    if (notice.delivered.includes('sound')) face.chime(notice.tone)
  }), 'workbench: page channels')

  ctx.effect(() => {
    link.open(ctx.locale.getLocale().active)
    return () => {
      link.dispose()
    }
  }, 'workbench: host link')

  ctx.effect(() => {
    workbenchLink.open()
    return () => {
      workbenchLink.dispose()
    }
  }, 'workbench: workbench link')

  /**
   * 打开一个面板。
   *
   * 为什么不是一行 `selectPanel`：那个调用**会抛**（`layout.selectPanel: main panel "x"
   * is not registered`），而这里原来把抛吞掉了——于是「点进去什么也没有」，用户看到的
   * 是空白，看不到原因。
   *
   * 补注册要小心：`main` 是**键控**槽，同键同优先级再注册会直接抛
   * （`keyed slot "main" already has an entry for key "x" at priority 0`）。所以先看
   * 这条键在不在注册表里——在，就说明问题不是「没注册」，补一次只会制造错误；不在，
   * 才按**更低的优先级**（`priority` 越低越先渲染）补一次，这样即便还有一条僵尸条目
   * 也能盖住它。
   * @param panel - 被打开的那一行。
   * @returns 成功，或者一句能显示给人看的原因。
   */
  const openPanel = (panel: PanelRow): { readonly ok: boolean; readonly message?: string } => {
    const select = (): boolean => {
      try {
        ctx.layout.selectPanel(panel.id as Parameters<typeof ctx.layout.selectPanel>[0])
        return true
      } catch {
        return false
      }
    }
    if (select()) return { ok: true }
    const descriptor = registry.get(panel.id)?.descriptor
    if (descriptor === undefined) {
      return { ok: false, message: `「${panel.title}」没有注册到 main 槽，工作台手里也没有它的渲染器` }
    }
    const slots = ctx.slots as unknown as {
      entries?: (name: string) => readonly { options?: { key?: string } }[]
    }
    const present = (slots.entries?.('main') ?? [])
      .some(entry => entry.options?.key === panel.id)
    if (present) {
      return { ok: false, message: `「${panel.title}」在 main 槽里，但布局不肯显示它（selectPanel 被拒）` }
    }
    try {
      ctx.slots.register(
        { name: 'main', key: panel.id, locale: NS, priority: -1 } as never,
        descriptor.render as never,
      )
    } catch (error: unknown) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    return select() ? { ok: true } : { ok: false, message: `补注册「${panel.title}」之后仍然打不开` }
  }

  /**
   * 切到一个视图。
   *
   * 四个视图住在 `main:workbench` 里，切换只是改自己记着的那个值；**聚焦**是第二个
   * main panel，所以那一次切换是 `selectPanel`——它会抛，抛了就把原因交回去显示，
   * 而不是把异常吞掉（§4.1 里那两条实现注意）。
   * @param seat - 发起这次切换的页面。
   * @param view - 目标视图。
   * @returns 成功，或者一句能显示给人看的原因。
   */
  const navigate = (seat: WorkbenchSeat, view: WorkbenchView): { readonly ok: boolean; readonly message?: string } => {
    const target = view === 'focus' ? WORKBENCH_FOCUS_PANEL_ID : WORKBENCH_PANEL_ID
    if (target !== seat) {
      try {
        ctx.layout.selectPanel(target as Parameters<typeof ctx.layout.selectPanel>[0])
      } catch (error: unknown) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) }
      }
    }
    // 切换之后再记：丢进 prefs 的必须是真正到得了的那个视图。
    link.setView(view)
    return { ok: true }
  }

  /**
   * 一个页面的注入面。两个 main panel 共用同一份：状态条、通知、面板目录都不该
   * 因为换了一页而换一套数据。
   * @param seat - 这个页面自己是谁。
   * @returns 槽位要传给组件的 props。
   */
  const seatProps = (seat: WorkbenchSeat): WorkbenchShellProps => ({
    t,
    useRows,
    useNotices,
    useRuns,
    awaiting: () => link.getSnapshot()?.awaiting ?? 0,
    running: () => link.getSnapshot()?.running ?? [],
    log: () => link.getSnapshot()?.log ?? [],
    layout: () => link.layoutPreference(),
    useView,
    navigate: (view: WorkbenchView) => navigate(seat, view),
    open: openPanel,
    togglePin: (panel: PanelRow) => link.setPinned(panel.id, !panel.pinned),
    setLayout: (layout: WorkbenchLayout) => link.setLayout(layout),
    clearNotices: () => {
      liveNotices = []
      void link.clearNotices()
    },
    actOnItem: (id: string, actionId: string) => link.actOnItem({ op: 'act', id, actionId }),
    dismissItem: (id: string) => link.actOnItem({ op: 'dismiss', id }),
    actOnRun: (id: string, op: RunOp) => link.runAction({ id, op }),
    markSeen: (id: string) => link.markSeen(id),
    markAllSeen: () => link.markAllSeen(),
    openNotice,
    liveNotices: () => liveNotices,
    canOpenSession,
    openSession,
    workbench: workbenchFace,
    board: boardFace,
    triage,
  })

  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: WORKBENCH_PANEL_ID,
    locale: NS,
    inject: () => seatProps('workbench'),
  }, withPanelBoundary(WorkbenchShell))), 'workbench: workbench page')

  // 聚焦页是**第二个** main panel（决策 Q1）：导航点「聚焦」时是真正的页面切换，
  // 两个页面各自持自己的内容。
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: WORKBENCH_FOCUS_PANEL_ID,
    locale: NS,
    inject: () => seatProps('workbench-focus'),
  }, withPanelBoundary(FocusShell))), 'workbench: focus page')

  // 内置能力目录页：与外部插件注册的面板走同一个 `main` 槽与同一份描述符表，只是它不需要
  // 侧栏行——从首页卡片进入。`priority` 取负数是为了盖住 HMR 留下的同键僵尸条目。
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: ABILITIES_PANEL_ID,
    locale: ABILITIES_NS,
    priority: -50,
  }, AbilitiesPanel as never)), 'workbench: abilities page')

  ctx.effect(() => registry.register({
    id: ABILITIES_PANEL_ID,
    title: () => at('panel'),
    description: () => at('description'),
    keywords: () => [at('panel'), 'abilities', 'capability', 'capabilities', 'catalog', 'tools', 'services'],
    order: 30,
    render: AbilitiesPanel as unknown as WorkbenchPanelDescriptor['render'],
    icon: createElement(IconSparkleRegular, { size: 16 }),
  }), 'workbench: abilities panel')

  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: WORKBENCH_PANEL_ID,
    order: 0,
    locale: NS,
    label: () => t('panel'),
  }, WorkbenchIcon)), 'workbench: sidebar row')

  ctx.effect(() => ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: SETTINGS_ROW_ID,
    order: 60,
    inject: () => ({
      t,
      useChannels: () => link.getSnapshot()?.availableChannels ?? [],
      saveChannels: (channels: readonly string[]) => link.saveChannels(channels),
      useDesktopBlocked: () => desktopBlockedReason(),
    }),
  }, WorkbenchSettingsRow)), 'workbench: notification settings row')
}

/**
 * Whether two row lists are the same list.
 * @param left - the previous rows.
 * @param right - the candidate rows.
 * @returns true when every row matches field for field, in order.
 */
function sameRows(left: readonly PanelRow[], right: readonly PanelRow[]): boolean {
  if (left.length !== right.length) return false
  return left.every((row, index) => {
    const other = right[index]
    return other !== undefined
      && row.id === other.id
      && row.title === other.title
      && row.description === other.description
      && row.order === other.order
      && row.pinned === other.pinned
      && row.icon === other.icon
  })
}
