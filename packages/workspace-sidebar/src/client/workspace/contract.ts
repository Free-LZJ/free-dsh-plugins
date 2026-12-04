/**
 * The DSH workspace-browser API this package consumes, plus the narrow owner
 * shares and plugin-only hooks its own browser renders.
 *
 * DSH still owns the row actions, Session menu, toast overlay, shortcuts, and
 * their request state. This package owns only the `sidebar.workspaces` component
 * and binds its additions through the injected hooks below.
 *
 * @module @free-lzj/dsh-workspace-sidebar/client/workspace/contract
 */

import type {
  HostObservable, PropsHooks, PropsLocale, PropsRenderFactories, PropsRenderSlots, PropsRuntime, PropsStore,
} from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: pull the shell owner share (wide / expandSidebar / section scroller).
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
// Type-only: load DSH's slot declarations (the 'sidebar.workspaces' family and
// the factory seats the browser renders). Without this import the slot and
// factory maps stay empty and every slot id degrades to `never`.
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { WorkspaceBrowserInjected as DshWorkspaceBrowserInjected } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { HiddenSnapshot } from '../visibility.ts'
import type { SessionId } from './tree.ts'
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
 * request. DSH owns this state and its shortcut registrations; this browser
 * reads the same source through DSH's injected hooks.
 */
export interface WorkspaceShortcutState {
  readonly searchRequest: number
  readonly addRequested: boolean
  readonly directoryBusy: boolean
  readonly renameTarget: { readonly sessionId: string; readonly currentTitle: string } | null
}

/** The browser's declared viewing store handle. */
export type WorkspaceViewStoreHandle = ReturnType<typeof createWorkspaceViewStore>

/**
 * Browser-private injected share (arrives via the register inject factory).
 * Data reads use the global framework hooks; these are the Host actions the
 * browsing region drives.
 */
type DshBrowserHooks = Omit<DshWorkspaceBrowserInjected['hooks'], 'workspaceActionRequest'>

export type WorkspaceBrowserInjected = Omit<DshWorkspaceBrowserInjected, 'hooks'> & {
  hooks: DshBrowserHooks & {
    workspaceActionRequest: HostObservable<WorkspaceActionRequest | null>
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
