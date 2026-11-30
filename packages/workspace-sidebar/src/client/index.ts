/**
 * Browser half: replaces the shipped session-browsing region with a fork of
 * the shipped component (DeepSeek Harness 0.2.2-rc.5, `src/client` of
 * `@deepseek-ai/dsh-client-ui-workspace`), extended with this plugin's own
 * features.
 *
 * The registration sits at `SIDEBAR_PRIORITY` (`-1`), which shadows the shipped
 * entry (rank `0`) while mounted and falls back to it on unmount — the slot
 * contract's documented takeover path, no core patch and no disabled package.
 *
 * What stays with the shipped plugin (it keeps running at rank 0 underneath):
 * the Session row action entries (pin / archive), the Session context menu,
 * the rename / stop-and-archive / row-toast overlays and the workspace
 * shortcuts. This fork consumes those through `renderSlot`,
 * `renderFactorySlot` and `useContextMenu`, so they act exactly as shipped.
 * What this half owns: the browsing region itself, its viewing store, its
 * Host actions, and the additions listed in the package README.
 *
 * @module @free-lzj/dsh-workspace-sidebar/client
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-shortcuts/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { UiWorkspace } from '@deepseek-ai/dsh-client-ui-workspace/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ContextMenuTarget } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { RemoteHostFacts } from '@deepseek-ai/dsh-api-remotes/client'
import type { ShortcutCatalogEntry } from '@deepseek-ai/dsh-client-shortcuts/client'
import { NS, SIDEBAR_PRIORITY } from '../protocol.ts'
import { WorkspaceBrowser } from './official/WorkspaceBrowser.tsx'
import { createWorkspaceViewStore } from './official/stores.ts'
import type {
  WorkspaceActionRequest, WorkspaceBrowserInjected, WorkspaceShortcutState,
} from './official/contract.ts'
import { cssText as browserCssText } from './official/WorkspaceBrowser.module.css.ts'
import { cssText as rowsCssText } from './official/Rows.module.css.ts'
import { cssText as pickerCssText } from './official/WorkspacePickFlow.module.css.ts'
import { en, zh, type SidebarKey } from './locales.ts'
import { hasSidenote, SideChatSource } from './side-chat.ts'
import { planTitleRequests, TITLE_FETCH_LIMIT } from './titles.ts'
import { WorkbenchHiddenSource } from './visibility.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Sidebar browsing-region copy. */
    'workspace-sidebar': SidebarKey
  }
}

/** What the workspace service's open action accepts. */
type OpenTarget = Parameters<UiWorkspace['openSession']>[0]

/** What the workspace service's start action accepts. */
type StartTarget = Parameters<UiWorkspace['startSession']>[0]

/** What the workspace service's archive actions accept. */
type ArchiveTarget = Parameters<UiWorkspace['archiveSession']>[0]

/** What the workspace service's navigation actions accept. */
type WorkspaceTarget = Parameters<UiWorkspace['openWorkspace']>[0]

/** Options a new Session request may carry. */
type StartOptions = Parameters<UiWorkspace['startSession']>[1]

/**
 * Hand a runtime string to a service whose copy of the contract is branded.
 *
 * The sidebar reads ids from the framework-global hooks (one copy of the
 * contracts in the pnpm store) and the workspace service answers to another
 * copy; both brands are the same string at runtime, so the conversion happens
 * here, once, at the boundary that knows why.
 * @param value - the plain id from a rendered row.
 * @returns the same id, as the service's own brand.
 */
function asOpenTarget(value: string): OpenTarget {
  return value as OpenTarget
}

/**
 * See {@link asOpenTarget}.
 * @param value - the plain workspace id from a rendered group.
 * @returns the same id, as the service's own brand.
 */
function asStartTarget(value: string): StartTarget {
  return value as StartTarget
}

/**
 * See {@link asOpenTarget}.
 * @param value - the plain session id from a rendered row.
 * @returns the same id, as the service's own brand.
 */
function asArchiveTarget(value: string): ArchiveTarget {
  return value as ArchiveTarget
}

/**
 * See {@link asOpenTarget}.
 * @param value - the plain workspace id from a rendered group.
 * @returns the same id, as the workspace service's own brand.
 */
function asWorkspaceTarget(value: string): WorkspaceTarget {
  return value as WorkspaceTarget
}

/**
 * Describe a failed service call without leaking payloads.
 * @param error - whatever the service rejected with.
 * @returns a one-line message.
 */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** A Host observable over a constant: the documented no-provider default. */
function constant<T>(value: T): HostObservable<T> {
  return { getSnapshot: () => value, subscribe: () => () => {} }
}

/** Services this half needs before it can mount. */
export const inject = ['slots', 'locale', 'contextMenus', 'shortcuts', 'remote', 'sessions', 'workspaces', 'layout']

