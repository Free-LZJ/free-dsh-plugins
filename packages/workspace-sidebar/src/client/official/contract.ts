/**
 * The slice of the shipped ui-workspace contract this fork needs: the browser
 * props (shell owner share + viewing store + injected actions + locale seat)
 * and the owner shares of the seats it declares.
 *
 * Kept narrow on purpose: the row action entries, the Session menu, the toast
 * overlay and the shortcut registrations stay with the shipped plugin, which
 * keeps running at slot priority 0 underneath this entry. Only the
 * `sidebar.workspaces` component itself is forked.
 *
 * @module @free-lzj/dsh-workspace-sidebar/client/official/contract
 */

import type { ContextMenuTarget } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type {
  HostObservable, PropsHooks, PropsLocale, PropsRenderFactories, PropsRenderSlots, PropsRuntime, PropsStore,
} from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: pull the shell owner share (wide / expandSidebar / section scroller).
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
// Type-only: load the shipped slot declarations (the 'sidebar.workspaces' family
// and the factory seats the browser renders). Without this import the slot and
// factory maps stay empty and every slot id degrades to `never`.
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { SessionSearchResultItem } from '@deepseek-ai/dsh-api-session-controller/client'
import type { RemoteHostFacts } from '@deepseek-ai/dsh-api-remotes/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { HiddenSnapshot } from '../visibility.ts'
import type { SessionId } from './tree.ts'
import type { ShortcutCatalogEntry } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { createWorkspaceViewStore } from './stores.ts'

/** One request for the Workspace rename or delete dialog. */
export type WorkspaceActionRequest = {
  readonly action: 'rename' | 'delete'
  readonly workspaceId: WorkspaceId
  readonly displayTitle: string
  readonly storedTitle: string
}

/**
 * Owner share of the directory-flow hole: the conversation between the trigger
 * surface and the picking interaction. The occupant reads `open` and reports
 * exactly one outcome per open.
 */
export interface DirectoryFlowOwnerProps {
  /** True while a picking interaction is requested; false withdraws it. */
  open: boolean
  /** True while the owner adopts a picked path (`createWorkspace` in flight). */
  busy: boolean
  /** The operator picked a directory (absolute host path); the owner adopts it. */
  onPicked: (path: string) => void
  /** The operator dismissed the interaction; the owner closes the flow. */
  onCancel: () => void
  /** The interaction itself failed; the owner shows its error surface. */
  onError: (message: string) => void
}

/** Owner share of one Session row action occurrence. */
export interface SessionRowOwnerProps {
  /** Session the row shows. */
  sessionId: SessionId
  /** Row display title: persisted title, or empty when the Session has none. */
  displayTitle: string
}

/** Owner share of the leading/trailing Session-row seats. */
export interface SessionRowScheduleOwnerProps {
  /** Session this row shows; the occupant addresses its own data by this id. */
  readonly sessionId: SessionId
}

/** Owner share of the trailing icon list; rendering does not bind the Session. */
export interface SessionRowTrailingOwnerProps {
  /** Session this row shows. */
  readonly sessionId: SessionId
}

/**
 * Transient opening requests the browser consumes: the search focus request,
 * the add-workspace popover, the directory-flow busy flag and the rename
 * request. The shortcut registrations that drive these stay with the shipped
 * plugin; this fork owns only the state itself.
 */
export interface WorkspaceShortcutState {
  readonly searchRequest: number
  readonly addRequested: boolean
  readonly directoryBusy: boolean
  readonly renameTarget: { readonly sessionId: string; readonly currentTitle: string } | null
}

/** Options an explicit New Session request carries. */
export interface StartSessionOptions {
  /** Keep the current draft instead of clearing it before the new Session. */
  readonly clearPreviousDraft?: boolean
}

/** The browser's declared viewing store handle. */
export type WorkspaceViewStoreHandle = ReturnType<typeof createWorkspaceViewStore>