/**
 * Mount the browsing region.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'workspace-sidebar: dictionaries')
  ctx.effect(() => installForkStyles([browserCssText, rowsCssText, pickerCssText].join('\n')), 'workspace-sidebar: forked styles')

  const hidden = new WorkbenchHiddenSource()
  ctx.effect(() => () => hidden.dispose(), 'workspace-sidebar: hidden sets')

  // Side chats stay out of the shipped browser because dsh-sidenote rewrites the
  // shipped component. This component renders itself, so it reads the same
  // record back and offers the matching switch in the presentation menu.
  const sideChats = new SideChatSource()
  ctx.effect(() => () => sideChats.dispose(), 'workspace-sidebar: side chats')

  // The workbench's exclusions and dsh-sidenote's side chats are two different
  // questions: the workbench hides unconditionally, while side chats are a
  // presentation switch the user owns ('hide' | 'show' | 'only'). The browser
  // takes them as separate hooks so it can offer that switch.
  const hiddenSets = hidden
  const sideChatIds: HostObservable<ReadonlySet<string>> = sideChats
  // dsh-sidenote registers its settings section unconditionally at load, which
  // is the only reliable presence probe (it publishes no service).
  const sideChatPresence: HostObservable<boolean> = {
    getSnapshot: () => hasSidenote(ctx.slots.entries('settings.section')),
    subscribe: listener => ctx.slots.subscribe('settings.section', listener),
  }

  // Sessions asked about for their title projection. The controller answers a
  // repeat request with an already-settled promise, so asking twice is wasted
  // work; the set also keeps the first mount from flooding the control channel.
  const titled = new Set<string>()

  /** The workspace controller, when this deployment registered it. */
  const workspaces = () => ctx.get('workspaces')

  // One viewing-store instance: the browser declares the handle and reads it
  // back through the renderer's bound `useStore` / `actions` seat.
  const viewHandle = createWorkspaceViewStore()
  const viewInstance = viewHandle.create()
  const viewStore: typeof viewHandle = { ...viewHandle, create: () => viewInstance }

  // Browser-owned transient requests: search focus, add popover, directory
  // busy, and the pending Session rename.
  const shortcutState = createSnapshotStore<WorkspaceShortcutState>({
    searchRequest: 0, addRequested: false, directoryBusy: false, renameTarget: null,
  })
  const shortcutControls = {
    state: shortcutState,
    search: (): void => { shortcutState.set({ ...shortcutState.getSnapshot(), searchRequest: shortcutState.getSnapshot().searchRequest + 1 }) },
    add: (): void => {
      shortcutState.set(shortcutState.getSnapshot().directoryBusy
        ? shortcutState.getSnapshot()
        : { ...shortcutState.getSnapshot(), addRequested: true })
    },
    closeAdd: (): void => { shortcutState.set({ ...shortcutState.getSnapshot(), addRequested: false }) },
    directoryBusy: (busy: boolean): void => { shortcutState.set({ ...shortcutState.getSnapshot(), directoryBusy: busy }) },
    rename: (sessionId: string, currentTitle: string): void => {
      shortcutState.set({ ...shortcutState.getSnapshot(), renameTarget: { sessionId, currentTitle } })
    },
  }

  const workspaceActionRequest = createSnapshotStore<WorkspaceActionRequest | null>(null)

  const contextMenuTarget: HostObservable<ContextMenuTarget | null> =
    ctx.get('contextMenus')?.active ?? constant<ContextMenuTarget | null>(null)

  // Stable per-surface occupancy sources (the renderer's hook cache keys by
  // source identity): true while the surface's directory-flow hole is filled.
  const directoryFlow: HostObservable<boolean> = {
    getSnapshot: () => ctx.slots.entries('sidebar.workspaces.directoryFlow').length > 0,
    subscribe: listener => ctx.slots.subscribe('sidebar.workspaces.directoryFlow', listener),
  }

  const hostInfo: HostObservable<RemoteHostFacts> = {
    getSnapshot: () => ctx.get('remote')?.$host ?? constant<RemoteHostFacts>({} as RemoteHostFacts).getSnapshot(),
    subscribe: listener => ctx.on('connection/reset', listener),
  }

  const shortcuts: HostObservable<readonly ShortcutCatalogEntry[]> =
    ctx.get('shortcuts')?.catalog ?? constant<readonly ShortcutCatalogEntry[]>([])

  const openSession = (sessionId: string): void => {
    ctx.get('uiWorkspace')?.openSession(asOpenTarget(sessionId))
  }

  const searchSessions: WorkspaceBrowserInjected['searchSessions'] = async (query, signal) => {
    const sessions = ctx.get('sessions')
    if (sessions === undefined) return { items: [], hasMore: false }
    const outcome = await sessions.search(query, signal)
    if (!outcome.ok) return { items: [], hasMore: false }
    return outcome.value as unknown as Awaited<ReturnType<WorkspaceBrowserInjected['searchSessions']>>
  }

  const browserInjected = (): WorkspaceBrowserInjected => ({
    settleWorkspaceAction: () => { workspaceActionRequest.set(null) },
    hooks: {
      directoryFlow,
      workspaceActionRequest,
      contextMenuTarget,
      hostInfo,
      workspaceShortcuts: shortcutControls.state,
      shortcuts,
      hiddenSets,
      sideChats: sideChatIds,
      hasSideChats: sideChatPresence,
    },
    startSession: (workspaceId, options) => {
      const service = ctx.get('uiWorkspace')
      if (service === undefined) return
      const target = workspaceId === undefined ? undefined : asStartTarget(workspaceId)
      service.startSession(target, options as StartOptions)
    },
    open: openSession,
    searchSessions,
    searchResultLimit: ctx.get('sessions')?.searchResultLimit ?? 20,
    requestSessionRename: (sessionId, currentTitle) => { shortcutControls.rename(sessionId, currentTitle) },
    notifyArchivedNotOpenable: () => { console.warn('archived session cannot be opened') },
    renameWorkspace: async (workspaceId, title) => {
      const service = workspaces()
      if (service === undefined) throw new Error('the workspace service is missing')
      await service.rename(workspaceId as Parameters<typeof service.rename>[0], title)
    },
    deleteWorkspace: async (workspaceId) => {
      const service = workspaces()
      if (service === undefined) throw new Error('the workspace service is missing')
      await service.delete(workspaceId as Parameters<typeof service.delete>[0])
    },
    insertWorkspaceBefore: async (workspaceId, beforeWorkspaceId) => {
      const service = workspaces()
      if (service === undefined) throw new Error('the workspace service is missing')
      await service.insertBefore(
        workspaceId as Parameters<typeof service.insertBefore>[0],
        beforeWorkspaceId === undefined
          ? undefined
          : beforeWorkspaceId as Parameters<typeof service.insertBefore>[1],
      )
    },
    unarchiveSession: async (sessionId) => {
      await ctx.get('uiWorkspace')?.unarchiveSession(asArchiveTarget(sessionId))
    },
    createWorkspace: async input => {
      const service = workspaces()
      if (service === undefined) throw new Error('the workspace service is missing')
      return await service.create({ path: input.path }) as never
    },
    requestSearch: shortcutControls.search,
    requestAddWorkspace: shortcutControls.add,
    closeAddWorkspace: shortcutControls.closeAdd,
    setDirectoryBusy: shortcutControls.directoryBusy,
  })

  // The shipped entry (rank 0, shadowed underneath) already declares this
  // surface's child slots, and the registry rejects a second declaration for
  // the same keys ("slot ... is already declared"). The fork still needs the
  // per-entry child table — it is renderSlot's authorization source — so it
  // copies the shipped table onto its own ledger entry right after
  // registration, before the first render.
  const shippedChildren = {
    'sidebar.workspaces.directoryFlow': { kind: 'single', scope: 'root' },
    'sidebar.workspaces.session.row.action': { kind: 'list', scope: 'root' },
    'sidebar.session.row.leading': { kind: 'list', scope: 'root', inline: true },
    'sidebar.session.row.trailing': { kind: 'list', scope: 'root', inline: true },
    'sidebar.session.row.hover': { kind: 'list', scope: 'root' },
  } as const

  ctx.effect(() => ctx.slots.inject('sidebar.workspaces', () => {
    const dispose = ctx.slots.register({
      name: 'sidebar.workspaces',
      priority: SIDEBAR_PRIORITY,
      locale: NS,
      store: viewStore,
      inject: browserInjected,
    } as never, WorkspaceBrowser as never)
    for (const entry of ctx.slots.entries('sidebar.workspaces')) {
      if (entry.component !== WorkspaceBrowser) continue
      ;(entry as unknown as { children?: unknown }).children = shippedChildren
      break
    }
    return dispose
  }), 'workspace-sidebar: browsing region')

  // Keep the unused seams referenced: the plugin still offers its visibility,
  // side-chat and title-projection services to the forked browser as those
  // additions are wired in (see the package README).
  void titled
  void planTitleRequests
  void TITLE_FETCH_LIMIT
  void describe
  void asOpenTarget
  void asWorkspaceTarget
  void openSession
  void viewInstance
  void browserInjected
}

/**
 * Install the forked stylesheet once per document.
 * @param cssText - the forked CSS Modules, concatenated.
 * @returns the disposer (idempotent, but only the first installer wins).
 */
function installForkStyles(cssText: string): () => void {
  if (typeof document === 'undefined') return () => {}
  const id = 'dsh-workspace-sidebar-fork'
  const existing = document.querySelector<HTMLStyleElement>(`style[data-plugin-css="${id}"]`)
  if (existing !== null) return () => {}
  const style = document.createElement('style')
  style.dataset.pluginCss = id
  style.textContent = cssText
  document.head.append(style)
  return () => { style.remove() }
}