/**
 * Browser-private injected share (arrives via the register inject factory).
 * Data reads use the global framework hooks; these are the Host actions the
 * browsing region drives.
 */
export type WorkspaceBrowserInjected = {
  /** Dismiss the settled Workspace dialog. */
  settleWorkspaceAction: () => void
  hooks: {
    /** True while this surface's directory-flow hole is occupied. */
    directoryFlow: HostObservable<boolean>
    workspaceActionRequest: HostObservable<WorkspaceActionRequest | null>
    contextMenuTarget: HostObservable<ContextMenuTarget | null>
    /** Fixed Host facts, reached through a hook rather than injected as values. */
    hostInfo: HostObservable<RemoteHostFacts>
    workspaceShortcuts: HostObservable<WorkspaceShortcutState>
    shortcuts: HostObservable<readonly ShortcutCatalogEntry[]>
    /**
     * Sessions and Workspaces the workbench asked the sidebar to keep out of
     * the list.
     */
    hiddenSets: HostObservable<HiddenSnapshot>
    /** Session ids dsh-sidenote recorded as side chats; the browser owns the switch. */
    sideChats: HostObservable<ReadonlySet<string>>
    /** Whether dsh-sidenote's client half is loaded (it publishes no service to ask). */
    hasSideChats: HostObservable<boolean>
  }
  /** Request the browser search and focus its input. */
  requestSearch: () => void
  /** Request the existing directory picker. */
  requestAddWorkspace: () => void
  /** Consume the directory-picker opening request. */
  closeAddWorkspace: () => void
  /** Publish directory interaction occupancy for command availability. */
  setDirectoryBusy: (busy: boolean) => void
  /** Create a fresh Session, or preserve a reusable blank with explicit draft options. */
  startSession: (workspaceId?: WorkspaceId, options?: StartSessionOptions) => void
  /** Open a real Session. */
  open: (sessionId: SessionId) => void
  /** Search current visible conversation messages. */
  searchSessions: (
    query: string,
    signal: AbortSignal,
  ) => Promise<{ items: readonly SessionSearchResultItem[]; hasMore: boolean }>
  /** Maximum number of merged rows rendered for one search. */
  searchResultLimit: number
  /** Open the Session rename dialog (a row title double-click). */
  requestSessionRename: (sessionId: SessionId, currentTitle: string) => void
  /** Tell the user an archived row cannot be opened (a click on it). */
  notifyArchivedNotOpenable: () => void
  /** Rename a Host Workspace (rejects on name conflict; resolves on durability). */
  renameWorkspace: (workspaceId: WorkspaceId, title: string) => Promise<void>
  /** Delete only a Host Workspace registration; directory and Session logs remain. */
  deleteWorkspace: (workspaceId: WorkspaceId) => Promise<void>
  /** Reorder a Workspace in the durable registry display order. Omitted anchor appends. */
  insertWorkspaceBefore: (workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId) => Promise<void>
  /** Remove a Session from the registry-global archived set. */
  unarchiveSession: (sessionId: SessionId) => Promise<void>
  /** Adopt a picked host directory as a real Workspace before targeting a Session. */
  createWorkspace: (input: { path: string }) => Promise<WorkspaceView>
}

/** Full browser props: shell owner share + viewing store + injected actions + the locale seat. */
export type WorkspaceBrowserProps =
  PropsRuntime<'sidebar.workspaces'>
  & PropsRenderFactories
  & PropsRenderSlots<
    | 'sidebar.workspaces.directoryFlow'
    | 'sidebar.workspaces.session.row.action'
    | 'sidebar.session.row.trailing'
    | 'sidebar.session.row.leading'
    | 'sidebar.session.row.hover'
  >
  & PropsStore<WorkspaceViewStoreHandle>
  & Omit<WorkspaceBrowserInjected, 'hooks'>
  & PropsHooks<WorkspaceBrowserInjected['hooks']>
  & PropsLocale<'workspace-sidebar'>
