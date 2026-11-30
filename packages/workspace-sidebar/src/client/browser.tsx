/**
 * The sidebar's browsing region, rendered by this plugin instead of the
 * shipped one.
 *
 * Why this exists: the shipped browser derives its rows from framework-global
 * hooks and exposes no filter seat, so a plugin cannot ask it to leave a
 * session out. Registering the same slot at a lower priority shadows it
 * (`ui-slots` shadowing rank), and this component is that shadow while the
 * plugin is mounted — unmount and the shipped browser returns untouched.
 *
 * What it keeps: the browsing contract a daily sidebar needs — one group per
 * workspace plus Ungrouped, per-group collapse that survives reloads, search,
 * a new-session affordance per group, and a row menu. What it drops on purpose:
 * drag reordering, the watermark "show more" rows, hover cards and the
 * workspace directory flow; those can land later without changing the shape.
 *
 * @module @free-lzj/dsh-workspace-sidebar/client/browser
 */

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { DragEvent, ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { Button, HoverCard, IconArchiveOutlineRegular, IconBranchOutlineRegular, IconChevronDownOutlineRegular, IconChevronsUpDownOutlineRegular, IconClockOutlineRegular, IconCloseOutlineRegular, IconEllipsisOutlineRegular, IconFlatListOutlineRegular, IconFolderCloseRegular, IconNewChatOutlineRegular, IconPinFillRegular, IconPlusOutlineRegular, IconSearchOutlineRegular, IconSlidersTwoOutlineRegular, IconWorkspaceTreeOutlineRegular, Input, Menu, Modal, SegmentedControl, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import { CLS } from './styles.ts'
import type { SidebarKey } from './locales.ts'
import { isUnread, markSeen, observeRead, parseRead, pruneRead, READ_KEY, serializeRead } from './read-state.ts'
import type { ReadSnapshot, ReadState } from './read-state.ts'
import type { WorkbenchHiddenSource, HiddenSnapshot } from './visibility.ts'
import type { SideChatSource } from './side-chat.ts'

// Type-only: these packages merge the framework-global hooks this component
// reads (`useSessions`, `useWorkspaces`) into the standard slot props.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'

/**
 * The state one framework-global selector hook carries.
 *
 * The hooks are generic over their own snapshot type, which belongs to whichever
 * copy of the contracts the shell linked; deriving it from the hook keeps this
 * file off any one copy (pnpm can link two, and their brands do not compare).
 */
type HookState<Hook> = Hook extends (selector: (state: infer State) => unknown) => unknown ? State : never

/** The sidebar's view of the session list, as the shell publishes it. */
type SessionListState = HookState<SidebarBrowserProps['useSessions']>

/** One session row's data. */
type SessionSummary = SessionListState['byId'][keyof SessionListState['byId']]

/** The sidebar's view of the workspace list, as the shell publishes it. */
type WorkspaceSnapshot = HookState<SidebarBrowserProps['useWorkspaces']>

/**
 * One session's UI status, as the shell publishes it.
 *
 * Typed structurally on purpose: the map's keys are the shell's branded
 * SessionIds and its values belong to whichever contracts copy the shell
 * linked, so this component reads only the two fields it needs and crosses the
 * brand once, in {@link statusOf}.
 */
interface HostSessionStatus {
  /** Latest known running state; absent until a baseline establishes it. */
  readonly running?: boolean | undefined
  /** Whether a completion happened outside the main view and is still unseen. */
  readonly completionUnread?: boolean | undefined
  /** Whether the running turn stopped to wait for the operator (approval, question). */
  readonly pendingInteraction?: boolean | undefined
}

/** Session id → UI status, as the shell's `useSessionStatus` publishes it. */
type SessionStatusMap = HookState<SidebarBrowserProps['useSessionStatus']>

/** What a shell without the status hook reports: nothing, so rows fall back. */
const EMPTY_STATUS: SessionStatusMap = new Map()

/**
 * Read one session's status out of the shell map.
 * @param statuses - the shell's status snapshot.
 * @param sessionId - plain session id.
 * @returns the status, or undefined when the shell has no record for the row.
 */
function statusOf(statuses: SessionStatusMap, sessionId: string): HostSessionStatus | undefined {
  return (statuses as unknown as ReadonlyMap<string, HostSessionStatus>).get(sessionId)
}

/**
 * Select the status snapshot out of its store.
 * @param state - the client status snapshot.
 * @returns the same snapshot.
 */
function selectStatuses(state: SessionStatusMap): SessionStatusMap {
  return state
}

/**
 * Identities cross this boundary as plain strings.
 *
 * The sidebar reads the framework-global `useSessions` / `useWorkspaces` hooks,
 * whose `SessionId` / `WorkspaceId` brands belong to whichever copy of the
 * contracts pnpm linked into this package; the workspace service holds the same
 * ids under another copy of the same contracts. Comparing the two brands is a
 * type error even though the runtime values are identical, so the component
 * hands over the string and the applying half narrows it once.
 */

/** Copy seat synthesized from the declared locale namespace. */
type Copy = (key: SidebarKey, vars?: Record<string, string | number>) => string

/** Outcome of one command the browsing region asked the shell to run. */
export interface ActionResult {
  /** Whether the shell accepted the command. */
  readonly ok: boolean
  /** Why it failed, when it did. */
  readonly message?: string
}

/** Actions the applying half injects into the browsing region. */
export interface BrowserInjected {
  /** The workbench-published exclusions, as a subscribable source. */
  hidden: WorkbenchHiddenSource
  /** The side chats dsh-sidenote hides from the shipped browser. */
  sideChats: SideChatSource
  /**
   * Whether dsh-sidenote is installed. Its menu group and its filtering only
   * mean something when it is; a deployment without it hides both.
   * @returns true while dsh-sidenote's client half is loaded.
   */
  hasSideChats?(): boolean
  /**
   * Open one session in the conversation panel.
   * @param sessionId - the session to open.
   */
  openSession(sessionId: string): void
  /**
   * Start (or reuse) a blank session in a workspace.
   * @param workspaceId - target workspace; omitted inherits the current one.
   */
  startSession(workspaceId?: string): void
  /**
   * Archive one session.
   * @param sessionId - the session to archive.
   */
  archiveSession(sessionId: string): void
  /**
   * Restore one archived session.
   * @param sessionId - the session to restore.
   */
  unarchiveSession(sessionId: string): void
  /**
   * Pin one session on the host.
   * @param sessionId - the session to pin.
   */
  pinSession(sessionId: string): void
  /**
   * Unpin one session on the host.
   * @param sessionId - the session to unpin.
   */
  unpinSession(sessionId: string): void
  /**
   * Open a workspace's blank session.
   * @param workspaceId - the workspace to open.
   */
  openWorkspace(workspaceId: string): void
  /**
   * Rename a workspace.
   * @param workspaceId - the workspace to rename.
   * @param title - the new title.
   */
  renameWorkspace(workspaceId: string, title: string): Promise<ActionResult>
  /**
   * Delete a workspace registration (sessions and files stay).
   * @param workspaceId - the workspace to delete.
   */
  deleteWorkspace(workspaceId: string): Promise<ActionResult>
  /**
   * Move a workspace in the host order.
   * @param workspaceId - the workspace to move.
   * @param beforeWorkspaceId - anchor workspace; omitted appends.
   */
  insertWorkspaceBefore(workspaceId: string, beforeWorkspaceId?: string): Promise<ActionResult>
  /**
   * Pick a directory and register it as a workspace.
   */
  createWorkspace(): Promise<ActionResult>
  /**
   * Move one session within a workspace account.
   * @param workspaceId - owning workspace.
   * @param sessionId - the session to move.
   * @param beforeSessionId - anchor session; omitted appends.
   */
  insertSessionBefore(workspaceId: string, sessionId: string, beforeSessionId?: string): Promise<ActionResult>
  /**
   * Create (or adopt) a workspace for one directory, picked inline.
   * @param path - absolute directory the operator picked.
   */
  createWorkspaceAt(path: string): Promise<ActionResult>
  /**
   * Search the host's full session history (titles and content).
   * @param query - what the user typed.
   * @returns the matching sessions, best first.
   */
  searchSessions?(query: string): Promise<SearchOutcome>
  /**
   * Whether a package occupies the inline directory-flow hole.
   *
   * The hole belongs to the shipped browser, so this sidebar can render the
   * occupant but not re-declare it. When nothing occupies it, "add workspace"
   * falls back to the host's own picker.
   */
  hasDirectoryFlow?(): boolean
  /**
   * Ask the host for these sessions' title projection, at most once each.
   *
   * The projection cells are read on demand, so a session the user never opened
   * keeps its cwd basename until something asks. Passing the visible ids here
   * is what makes an untouched row show its accepted title.
   * @param sessionIds - candidate ids, in display order.
   */
  ensureTitles?(sessionIds: readonly string[]): void
}

/** Props of the browsing region: the shell's runtime share, copy and actions. */
export type SidebarBrowserProps = PropsRuntime<'sidebar.workspaces'> & PropsLocale<'workspace-sidebar'> & BrowserInjected

/**
 * The shell's row-decoration and context-menu face, typed structurally.
 *
 * Both live on the slot runtime the shell passes in, but their names move
 * between harness releases (`sidebar.session.row.trailing` only exists from
 * 0.2.3 on) and their brands come from `@deepseek-ai/dsh-client-ui-context-menu`,
 * whose Cordis peer (`~4.1.0`) would link a second copy against this package's
 * `4.0.5` — the duplicate module problem the rest of this package avoids.
 * Rendering an undeclared seat returns nothing, so probing for one is safe.
 */
export interface ShellFace {
  /** Render a declared child seat, if the shell still declares it. */
  renderSlot?(name: string, props: Record<string, unknown>): ReactNode
  /** Bind a target to a row: the returned props open its menu on right-click. */
  useContextMenu?(): {
    getTriggerProps(target: { kind: 'session' | 'workspace'; value: unknown }): Record<string, unknown>
  }
}

/** A session row, already filtered and sorted. */
interface Row {
  readonly session: SessionSummary
  readonly archived: boolean
  readonly pinned: boolean
}

/** One rendered group: a workspace, or Ungrouped. */
interface Group {
  /** Workspace id, or `''` for Ungrouped. */
  readonly key: string
  /** The same id, as a plain string for the injected action. */
  readonly workspaceId?: string
  /** The workspace directory, used to nest groups into a tree. */
  readonly path?: string
  readonly title: string
  /** When the workspace was registered; absent on Ungrouped. */
  readonly createdAt?: string
  readonly rows: readonly Row[]
}

/** How the browser arranges rows. Mirrors the shipped browser's three modes. */
export type GroupBy = 'workspace' | 'workspace-tree' | 'flat'

/** Which archived sessions the browser lists. Mirrors the shipped browser. */
export type ArchivedFilter = 'default' | 'show' | 'only'

/**
 * Whether side chats (dsh-sidenote's forked conversations) show in the list.
 *
 * The shipped browser never lists them because dsh-sidenote rewrites the
 * shipped component; this sidebar renders its own component, so it reads the
 * same hiding record and offers the switch the archive filter already has.
 */
export type SideChatFilter = 'hide' | 'show' | 'only'

/**
 * The side-chat half of a filter: which set to consult and in which direction.
 *
 * `hide` drops the recorded ids, `only` keeps just those. `show` never reaches
 * here — the caller passes `undefined` so every row stays.
 */
export interface SideChatView {
  readonly mode: 'hide' | 'only'
  readonly ids: ReadonlySet<string>
}

/** How rows inside a group are ordered. Mirrors the shipped browser's two modes. */
export type OrderBy = 'manual' | 'updated'

/**
 * What one row's status dot says.
 *
 * `pending` is a live host signal rather than a reading state: the session's
 * turn is blocked on the operator (an approval or a question), so it outranks
 * the unread/completed pair but not `running`.
 *
 * `idle` is the row with nothing to report — a session this build has never
 * seen finish, or an archived one; it keeps the dot's 6px seat empty so titles
 * stay aligned.
 */
export type RowState = 'running' | 'pending' | 'unread' | 'completed' | 'blank' | 'idle'

/** The single-list status tabs; `all` is the unfiltered list. */
export type StatusTab = 'all' | 'running' | 'unread' | 'completed'

/** Display order of the status tabs. */
const STATUS_TABS: readonly StatusTab[] = ['all', 'running', 'unread', 'completed']

/** Locale key of each status tab's label. */
const TAB_LABEL: Record<StatusTab, SidebarKey> = {
  all: 'tabAll',
  running: 'tabRunning',
  unread: 'tabUnread',
  completed: 'tabCompleted',
}

/** The persisted presentation choices. */
interface ViewState {
  readonly groupBy: GroupBy
  readonly orderBy: OrderBy
  readonly archivedFilter: ArchivedFilter
  readonly sideChat: SideChatFilter
  /** Which status tab the single-list mode filters by. */
  readonly statusTab: StatusTab
}

/** localStorage key of the collapsed-group set. */
const COLLAPSED_KEY = 'dsh.workspace-sidebar.collapsed.v1'

/** localStorage key of the presentation choices. */
const VIEW_KEY = 'dsh.workspace-sidebar.view.v1'

/**
 * Defaults: grouped by workspace, manual order, archives and side chats hidden.
 *
 * Manual is the default because dropping a row is only visible in that mode —
 * `updated` re-sorts by recency and would silently undo the drop.
 */
const DEFAULT_VIEW: ViewState = { groupBy: 'workspace', orderBy: 'manual', archivedFilter: 'default', sideChat: 'hide', statusTab: 'all' }

/** Key of the synthetic single-list group (never a workspace id, which are uuids). */
const FLAT_KEY = 'flat'

/** Non-blank rows each group shows before the first "show more". */
const WATERMARK_BASE = 5

/** How many more rows one "show more" press reveals. */
const WATERMARK_STEP = 10

/** A workspace dialog the browser is currently showing. */
type DialogState =
  | { readonly kind: 'rename'; readonly group: Group }
  | { readonly kind: 'delete'; readonly group: Group }

/**
 * Render the browsing region.
 * @param props - shell runtime share, copy, and the injected actions.
 * @returns the sidebar body.
 */
export function SidebarBrowser(props: SidebarBrowserProps) {
  const copy = props.t as unknown as Copy
  const sessions = props.useSessions(selectSessions)
  const snapshot = props.useWorkspaces(selectWorkspaces)
  // A shell built before the status hook existed reports none; the rows then
  // fall back to the summary's own running flag and the durable watermarks.
  const useStatuses = props.useSessionStatus as typeof props.useSessionStatus | undefined
  const statuses = useStatuses === undefined ? EMPTY_STATUS : useStatuses(selectStatuses)
  const [storedRead] = useState(readReadState)
  const [read, setRead] = useState<ReadState>(storedRead.state)
  const readWritable = storedRead.writable
  const states = useMemo(() => rowStates(sessions, statuses, read), [sessions, statuses, read])
  const hidden = useSyncExternalStore(props.hidden.subscribe, props.hidden.getSnapshot)
  const sideChats = useSyncExternalStore(props.sideChats.subscribe, props.sideChats.getSnapshot)
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(readCollapsed)
  const [view, setView] = useState<ViewState>(readView)
  // Per-group reveal marks: an absent key means the base watermark. Search
  // ignores them (a hit must never stay folded away).
  const [watermarks, setWatermarks] = useState<Readonly<Record<string, number>>>({})
  const [dialog, setDialog] = useState<DialogState | null>(null)
  const [allOpen, setAllOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [drag, setDrag] = useState<DragState | undefined>(undefined)
  const [dropKey, setDropKey] = useState<string | undefined>(undefined)
  // The tree drop line belongs to a row, not to the row under the pointer:
  // an entry dropped across the folder/leaf boundary snaps to that boundary.
  const [groupDrop, setGroupDrop] = useState<DropSlot | undefined>(undefined)
  const [remote, setRemote] = useState<RemoteSearch | undefined>(undefined)
  const [flow, setFlow] = useState(false)
  const [flowBusy, setFlowBusy] = useState(false)
  const now = useMinute()

  // Record every session this build sees for the first time, then keep the
  // record bounded. A session that appears after the page loaded must not read
  // as unread just because it is new, and a completion that landed while the
  // operator was elsewhere must keep its unread mark across a Host restart.
  useEffect(() => {
    const live = new Set(sessions.ids.map((id) => String(id)))
    setRead((current) => {
      const entries = sessions.ids.flatMap((id) => {
        const session = sessions.byId[id]
        if (session === undefined) return []
        const sessionId = String(session.id)
        return [{
          sessionId,
          updatedAt: session.updatedAt ?? 0,
          unread: statusOf(statuses, sessionId)?.completionUnread === true,
        }]
      })
      return pruneRead(observeRead(current, entries), live)
    })
  }, [sessions, statuses])

  // Persist every advance; a document written by a newer build stays untouched.
  useEffect(() => {
    if (readWritable) writeReadState(read)
  }, [read, readWritable])

  // The row the main view sits on is the one being read. Its watermark only
  // advances while the page is genuinely in front: a background tab must not
  // mark conversations read on the operator's behalf.
  const viewing = useMemo(() => {
    for (const id of sessions.ids) {
      const session = sessions.byId[id]
      if (session !== undefined && (session.retainedBy.mainView ?? 0) > 0) return session
    }
    return undefined
  }, [sessions])

  useEffect(() => {
    if (viewing === undefined) return
    const sessionId = String(viewing.id)
    const updatedAt = viewing.updatedAt ?? 0
    const commit = (): void => {
      if (typeof document === 'undefined') return
      if (document.visibilityState !== 'visible' || !document.hasFocus()) return
      setRead((current) => markSeen(current, sessionId, updatedAt))
    }
    commit()
    const timer = setInterval(commit, 1_000)
    document.addEventListener('visibilitychange', commit)
    window.addEventListener('focus', commit)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', commit)
      window.removeEventListener('focus', commit)
    }
  }, [viewing])

  /** Surface one failure in the footer strip. */
  function showNotice(message: string | undefined): void {
    setNotice(message ?? copy('actionFailed'))
  }

  /**
   * Apply one presentation choice and persist it.
   * @param patch - the choices that changed.
   */
  function updateView(patch: Partial<ViewState>): void {
    setView((current) => {
      const next = { ...current, ...patch }
      writeView(next)
      return next
    })
  }

  /**
   * Open one session, recording it as read first.
   *
   * The write is immediate: the row must flip to completed on the same click
   * that opens it, not on the next tick of the watermark poll.
   * @param sessionId - the session to open.
   */
  function openSession(sessionId: string): void {
    const session = Object.values(sessions.byId).find((row) => String(row.id) === sessionId)
    if (session !== undefined) setRead((current) => markSeen(current, sessionId, session.updatedAt ?? 0))
    props.openSession(sessionId)
  }

  /** Render one optional host slot; a missing or throwing seat is just empty. */
  function seat(name: string, slotProps: Record<string, unknown>): ReactNode {
    try {
      return (props as unknown as ShellFace).renderSlot?.(name, slotProps) ?? null
    } catch {
      return null
    }
  }

  // Backend search: debounced, and only while the shell offers it. The local
  // filter below stays the instant fallback, so a deployment without the RPC
  // still narrows rows as you type.
  const searchRemote = props.searchSessions
  useEffect(() => {
    const text = query.trim()
    if (text === '' || searchRemote === undefined) {
      setRemote(undefined)
      return
    }
    let live = true
    setRemote({ query: text, loading: true, hits: [], hasMore: false })
    const timer = setTimeout(() => {
      void searchRemote(text).then(
        (outcome) => {
          if (!live) return
          setRemote({ query: text, loading: false, hits: outcome.items, hasMore: outcome.hasMore })
        },
        () => { if (live) setRemote(undefined) },
      )
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, searchRemote])

  // Without dsh-sidenote there is nothing to hide and no switch worth showing:
  // a stale `only` in localStorage would otherwise blank the whole list.
  const sideChatsOn = props.hasSideChats?.() ?? true

  const baseGroups = useMemo(
    () => {
      const side = view.sideChat === 'show' || !sideChatsOn
        ? undefined
        : { mode: view.sideChat, ids: sideChats } satisfies SideChatView
      if (view.groupBy === 'flat') {
        const flat = buildFlat(sessions, snapshot, hidden, query, view.archivedFilter, side)
        // A search is an explicit "find this session" intent: it ignores the
        // status tab, so a hit can never hide behind the current filter.
        if (view.statusTab === 'all' || query.trim() !== '') return flat
        return flat.map((group) => ({
          ...group,
          rows: filterByStatus(group.rows, states, view.statusTab),
        }))
      }
      return buildGroups(sessions, snapshot, hidden, query, view.archivedFilter, side, view.orderBy)
    },
    [sessions, snapshot, hidden, sideChats, sideChatsOn, query, view.groupBy, view.orderBy, view.archivedFilter, view.sideChat, view.statusTab, states],
  )

  // A workspace whose directory sits inside another listed workspace becomes
  // that one's child, which is the shipped rule. Keyed by group key;
  // `undefined` marks a top-level group.
  const parents = useMemo(() => {
    if (view.groupBy === 'flat') return new Map<string, string | undefined>()
    const byPath = new Map<string, string>()
    for (const group of baseGroups) {
      if (group.path !== undefined) byPath.set(group.path, group.key)
    }
    const paths = [...byPath.keys()]
    return new Map<string, string | undefined>(baseGroups.map((group) => {
      const parent = group.path === undefined ? undefined : owningParentFolder(group.path, paths)
      return [group.key, parent === undefined ? undefined : byPath.get(parent)]
    }))
  }, [baseGroups, view.groupBy])

  // In tree mode children nest under their owner; in plain workspace mode the
  // recent-activity order is derived, so a worktree is pulled up beside the
  // repository it came from. Manual order is the host's own list — the one a
  // drop writes — and is shown exactly as stored, or the next render would
  // silently undo the drop.
  const groups = useMemo(
    () => arrangeGroups(baseGroups, parents, view),
    [baseGroups, parents, view],
  )

  // Roots plus a parent→children index, so the tree can fold whole subtrees.
  // Folders sort before leaf rows at every level (see groupTree).
  const tree = useMemo(() => groupTree(groups, parents), [groups, parents])

  // Ask for the title projection of the rows on screen. The controller answers
  // on demand only, so without this a row the user never opened never gets past
  // its cwd basename. The injected planner drops repeats and caps one pass.
  const titleKey = useMemo(
    () => groups.flatMap((group) => group.rows.map((row) => String(row.session.id))).join(','),
    [groups],
  )
  const ensureTitles = props.ensureTitles
  useEffect(() => {
    if (titleKey === '' || ensureTitles === undefined) return
    ensureTitles(titleKey.split(','))
  }, [titleKey, ensureTitles])

  const toggleGroup = useCallback((key: string) => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      writeCollapsed(next)
      return next
    })
  }, [])

  /**
   * Run one injected command and surface its failure.
   * @param task - the command the shell will run.
   */
  function run(task: Promise<ActionResult>): void {
    void task.then(
      (outcome) => { if (!outcome.ok) setNotice(outcome.message ?? copy('actionFailed')) },
      (error: unknown) => { setNotice(error instanceof Error ? error.message : String(error)) },
    )
  }

  const rows = groups.reduce((total, group) => total + group.rows.length, 0)
  const empty = rows === 0

  /**
   * Wire one session row for drag reordering inside and across accounts.
   * @param row - the row being rendered.
   * @param workspaceKey - its owning group (`''` for Ungrouped, which cannot host a drop).
   * @returns the drag binding.
   */
  function dragOf(row: Row, workspaceKey: string): RowDrag {
    const id = String(row.session.id)
    return {
      dragging: drag?.kind === 'session' && drag.id === id,
      dropping: dropKey === id,
      onStart: (event) => {
        const transfer = event.dataTransfer
        if (transfer !== null) {
          transfer.effectAllowed = 'move'
          transfer.setData('text/plain', id)
        }
        setDrag({ kind: 'session', id, workspaceKey })
      },
      onOver: (event) => {
        if (drag === undefined || drag.kind !== 'session' || drag.id === id) return
        event.preventDefault()
        if (dropKey !== id) setDropKey(id)
      },
      onDrop: (event) => {
        const current = drag
        if (current === undefined || current.kind !== 'session') return
        event.preventDefault()
        event.stopPropagation()
        setDrag(undefined)
        setDropKey(undefined)
        if (current.id === id) return
        const blocked = reorderBlocked(view)
        if (blocked !== undefined) {
          setNotice(copy(blocked))
          return
        }
        // A session belongs to the workspace its directory names, so the host
        // refuses to move it anywhere else; say why instead of letting the row
        // bounce back as a generic failure.
        if (workspaceKey === '' || workspaceKey !== current.workspaceKey) {
          setNotice(copy('moveAcrossWorkspace'))
          return
        }
        run(props.insertSessionBefore(workspaceKey, current.id, id))
      },
      onEnd: () => {
        setDrag(undefined)
        setDropKey(undefined)
      },
    }
  }

  return (
    <div className={CLS.root}>
      <div className={CLS.head}>
        <span className={CLS.title}>{copy('title')}</span>
        <span className={CLS.tools}>
          <ViewOptions
            view={view}
            copy={copy}
            hasSideChats={sideChatsOn}
            onChange={(next) => {
              setView(next)
              writeView(next)
            }}
          />
          <Tooltip label={copy('allWorkspaces')}>
            <Button
              variant="ghost"
              size="sm"
              className={CLS.iconButton}
              aria-label={copy('allWorkspaces')}
              onClick={() => setAllOpen(true)}
            >
              <IconWorkspaceTreeOutlineRegular size={14} />
            </Button>
          </Tooltip>
          <Tooltip label={copy('newWorkspace')}>
            <Button
              variant="ghost"
              size="sm"
              className={CLS.iconButton}
              aria-label={copy('newWorkspace')}
              onClick={() => {
                // A directory-picker package may occupy the inline flow hole;
                // use it when present, else fall back to the host's picker.
                if (props.hasDirectoryFlow?.() === true) {
                  setFlow(true)
                  return
                }
                run(props.createWorkspace())
              }}
            >
              <IconPlusOutlineRegular size={14} />
            </Button>
          </Tooltip>
          <Tooltip label={copy('search')}>
            <Button
              variant="ghost"
              size="sm"
              className={CLS.iconButton}
              aria-label={copy('search')}
              aria-expanded={searching}
              onClick={() => setSearching((open) => !open)}
            >
              <IconSearchOutlineRegular size={14} />
            </Button>
          </Tooltip>
          <Tooltip label={copy('newSession')}>
            <Button
              variant="ghost"
              size="sm"
              className={CLS.iconButton}
              aria-label={copy('newSession')}
              onClick={() => props.startSession()}
            >
              <IconNewChatOutlineRegular size={14} />
            </Button>
          </Tooltip>
        </span>
      </div>

      {searching ? (
        <div className={CLS.search}>
          <Input
            value={query}
            autoFocus
            placeholder={copy('searchPlaceholder')}
            aria-label={copy('searchPlaceholder')}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      ) : null}

      {/* The single list is the only mode with enough entries for a status
          filter to pay for its row; the workspace views keep their groups.
          A search owns the list while it is open, so the tabs step aside. */}
      {view.groupBy === 'flat' && !searching ? (
        <div className={CLS.tabs}>
          <SegmentedControl
            id="dshws-status"
            value={view.statusTab}
            label={copy('statusFilter')}
            className={CLS.tabsControl}
            options={STATUS_TABS.map((tab) => ({ value: tab, label: copy(TAB_LABEL[tab]) }))}
            onChange={(next) => updateView({ statusTab: next })}
          />
        </div>
      ) : null}

      {flow ? seat('sidebar.workspaces.directoryFlow', {
        open: true,
        busy: flowBusy,
        onPicked: (path: string) => {
          setFlowBusy(true)
          void props.createWorkspaceAt(path).then((outcome) => {
            setFlowBusy(false)
            setFlow(false)
            if (!outcome.ok) showNotice(outcome.message)
          })
        },
        onCancel: () => {
          setFlow(false)
        },
        onError: (message: string) => {
          setFlowBusy(false)
          setFlow(false)
          showNotice(message)
        },
      }) : null}

      <div className={CLS.scroll}>
        {remote === undefined ? null : remote.loading ? (
          <div className={CLS.skeleton} aria-hidden="true">
            <span className={CLS.skeletonRow} />
            <span className={CLS.skeletonRow} />
            <span className={CLS.skeletonRow} />
          </div>
        ) : remote.hits.length === 0 ? (
          <div className={CLS.searchEmpty}>
            <div>{copy('searchEmpty')}</div>
            <div>{copy('searchEmptyHint')}</div>
          </div>
        ) : (
          <div className={CLS.remoteGroup} role="list" aria-label={copy('search')}>
            {remote.hits.map(hit => (
              <button
                key={hit.sessionId}
                type="button"
                role="listitem"
                className={CLS.remoteRow}
                onClick={() => openSession(hit.sessionId)}
              >
                <span className={CLS.remoteSnippet}>{hit.snippet}</span>
              </button>
            ))}
            {remote.hasMore ? <div className={CLS.remoteMore}>{copy('searchMore')}</div> : null}
          </div>
        )}
        {empty && query !== '' && remote === undefined ? (
          <div className={CLS.searchEmpty}>
            <div>{copy('searchEmpty')}</div>
            <div>{copy('searchEmptyHint')}</div>
          </div>
        ) : null}
        {empty && query === '' ? (
          view.groupBy === 'flat' && view.statusTab !== 'all'
            ? (
              <>
                <div className={CLS.empty}>{copy('tabEmpty')}</div>
                <div className={CLS.emptyHint}>{copy('tabEmptyHint')}</div>
              </>
            )
            : (
              <>
                <div className={CLS.empty}>{copy('empty')}</div>
                <div className={CLS.emptyHint}>{copy('emptyHint')}</div>
              </>
            )
        ) : null}
        {/* Two shapes over the same rows: the tree nests descendants inside
            their owner, the flat list keeps `followParents`' order, where a
            worktree sits directly above the repository it was cut from. */}
        {remote === undefined
          ? view.groupBy === 'workspace-tree'
            ? tree.roots.map(group => renderGroup(group, 0))
            : groups.map(group => renderGroup(group, 0))
          : null}
      </div>

      {notice === null ? null : (
        <div className={CLS.notice} role="status">
          <span>{notice}</span>
          <Button variant="ghost" size="sm" className={CLS.noticeClose} aria-label={copy('dismiss')} onClick={() => setNotice(null)}>
            <IconCloseOutlineRegular size={12} />
          </Button>
        </div>
      )}

      <WorkspaceDialog
        dialog={dialog}
        copy={copy}
        onClose={() => setDialog(null)}
        onRename={(group, title) => {
          setDialog(null)
          run(props.renameWorkspace(group.workspaceId!, title))
        }}
        onDelete={(group) => {
          setDialog(null)
          run(props.deleteWorkspace(group.workspaceId!))
        }}
      />

      <Modal
        open={allOpen}
        onClose={() => setAllOpen(false)}
        title={copy('allWorkspaces')}
        closeLabel={copy('dismiss')}
        footer={<Button onClick={() => setAllOpen(false)}>{copy('dismiss')}</Button>}
      >
        <ul className={CLS.allList}>
          {groups.map(group => (
            <li key={group.key} className={CLS.allRow}>
              <button
                type="button"
                className={CLS.allOpen}
                onClick={() => {
                  setAllOpen(false)
                  if (group.workspaceId === undefined) {
                    if (group.rows[0] !== undefined) openSession(String(group.rows[0].session.id))
                  } else {
                    props.openWorkspace(group.workspaceId)
                  }
                }}
              >
                <span className={CLS.allTitle}>{group.key === '' ? copy('ungrouped') : group.title}</span>
                <span className={CLS.allCount}>{group.rows.length}</span>
              </button>
            </li>
          ))}
        </ul>
      </Modal>
    </div>
  )

  /**
   * Render one group and, in tree mode, its nested children.
   * @param group - the group to render.
   * @param depth - nesting depth, used for the indent.
   * @returns the section.
   */
  function renderGroup(group: Group, depth: number): ReactNode {
    const open = !collapsed.has(group.key)
    const label = group.key === ''
      ? copy('ungrouped')
      : group.key === FLAT_KEY
        ? copy('groupByFlat')
        : group.title
    const children = nestedChildren(view.groupBy, group.key, tree.children)
    // A hit must never stay folded away, so a query lifts the watermark.
    const mark = query.trim() === '' ? watermarks[group.key] ?? WATERMARK_BASE : group.rows.length
    const slice = watermarkRows(group.rows, mark)
    // A folded group still says what is inside it: a live pulse when something
    // runs, the unread dot when the only news is a finished turn.
    const runningInside = group.rows.some((row) => !row.archived && (states.get(String(row.session.id)) ?? 'idle') === 'running')
    const unreadInside = !runningInside && group.rows.some((row) => !row.archived && states.get(String(row.session.id)) === 'unread')
    return (
      <section
        className={CLS.group}
        key={group.key}
        aria-label={label}
        data-depth={depth}
        data-drop={groupDrop?.key === group.key ? groupDrop.half : undefined}
        onDragOver={group.workspaceId === undefined ? undefined : (event) => {
          if (drag === undefined || drag.kind !== 'workspace') return
          const rect = event.currentTarget.getBoundingClientRect()
          const half = event.clientY < rect.top + rect.height / 2 ? 'before' as const : 'after' as const
          const next = workspaceDrop(tree, parents, drag.workspaceKey, group.key, half)
          // A row that declines lets the event bubble to the ancestor that owns
          // the dragged row; only the row about to take the drop keeps it.
          if (next === undefined) return
          event.preventDefault()
          event.stopPropagation()
          setGroupDrop(current => (
            current !== undefined && current.key === next.slot.key && current.half === next.slot.half
              ? current
              : next.slot
          ))
        }}
        onDrop={group.workspaceId === undefined ? undefined : (event) => {
          if (drag === undefined || drag.kind !== 'workspace') return
          const rect = event.currentTarget.getBoundingClientRect()
          const half = event.clientY < rect.top + rect.height / 2 ? 'before' as const : 'after' as const
          const next = workspaceDrop(tree, parents, drag.workspaceKey, group.key, half)
          if (next === undefined) return
          event.preventDefault()
          event.stopPropagation()
          const current = drag
          setDrag(undefined)
          setGroupDrop(undefined)
          const blocked = reorderBlocked(view)
          if (blocked !== undefined) {
            setNotice(copy(blocked))
            return
          }
          run(props.insertWorkspaceBefore(current.id, next.anchor))
        }}
      >
        <div
          className={CLS.groupHead}
          data-dragging={drag?.kind === 'workspace' && drag.id === group.workspaceId ? 'true' : undefined}
          draggable={group.workspaceId !== undefined}
          onDragStart={group.workspaceId === undefined ? undefined : (event) => {
            const transfer = event.dataTransfer
            if (transfer !== null) {
              transfer.effectAllowed = 'move'
              transfer.setData('text/plain', group.workspaceId ?? '')
            }
            setDrag({ kind: 'workspace', id: group.workspaceId ?? '', workspaceKey: group.key })
          }}
          onDragEnd={() => {
            setDrag(undefined)
            setGroupDrop(undefined)
          }}
        >
          <button
            type="button"
            className={CLS.groupToggle}
            aria-expanded={open}
            title={group.path ?? label}
            onClick={() => toggleGroup(group.key)}
          >
            <span
              className={CLS.groupChevron}
              data-collapsed={!open}
              aria-hidden="true"
            >
              <IconChevronDownOutlineRegular size={12} />
            </span>
            {runningInside
              ? <span className={CLS.groupDot} data-kind="running" role="img" aria-label={copy('running')} />
              : unreadInside
                ? <span className={CLS.groupDot} data-kind="unread" role="img" aria-label={copy('unread')} />
                : null}
            <span className={CLS.groupTitle}>{label}</span>
            <span className={CLS.groupCount}>{group.rows.length}</span>
          </button>
          {group.workspaceId === undefined ? null : (
            <span className={CLS.groupActions}>
              <Tooltip label={copy('newSession')}>
                <Button
                  variant="ghost"
                  size="sm"
                  className={CLS.groupAdd}
                  aria-label={copy('newSession')}
                  onClick={() => props.startSession(group.workspaceId)}
                >
                  <IconPlusOutlineRegular size={12} />
                </Button>
              </Tooltip>
              <GroupMenu
                group={group}
                copy={copy}
                onRename={() => setDialog({ kind: 'rename', group })}
                onDelete={() => setDialog({ kind: 'delete', group })}
                onInsertBefore={() => run(props.insertWorkspaceBefore(group.workspaceId!, beforeOf(group)))}
                onOpen={() => props.openWorkspace(group.workspaceId!)}
                onNew={() => props.startSession(group.workspaceId)}
              />
            </span>
          )}
        </div>
        {open ? (
          <>
            {/* A worktree is cut from its repository and belongs right under
                it: nested before the owner's own rows, so the owner's long
                session list never buries it at the bottom of the group. */}
            {children.map(child => renderGroup(child, depth + 1))}
            <div className={CLS.rows}>
              {slice.rows.map((row) => (
                <SessionRow
                  key={row.session.id}
                  row={row}
                  copy={copy}
                  now={now}
                  actions={props}
                  shell={props as unknown as ShellFace}
                  state={states.get(String(row.session.id)) ?? 'idle'}
                  onOpen={openSession}
                  drag={dragOf(row, group.workspaceId ?? '')}
                />
              ))}
            </div>
            {slice.hidden > 0 ? (
              <button
                type="button"
                className={CLS.showMore}
                onClick={() => setWatermarks(current => ({
                  ...current,
                  [group.key]: mark + WATERMARK_STEP,
                }))}
              >
                {copy('showMore', { count: slice.hidden })}
              </button>
            ) : null}
          </>
        ) : null}
      </section>
    )
  }

  /**
   * The workspace that should follow this one in the host order.
   * @param group - the group being moved.
   * @returns the id of the workspace that currently precedes it, if any.
   */
  function beforeOf(group: Group): string | undefined {
    const index = groups.findIndex(candidate => candidate.key === group.key)
    return index > 0 && groups[index - 1]!.workspaceId !== undefined
      ? groups[index - 1]!.workspaceId
      : undefined
  }
}

/** Props of the presentation menu. */
interface ViewOptionsProps {
  readonly view: ViewState
  readonly copy: Copy
  /** The side-chat group only exists when dsh-sidenote is installed. */
  readonly hasSideChats: boolean
  readonly onChange: (next: ViewState) => void
}

/** Menu row id per archived filter value. */
const ARCHIVED_ID: Record<ArchivedFilter, string> = {
  default: 'hide-archived',
  show: 'show-archived',
  only: 'only-archived',
}

/** Menu row id per side-chat choice. */
const SIDE_CHAT_ID: Record<SideChatFilter, string> = {
  hide: 'hide-side',
  show: 'show-side',
  only: 'only-side',
}

/** Menu row id per row-order choice. */
const ORDER_ID: Record<OrderBy, string> = {
  manual: 'order-manual',
  updated: 'order-updated',
}

/**
 * Build the presentation menu rows.
 *
 * Separated from the component so the side-chat group's presence is testable
 * without a DOM: the group is the only part that depends on another plugin.
 * @param copy - the active dictionary.
 * @param hasSideChats - whether dsh-sidenote is installed.
 * @returns rows in display order.
 */
export function viewMenu(copy: Copy, hasSideChats: boolean): MenuEntry[] {
  return [
    { type: 'label', id: 'group-by', text: copy('viewOptions') },
    { id: 'workspace', label: copy('groupByWorkspace'), icon: <IconFolderCloseRegular size={14} /> },
    { id: 'workspace-tree', label: copy('groupByTree'), icon: <IconWorkspaceTreeOutlineRegular size={14} /> },
    { id: 'flat', label: copy('groupByFlat'), icon: <IconFlatListOutlineRegular size={14} /> },
    { type: 'separator', id: 'sep-order' },
    { type: 'label', id: 'order-by', text: copy('orderLabel') },
    { id: 'order-manual', label: copy('orderManual'), icon: <IconChevronsUpDownOutlineRegular size={14} /> },
    { id: 'order-updated', label: copy('orderUpdated'), icon: <IconClockOutlineRegular size={14} /> },
    { type: 'separator', id: 'sep-filter' },
    { type: 'label', id: 'filter-by', text: copy('filterLabel') },
    { id: 'hide-archived', label: copy('filterHideArchived'), icon: <IconArchiveOutlineRegular size={14} /> },
    { id: 'show-archived', label: copy('filterShowArchived') },
    { id: 'only-archived', label: copy('filterOnlyArchived') },
    ...(hasSideChats
      ? [
          { type: 'separator', id: 'sep-side' } satisfies MenuEntry,
          { type: 'label', id: 'side-by', text: copy('sideChatLabel') } satisfies MenuEntry,
          { id: 'hide-side', label: copy('sideChatHide'), icon: <IconBranchOutlineRegular size={14} /> },
          { id: 'show-side', label: copy('sideChatShow') },
          { id: 'only-side', label: copy('sideChatOnly') },
        ]
      : []),
  ]
}

/**
 * Render the presentation menu: grouping, row order, archives, side chats.
 * @param props - current choices, copy, the side-chat availability, and the change sink.
 * @returns the icon button plus its menu.
 */
function ViewOptions({ view, copy, hasSideChats, onChange }: ViewOptionsProps) {
  const [open, setOpen] = useState(false)
  const items = viewMenu(copy, hasSideChats)
  return (
    <Menu
      open={open}
      align="end"
      dense
      portal
      items={items}
      selectedIds={[
        view.groupBy,
        ORDER_ID[view.orderBy],
        ARCHIVED_ID[view.archivedFilter],
        ...(hasSideChats ? [SIDE_CHAT_ID[view.sideChat]] : []),
      ]}
      onClose={() => setOpen(false)}
      onSelect={(id) => {
        setOpen(false)
        if (id === 'workspace' || id === 'workspace-tree' || id === 'flat') {
          onChange({ ...view, groupBy: id })
        } else if (id === 'order-manual') {
          onChange({ ...view, orderBy: 'manual' })
        } else if (id === 'order-updated') {
          onChange({ ...view, orderBy: 'updated' })
        } else if (id === 'hide-archived') {
          onChange({ ...view, archivedFilter: 'default' })
        } else if (id === 'show-archived') {
          onChange({ ...view, archivedFilter: 'show' })
        } else if (id === 'only-archived') {
          onChange({ ...view, archivedFilter: 'only' })
        } else if (id === 'hide-side') {
          onChange({ ...view, sideChat: 'hide' })
        } else if (id === 'show-side') {
          onChange({ ...view, sideChat: 'show' })
        } else if (id === 'only-side') {
          onChange({ ...view, sideChat: 'only' })
        }
      }}
      anchor={(
        <Tooltip label={copy('viewOptions')}>
          <Button
            variant="ghost"
            size="sm"
            className={CLS.iconButton}
            aria-label={copy('viewOptions')}
            onClick={() => setOpen(value => !value)}
          >
            <IconSlidersTwoOutlineRegular size={14} />
          </Button>
        </Tooltip>
      )}
    />
  )
}

/** Props of one workspace header's action menu. */
interface GroupMenuProps {
  readonly group: Group
  readonly copy: Copy
  readonly onRename: () => void
  readonly onDelete: () => void
  readonly onInsertBefore: () => void
  readonly onOpen: () => void
  readonly onNew: () => void
}

/**
 * Render the per-workspace action menu: start a session, open the workspace,
 * rename it, move it in the host order, or unregister it.
 * @param props - the group and the commands it offers.
 * @returns the ellipsis button plus its menu.
 */
function GroupMenu({ copy, onRename, onDelete, onInsertBefore, onOpen, onNew }: GroupMenuProps) {
  const [open, setOpen] = useState(false)
  const items: MenuEntry[] = [
    { id: 'new', label: copy('newSession') },
    { id: 'open', label: copy('menuOpenWorkspace') },
    { type: 'separator', id: 'sep-1' },
    { id: 'rename', label: copy('menuRenameWorkspace') },
    { id: 'insert', label: copy('menuInsertWorkspace') },
    { type: 'separator', id: 'sep-2' },
    { id: 'delete', label: copy('menuDeleteWorkspace'), danger: true },
  ]
  return (
    <Menu
      open={open}
      align="end"
      items={items}
      onClose={() => setOpen(false)}
      onSelect={(id) => {
        setOpen(false)
        if (id === 'new') onNew()
        else if (id === 'open') onOpen()
        else if (id === 'rename') onRename()
        else if (id === 'insert') onInsertBefore()
        else if (id === 'delete') onDelete()
      }}
      anchor={(
        <Button
          variant="ghost"
          size="sm"
          className={CLS.groupMenu}
          aria-label={copy('menuWorkspace')}
          onClick={() => setOpen(value => !value)}
        >
          <IconEllipsisOutlineRegular size={12} />
        </Button>
      )}
    />
  )
}

/** Props of the rename/delete dialogs. */
interface WorkspaceDialogProps {
  readonly dialog: DialogState | null
  readonly copy: Copy
  onClose(): void
  onRename(group: Group, title: string): void
  onDelete(group: Group): void
}

/**
 * Render whichever workspace dialog is open.
 * @param props - the open dialog, copy, and the two commands.
 * @returns the dialog, or nothing when none is open.
 */
function WorkspaceDialog({ dialog, copy, onClose, onRename, onDelete }: WorkspaceDialogProps) {
  const [title, setTitle] = useState('')
  useEffect(() => {
    setTitle(dialog?.group.title ?? '')
  }, [dialog])
  if (dialog === null) return null
  if (dialog.kind === 'rename') {
    return (
      <Modal
        open
        onClose={onClose}
        title={copy('dialogRenameTitle')}
        closeLabel={copy('dismiss')}
        footer={(
          <>
            <Button onClick={onClose}>{copy('cancel')}</Button>
            <Button disabled={title.trim() === ''} onClick={() => onRename(dialog.group, title)}>
              {copy('save')}
            </Button>
          </>
        )}
      >
        <Input
          value={title}
          aria-label={copy('dialogRenameLabel')}
          onChange={(event) => setTitle(event.target.value)}
        />
      </Modal>
    )
  }
  return (
    <Modal
      open
      onClose={onClose}
      title={copy('dialogDeleteTitle')}
      description={copy('dialogDeleteBody', { name: dialog.group.title })}
      closeLabel={copy('dismiss')}
      footer={(
        <>
          <Button onClick={onClose}>{copy('cancel')}</Button>
          <Button onClick={() => onDelete(dialog.group)}>{copy('delete')}</Button>
        </>
      )}
    />
  )
}

/** Props of one session row. */
interface SessionRowProps {
  readonly row: Row
  readonly copy: Copy
  readonly now: number
  readonly actions: BrowserInjected
  /** The shell's seat renderer and right-click binding. */
  readonly shell: ShellFace
  /** The status dot this row reads (already resolved for archived rows). */
  readonly state: RowState
  /** Open this session, recording it as read. */
  onOpen(sessionId: string): void
  /** Drag wiring, when the row can be reordered. */
  readonly drag?: RowDrag
}

/** What a row needs to take part in drag reordering. */
interface RowDrag {
  readonly dragging: boolean
  readonly dropping: boolean
  onStart(event: DragEvent<HTMLElement>): void
  onOver(event: DragEvent<HTMLElement>): void
  onDrop(event: DragEvent<HTMLElement>): void
  onEnd(): void
}

/** The one row currently being dragged, and where it came from. */
interface DragState {
  readonly kind: 'session' | 'workspace'
  readonly id: string
  readonly workspaceKey: string
}

/** One backend search hit. */
export interface SearchHit {
  readonly sessionId: string
  readonly snippet: string
}

/** What a backend search answered. */
export interface SearchOutcome {
  readonly items: readonly SearchHit[]
  readonly hasMore: boolean
}

/** One in-flight or settled backend search, keyed by the text it answered. */
interface RemoteSearch {
  readonly query: string
  readonly loading: boolean
  readonly hits: readonly SearchHit[]
  readonly hasMore: boolean
}

/** Debounce before asking the host, matching the shipped browser. */
const SEARCH_DEBOUNCE_MS = 250

/**
 * Render one session row with its actions menu.
 * @param props - the row, copy, the current clock, the injected actions and the shell face.
 * @returns the row.
 */
function SessionRow({ row, copy, now, actions, shell, state, onOpen, drag }: SessionRowProps) {
  const [open, setOpen] = useState(false)
  const session = row.session
  const title = row.archived
    ? copy('archived')
    : session.blank
      ? copy('blank')
      : session.displayTitle !== ''
        ? session.displayTitle
        : copy('unnamed')
  // Archived rows never report a status: the shipped browser keeps them out of
  // unread reporting, and the dot only marks the seat so titles stay aligned.
  const dot: RowState = row.archived ? 'idle' : state

  const seat = (name: string, props: Record<string, unknown>): ReactNode => {
    try {
      return shell.renderSlot?.(name, props) ?? null
    } catch {
      return null
    }
  }
  const trigger = ((): Record<string, unknown> => {
    try {
      return shell.useContextMenu?.().getTriggerProps({
        kind: 'session',
        value: { sessionId: String(session.id), displayTitle: title },
      }) ?? {}
    } catch {
      return {}
    }
  })()

  const items: MenuEntry[] = [
    { id: 'open', label: copy('menuOpen') },
    { id: 'copy', label: copy('menuCopyId') },
    ...(row.archived
      ? []
      : [{ id: row.pinned ? 'unpin' : 'pin', label: row.pinned ? copy('menuUnpin') : copy('menuPin') } satisfies MenuEntry]),
    { type: 'separator', id: 'sep' },
    {
      id: row.archived ? 'unarchive' : 'archive',
      label: row.archived ? copy('menuUnarchive') : copy('menuArchive'),
      danger: !row.archived,
    },
  ]

  const onSelect = (id: string) => {
    setOpen(false)
    if (id === 'open') onOpen(String(session.id))
    else if (id === 'copy') void copyText(String(session.id))
    else if (id === 'pin') actions.pinSession(String(session.id))
    else if (id === 'unpin') actions.unpinSession(String(session.id))
    else if (id === 'archive') actions.archiveSession(String(session.id))
    else if (id === 'unarchive') actions.unarchiveSession(String(session.id))
  }

  const content = (
    <div className={CLS.hover}>
      <div className={CLS.hoverTitle}>{title}</div>
      {session.cwd === undefined ? null : <div className={CLS.hoverMeta}>{session.cwd}</div>}
      {session.blank ? null : <div className={CLS.hoverMeta}>{relativeTime(now, session.updatedAt, copy)}</div>}
      <div className={CLS.hoverSection}>
        {seat('sidebar.session.row.hover', { sessionId: String(session.id) })}
      </div>
      {dot === 'running' ? <div className={CLS.hoverMeta}>{copy('running')}</div> : null}
      {dot === 'pending' ? <div className={CLS.hoverMeta}>{copy('pending')}</div> : null}
      {dot === 'unread' ? <div className={CLS.hoverMeta}>{copy('unread')}</div> : null}
      {dot === 'completed' ? <div className={CLS.hoverMeta}>{copy('completed')}</div> : null}
    </div>
  )

  return (
    <div
      className={CLS.row}
      data-pinned={row.pinned}
      data-dragging={drag?.dragging === true ? 'true' : undefined}
      data-drop={drag?.dropping === true ? 'true' : undefined}
      draggable={drag !== undefined}
      onDragStart={drag?.onStart}
      onDragOver={drag?.onOver}
      onDrop={drag?.onDrop}
      onDragEnd={drag?.onEnd}
      {...trigger}
    >
      <HoverCard
        openDelayMs={800}
        grouped
        copyText={String(session.id)}
        copyLabel={copy('menuCopyId')}
        copiedLabel={copy('copied')}
        anchor={(
          <button
            type="button"
            className={CLS.rowOpen}
            title={title}
            onClick={() => onOpen(String(session.id))}
          >
            {/* The leading seat renders in every state, running and blank
                included: the occupant owns what it shows, and leaving the seat
                out shifted that row's title one slot left of its neighbours. */}
            {!row.archived
              ? <span className={CLS.rowSlot}>{seat('sidebar.session.row.leading', { sessionId: String(session.id) })}</span>
              : null}
            {dot === 'running' || dot === 'pending' || dot === 'unread' || dot === 'completed'
              ? <span className={CLS.rowDot} data-state={dot} role="img" aria-label={copy(dot)} />
              : <span className={CLS.rowDot} data-state={dot} aria-hidden="true" />}
            <span className={CLS.rowTitle}>{title}</span>
          </button>
        )}
        content={content}
      />
      <span className={CLS.rowTrailing}>
        {seat('sidebar.session.row.trailing', { sessionId: String(session.id) })}
        <span className={CLS.rowTime}>{relativeTime(now, session.updatedAt, copy)}</span>
        {row.pinned && !row.archived ? (
          <span className={CLS.rowPin} role="img" aria-label={copy('menuUnpin')} title={copy('menuUnpin')}>
            <IconPinFillRegular size={12} />
          </span>
        ) : null}
        <span className={CLS.rowSlot}>
          {seat('sidebar.workspaces.session.row.action', {
            sessionId: String(session.id),
            displayTitle: title,
          })}
        </span>
        <Menu
          open={open}
          align="end"
          items={items}
          onSelect={onSelect}
          onClose={() => setOpen(false)}
          anchor={
            <Button
              variant="ghost"
              size="sm"
              className={CLS.rowMenu}
              aria-label={copy('menu')}
              onClick={() => setOpen((value) => !value)}
            >
              <IconEllipsisOutlineRegular size={14} />
            </Button>
          }
        />
      </span>
    </div>
  )
}

/**
 * Select the session list out of its store snapshot.
 * @param state - the client session list.
 * @returns the same snapshot (the store already produces new objects per change).
 */
function selectSessions(state: SessionListState): SessionListState {
  return state
}

/**
 * Select the workspace snapshot out of its store.
 * @param state - the client workspace snapshot.
 * @returns the same snapshot.
 */
function selectWorkspaces(state: WorkspaceSnapshot): WorkspaceSnapshot {
  return state
}

/**
 * Select the visible session rows.
 *
 * Visibility mirrors what the shipped browser shows — subagent sessions stay
 * out, archives follow the chosen filter — plus whatever the workbench asked
 * this sidebar to hide.
 *
 * @param sessions - the client session list.
 * @param workspaces - the client workspace snapshot (archive membership).
 * @param hidden - the workbench-published exclusions.
 * @param query - the search text, already trimmed.
 * @param archivedFilter - which archived sessions to list.
 * @param side - which side chats to keep, or `undefined` to keep them all.
 * @returns visible rows keyed by session id.
 */
function visibleRows(
  sessions: SessionListState,
  workspaces: WorkspaceSnapshot,
  hidden: HiddenSnapshot,
  query: string,
  archivedFilter: ArchivedFilter,
  side?: SideChatView,
): Map<string, Row> {
  const needle = query.trim().toLocaleLowerCase()
  const archived = new Set<string>(workspaces.archivedSessionIds.map(String))
  const pinned = new Set<string>(workspaces.pinnedSessionIds.map(String))
  const visible = new Map<string, Row>()
  for (const id of sessions.ids) {
    const session = sessions.byId[id]
    if (session === undefined) continue
    if (session.origin === 'subagent') continue
    // A blank session is a workspace's unsent draft. The shipped browser shows
    // it only while the main view sits on it and hides it as soon as you switch
    // away; the draft itself stays in the session, so "New Session" in that
    // workspace reuses the same blank and your unsent text is still there.
    if (session.blank && (session.retainedBy.mainView ?? 0) === 0) continue
    // Drafts never match a search: they carry no conversation to search.
    if (session.blank && needle !== '') continue
    if (hidden.sessions.has(String(session.id))) continue
    if (side !== undefined && side.ids.has(String(session.id)) === (side.mode === 'hide')) continue
    const isArchived = archived.has(String(session.id))
    if (archivedFilter === 'default' && isArchived) continue
    if (archivedFilter === 'only' && !isArchived) continue
    if (needle !== '' && !matches(session, needle)) continue
    visible.set(String(session.id), { session, archived: isArchived, pinned: pinned.has(String(session.id)) })
  }
  return visible
}

/**
 * Derive the visible groups from the two host snapshots.
 * @param sessions - the client session list.
 * @param workspaces - the client workspace snapshot.
 * @param hidden - the workbench-published exclusions.
 * @param query - the search text, already trimmed.
 * @param archivedFilter - which archived sessions to list.
 * @param side - which side chats to keep, or undefined to keep them all.
 * @param orderBy - manual keeps the host's order, updated sorts by recency.
 * @returns groups in workspace order, with Ungrouped last; empty groups are dropped.
 */
export function buildGroups(
  sessions: SessionListState,
  workspaces: WorkspaceSnapshot,
  hidden: HiddenSnapshot,
  query: string,
  archivedFilter: ArchivedFilter,
  side?: SideChatView,
  orderBy: OrderBy = 'manual',
): readonly Group[] {
  const visible = visibleRows(sessions, workspaces, hidden, query, archivedFilter, side)

  const groups: Group[] = []
  const claimed = new Set<string>()
  for (const workspace of workspaces.items) {
    const workspaceId = String(workspace.workspaceId)
    if (hidden.workspaces.has(workspaceId)) {
      // A hidden workspace takes its members with it: they must not reappear
      // under Ungrouped, which is where "no group claimed this row" puts them.
      for (const member of workspace.sessionIds) claimed.add(String(member))
      continue
    }
    const rows: Row[] = []
    for (const member of workspace.sessionIds) {
      const row = visible.get(String(member))
      if (row === undefined) continue
      claimed.add(String(member))
      rows.push(row)
    }
    if (rows.length === 0) continue
    groups.push({
      key: workspaceId,
      workspaceId,
      path: workspace.path,
      title: workspaceLabel(workspace.title, workspace.path),
      createdAt: workspace.createdAt,
      rows: orderRows(rows, orderBy),
    })
  }

  const loose: Row[] = []
  for (const [id, row] of visible) {
    if (claimed.has(id)) continue
    loose.push(row)
  }
  if (loose.length > 0) groups.push({ key: '', title: '', rows: orderRows(loose, orderBy) })

  return groups
}

/**
 * Derive the single-list mode: every visible row in one group, newest first.
 * @param sessions - the client session list.
 * @param workspaces - the client workspace snapshot.
 * @param hidden - the workbench-published exclusions.
 * @param query - the search text, already trimmed.
 * @param archivedFilter - which archived sessions to list.
 * @param side - which side chats to keep, or undefined to keep them all.
 * @returns one group, or none when nothing is visible.
 */
export function buildFlat(
  sessions: SessionListState,
  workspaces: WorkspaceSnapshot,
  hidden: HiddenSnapshot,
  query: string,
  archivedFilter: ArchivedFilter,
  side?: SideChatView,
): readonly Group[] {
  const rows = [...visibleRows(sessions, workspaces, hidden, query, archivedFilter, side).values()]
  const sorted = [...rows].sort(byAccountOrder)
  return sorted.length === 0 ? [] : [{ key: FLAT_KEY, title: '', rows: sorted }]
}

/**
 * Derive every visible row's status dot.
 *
 * Precedence is the shipped browser's, with the durable watermark inserted
 * where the host's in-memory flag sits: running beats everything, a turn
 * blocked on the operator is pending, a draft is a draft, a turn that finished
 * after the last watermark is unread, and anything this build has watched and
 * marked is completed. A row with neither a watermark nor a live status is
 * `idle` — the sidebar has nothing to report.
 *
 * Pending is a live host signal with no durable counterpart: it needs no
 * storage, and a shell that does not publish it simply never shows that dot.
 *
 * @param sessions - the client session list.
 * @param statuses - the shell's live UI status (empty on a shell without it).
 * @param read - the durable reading watermarks.
 * @returns row state keyed by plain session id.
 */
export function rowStates(
  sessions: SessionListState,
  statuses: SessionStatusMap,
  read: ReadState,
): ReadonlyMap<string, RowState> {
  const states = new Map<string, RowState>()
  for (const id of sessions.ids) {
    const session = sessions.byId[id]
    if (session === undefined) continue
    const key = String(session.id)
    const status = statusOf(statuses, key)
    // A live running flag always wins: a session that is working is working,
    // whether or not its previous turn was read.
    if (status?.running ?? session.running) {
      states.set(key, 'running')
      continue
    }
    // A turn waiting for the operator keeps that precedence even though it is
    // not running: that is the one state the operator has to act on.
    if (status?.pendingInteraction === true) {
      states.set(key, 'pending')
      continue
    }
    if (session.blank) {
      states.set(key, 'blank')
      continue
    }
    // The host flags a completion it saw land outside the main view; the
    // watermark answers the same question once the host has forgotten it.
    if (status?.completionUnread === true || isUnread(read, key, session.updatedAt ?? 0)) {
      states.set(key, 'unread')
      continue
    }
    // A session this build has never recorded is new, not read and not unread:
    // the observation pass below records it on the next snapshot.
    states.set(key, read.seenAt[key] === undefined ? 'idle' : 'completed')
  }
  return states
}

/**
 * Keep only the rows one status tab shows.
 *
 * Archived rows never join a status tab: the shipped browser keeps them out of
 * its unread reporting, and a filter that suddenly listed them would be the one
 * place archived work came back. `all` keeps everything.
 *
 * @param rows - the already ordered rows.
 * @param states - their status dots.
 * @param tab - the selected tab.
 * @returns the rows to list.
 */
export function filterByStatus(
  rows: readonly Row[],
  states: ReadonlyMap<string, RowState>,
  tab: StatusTab,
): readonly Row[] {
  if (tab === 'all') return rows
  return rows.filter((row) => !row.archived && states.get(String(row.session.id)) === tab)
}

/**
 * Find the nearest listed ancestor directory of one workspace path.
 *
 * Directory spelling comes from the host, and matching is case-sensitive and
 * separator-insensitive, the same rule the shipped browser applies.
 *
 * @param path - the workspace directory.
 * @param parents - directories of the listed workspaces.
 * @returns the owning directory, or undefined when no listed one contains it.
 */
export function owningParentFolder(path: string, parents: readonly string[]): string | undefined {
  const child = normalizeFolder(path)
  let owner: string | undefined
  let length = -1
  for (const parent of parents) {
    const root = normalizeFolder(parent)
    if (root.length > length && child !== root && child.startsWith(`${root}/`)) {
      owner = parent
      length = root.length
    }
  }
  return owner
}

/** One level of the workspace tree: its root order plus a parent→children index. */
export interface GroupTree {
  readonly roots: readonly Group[]
  readonly children: ReadonlyMap<string, readonly Group[]>
}

/**
 * Build the workspace tree from the flat group list.
 *
 * Read like a file manager: a row that owns children is a folder and sorts
 * before the rows that own none, at every level. The relative order inside
 * each half is whatever the flat list already had, so pins and recency still
 * decide among siblings.
 *
 * @param groups - groups in sidebar order.
 * @param parents - group key → parent group key, from {@link owningParentFolder}.
 * @returns the root order and the children buckets.
 */
export function groupTree(groups: readonly Group[], parents: ReadonlyMap<string, string | undefined>): GroupTree {
  const roots: Group[] = []
  const children = new Map<string, Group[]>()
  for (const group of groups) {
    const parent = parents.get(group.key)
    if (parent === undefined) {
      roots.push(group)
      continue
    }
    const bucket = children.get(parent)
    if (bucket === undefined) children.set(parent, [group])
    else bucket.push(group)
  }
  const ordered = new Map<string, readonly Group[]>()
  for (const [parent, bucket] of children) ordered.set(parent, foldersFirst(bucket, children))
  return { roots: foldersFirst(roots, children), children: ordered }
}

/**
 * Stable `folders before files` partition for one level.
 * @param list - rows in their existing order.
 * @param children - the full parent→children index.
 * @returns rows that own children first, then the rest, order preserved.
 */
function foldersFirst(list: readonly Group[], children: ReadonlyMap<string, readonly Group[]>): Group[] {
  const folders: Group[] = []
  const leaves: Group[] = []
  for (const group of list) {
    if ((children.get(group.key)?.length ?? 0) > 0) folders.push(group)
    else leaves.push(group)
  }
  return [...folders, ...leaves]
}

/**
 * Flatten the parent→child relation into one list where every child follows
 * its owner, depth first.
 *
 * Used by the plain `workspace` grouping, where nesting is not available: a
 * worktree still sits beside the repository it was cut from instead of
 * appearing wherever its own activity happens to sort it.
 * @param groups - groups in their activity order.
 * @param parents - group key → parent group key.
 * @returns the same groups, children pulled up after their owner.
 */
export function followParents(
  groups: readonly Group[],
  parents: ReadonlyMap<string, string | undefined>,
): readonly Group[] {
  const known = new Set(groups.map((group) => group.key))
  const children = new Map<string, Group[]>()
  const roots: Group[] = []
  for (const group of groups) {
    const parent = parents.get(group.key)
    // A parent that is not itself listed cannot own anything on screen.
    if (parent === undefined || !known.has(parent)) {
      roots.push(group)
      continue
    }
    const bucket = children.get(parent)
    if (bucket === undefined) children.set(parent, [group])
    else bucket.push(group)
  }
  const ordered: Group[] = []
  const seen = new Set<string>()
  const visit = (group: Group): void => {
    if (seen.has(group.key)) return
    seen.add(group.key)
    // A worktree reads as a child of the repository it was cut from, and it is
    // worth seeing first: put the descendants above their owner, so a tree
    // never hides under the owner's own session rows.
    for (const child of children.get(group.key) ?? []) visit(child)
    ordered.push(group)
  }
  for (const root of roots) visit(root)
  // Defensive: a parent cycle would leave groups unvisited.
  for (const group of groups) visit(group)
  return ordered
}

/**
 * Arrange groups for the plain workspace list.
 *
 * Manual order is the host's committed `workspaceIds` order — the very list a
 * drop rewrites — so it is displayed as-is; pulling a worktree back up to its
 * repository would silently undo that drop. Recent-activity order is derived
 * from the sessions instead, keeps nothing the user placed, so there the
 * worktree keeps sitting beside the repository it was cut from.
 *
 * @param groups - groups in host order.
 * @param parents - group key → parent group key.
 * @param view - the active grouping and ordering.
 * @returns the groups in display order.
 */
export function arrangeGroups(
  groups: readonly Group[],
  parents: ReadonlyMap<string, string | undefined>,
  view: { readonly groupBy: GroupBy; readonly orderBy: OrderBy },
): readonly Group[] {
  if (view.groupBy !== 'workspace') return groups
  return view.orderBy === 'updated' ? followParents(groups, parents) : groups
}

/**
 * Children to nest under one group.
 *
 * Only the tree nests: the plain workspace list already carries every child at
 * top level (see {@link arrangeGroups}), so nesting there would render the same
 * workspace twice — once in place, once indented inside its owner.
 *
 * @param groupBy - the active grouping.
 * @param key - the group's key.
 * @param children - the tree's parent→children index.
 * @returns the children to render inside the group.
 */
export function nestedChildren(
  groupBy: GroupBy,
  key: string,
  children: ReadonlyMap<string, readonly Group[]>,
): readonly Group[] {
  return groupBy === 'workspace-tree' ? children.get(key) ?? [] : []
}

/**
 * Why a drop cannot reorder the list right now, or undefined when it can.
 *
 * The message is a locale key so the row can say what to switch to; a drop that
 * would be re-sorted away again is worse than no drop at all.
 *
 * @param view - the active grouping and ordering.
 * @returns the locale key explaining the block, or undefined when drops work.
 */
export function reorderBlocked(
  view: { readonly groupBy: GroupBy; readonly orderBy: OrderBy },
): SidebarKey | undefined {
  if (view.groupBy === 'flat') return 'orderFixedFlat'
  if (view.orderBy !== 'manual') return 'orderNeedsManual'
  return undefined
}

/**
 * The row the workspace drop line is drawn on.
 *
 * The tree nests a worktree inside its owner, so the row under the pointer and
 * the place the entry lands are not always the same: a drop across the
 * folder/leaf boundary snaps to that boundary, and the line follows the row it
 * would land on so it never promises the wrong spot.
 */
export interface DropSlot {
  /** Key of the group whose row carries the line. */
  key: string
  /** Which side of that row. */
  half: 'before' | 'after'
}

/** Where one workspace drop lands: the row showing the line and the host anchor. */
export interface WorkspaceDrop {
  /** The row that draws the line. */
  slot: DropSlot
  /** Workspace to insert before, `undefined` to append at the end. */
  anchor: string | undefined
}

/**
 * Whether a group owns nested children at this level.
 * @param tree - the nested group tree.
 * @param group - the group to ask about.
 * @returns true when the group is a folder in the tree.
 */
function ownsChildren(tree: GroupTree, group: Group): boolean {
  return (tree.children.get(group.key)?.length ?? 0) > 0
}

/**
 * Resolve where a dragged workspace row lands in the tree.
 *
 * Two rules, both from the tree nesting worktrees under their owner: a drop
 * only reorders among siblings (a parentless repository never lands inside
 * another repository), and a row that crosses the folder/leaf boundary snaps
 * to it — folders hold the top segment, so the boundary is the only spot that
 * survives the next render.
 *
 * `undefined` means this row cannot take the drop: the event bubbles on to the
 * nearest ancestor that owns the dragged row, which is how the official tree
 * behaves too.
 *
 * @param tree - the nested group tree in display order.
 * @param parents - group key → parent key.
 * @param draggingKey - the dragged group's key.
 * @param targetKey - the hovered group's key.
 * @param half - which side of the hovered row the pointer is on.
 * @returns the landing slot and host anchor, or undefined when this row declines.
 */
export function workspaceDrop(
  tree: GroupTree,
  parents: ReadonlyMap<string, string | undefined>,
  draggingKey: string,
  targetKey: string,
  half: 'before' | 'after',
): WorkspaceDrop | undefined {
  if (draggingKey === targetKey) return undefined
  const owner = parents.get(draggingKey)
  if (parents.get(targetKey) !== owner) return undefined
  const level = owner === undefined ? tree.roots : tree.children.get(owner) ?? []
  const target = level.find((group) => group.key === targetKey)
  const dragging = level.find((group) => group.key === draggingKey)
  if (target === undefined || dragging === undefined) return undefined
  const draggingIsFolder = ownsChildren(tree, dragging)
  if (ownsChildren(tree, target) === draggingIsFolder) {
    // Same segment: keep the exact before/after placement.
    if (target.workspaceId === undefined) return undefined
    const slot: DropSlot = { key: target.key, half }
    if (half === 'before') return { slot, anchor: target.workspaceId }
    const next = level[level.indexOf(target) + 1]
    return { slot, anchor: next?.workspaceId }
  }
  // Across the boundary: the first leaf row is where the two segments meet.
  const headLeaf = level.find((group) => !ownsChildren(tree, group) && group.workspaceId !== undefined)
  if (headLeaf === undefined) return undefined
  if (draggingIsFolder) {
    if (level[level.indexOf(dragging) + 1]?.key === headLeaf.key) return undefined
  } else if (headLeaf.key === draggingKey) {
    return undefined
  }
  return { slot: { key: headLeaf.key, half: 'before' }, anchor: headLeaf.workspaceId }
}

/**
 * Normalize a directory path for containment comparison.
 * @param path - host spelling (either separator, trailing slashes).
 * @returns lower-case-free, slash-separated, without a trailing slash.
 */
function normalizeFolder(path: string): string {
  const slashed = path.replace(/\\/g, '/')
  return slashed.endsWith('/') ? slashed.slice(0, -1) : slashed
}

/**
 * Whether one session matches the search needle.
 * @param session - candidate session.
 * @param needle - lower-cased query.
 * @returns true when the title, display title or cwd contains it.
 */
function matches(session: SessionSummary, needle: string): boolean {
  const haystack = [session.title ?? '', session.displayTitle, session.cwd ?? '']
  return haystack.some((field) => field.toLocaleLowerCase().includes(needle))
}

/**
 * Compare two rows for one account: pinned rows lead, then newest activity.
 * @param left - first row.
 * @param right - second row.
 * @returns the sort order.
 */
function byAccountOrder(left: Row, right: Row): number {
  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1
  return right.session.updatedAt - left.session.updatedAt
}

/**
 * Order one group's rows.
 *
 * `updated` is a full sort. `manual` only floats pins and leaves everything
 * else where the caller put it — that order comes from the host's
 * `workspace.sessionIds`, which is exactly what dropping a row rewrites
 * (`insertSessionBefore`). Sorting by recency there would silently undo the
 * drop, which is why manual has to be a stable partition rather than a sort.
 *
 * @param rows - the group's rows, in host order.
 * @param orderBy - which mode the menu selected.
 * @returns a new array in display order.
 */
export function orderRows(rows: readonly Row[], orderBy: OrderBy): Row[] {
  const next = [...rows]
  return orderBy === 'updated' ? next.sort(byAccountOrder) : next.sort(byPinOnly)
}

/**
 * Compare two rows by pin only; equal rows keep their relative position.
 * @param left - first row.
 * @param right - second row.
 * @returns the sort order.
 */
function byPinOnly(left: Row, right: Row): number {
  return Number(right.pinned) - Number(left.pinned)
}

/**
 * Slice one group's rows down to its watermark.
 *
 * Blank rows are never listed (see the visibility pass), so the watermark only
 * counts real conversations; the blank-aware branch stays as a guard for
 * callers that hand over an unfiltered list.
 * @param rows - the group's rows, already ordered.
 * @param watermark - how many non-blank rows to keep.
 * @returns the visible rows and how many were left out.
 */
export function watermarkRows(rows: readonly Row[], watermark: number): { rows: readonly Row[]; hidden: number } {
  let seen = 0
  const kept = rows.filter((row) => {
    if (row.session.blank) return true
    seen += 1
    return seen <= watermark
  })
  return { rows: kept, hidden: rows.length - kept.length }
}

/**
 * Label one workspace group.
 * @param title - the registered title, when it has one.
 * @param path - the workspace directory.
 * @returns the title, else the directory's last segment.
 */
function workspaceLabel(title: string | undefined, path: string): string {
  if (title !== undefined && title.trim() !== '') return title
  const parts = path.split(/[\\/]+/).filter((part) => part !== '')
  return parts.length > 0 ? parts[parts.length - 1]! : path
}

/**
 * Format a session timestamp as a short relative age.
 * @param now - current wall clock (ms).
 * @param updatedAt - the session's last update (ms).
 * @param copy - the dictionary.
 * @returns a localized short age.
 */
function relativeTime(now: number, updatedAt: number, copy: Copy): string {
  const delta = Math.max(0, now - updatedAt)
  const minutes = Math.floor(delta / 60_000)
  if (minutes < 1) return copy('justNow')
  if (minutes < 60) return copy('minutesAgo', { count: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return copy('hoursAgo', { count: hours })
  return copy('daysAgo', { count: Math.floor(hours / 24) })
}

/**
 * Copy text, ignoring failures (the browser may deny clipboard access).
 * @param text - the text to copy.
 */
async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // Nothing to do: the row keeps working without the copy.
  }
}

/**
 * Re-render once a minute so relative times stay honest.
 * @returns the current wall clock.
 */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

/**
 * Interpret a persisted presentation document.
 *
 * The v1 document gained `statusTab` after the first release. A document from
 * that release simply lacks the field and reads as `all` — exactly what it
 * showed — and an unknown value falls back the same way, so a hand-edited or
 * downgraded document cannot blank the list. Idempotent: a current document
 * maps to itself, which is what lets the write-back stay plain.
 *
 * @param raw - the parsed JSON value.
 * @returns the complete choices.
 */
export function migrateView(raw: unknown): ViewState {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_VIEW
  const record = raw as Record<string, unknown>
  const groupBy = record.groupBy
  const orderBy = record.orderBy
  const archivedFilter = record.archivedFilter
  const sideChat = record.sideChat
  const statusTab = record.statusTab
  return {
    groupBy: groupBy === 'workspace' || groupBy === 'workspace-tree' || groupBy === 'flat'
      ? groupBy
      : DEFAULT_VIEW.groupBy,
    orderBy: orderBy === 'manual' || orderBy === 'updated' ? orderBy : DEFAULT_VIEW.orderBy,
    archivedFilter: archivedFilter === 'default' || archivedFilter === 'show' || archivedFilter === 'only'
      ? archivedFilter
      : DEFAULT_VIEW.archivedFilter,
    sideChat: sideChat === 'hide' || sideChat === 'show' || sideChat === 'only' ? sideChat : DEFAULT_VIEW.sideChat,
    statusTab: statusTab === 'running' || statusTab === 'unread' || statusTab === 'completed' || statusTab === 'all'
      ? statusTab
      : DEFAULT_VIEW.statusTab,
  }
}

/**
 * Read the persisted presentation choices.
 * @returns the saved choices, or the shipped defaults.
 */
function readView(): ViewState {
  try {
    const raw = localStorage.getItem(VIEW_KEY)
    return raw === null ? DEFAULT_VIEW : migrateView(JSON.parse(raw) as unknown)
  } catch {
    return DEFAULT_VIEW
  }
}

/**
 * Persist the presentation choices.
 * @param view - the choices to keep.
 */
function writeView(view: ViewState): void {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify(view))
  } catch {
    // Storage may be full or denied; the choice still applies for this page.
  }
}

/**
 * Read the durable reading watermarks.
 * @returns the parsed document and whether this build may overwrite it.
 */
function readReadState(): ReadSnapshot {
  try {
    return parseRead(localStorage.getItem(READ_KEY))
  } catch {
    // A denied storage is not an error: the page just works without watermarks.
    return { state: { version: 1, seenAt: {} }, writable: false }
  }
}

/**
 * Persist the reading watermarks.
 * @param state - the record to keep.
 */
function writeReadState(state: ReadState): void {
  try {
    localStorage.setItem(READ_KEY, serializeRead(state))
  } catch {
    // Storage may be full or denied; the state still applies for this page.
  }
}

/**
 * Read the persisted collapsed-group set.
 * @returns the ids whose group starts collapsed.
 */
function readCollapsed(): ReadonlySet<string> {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY)
    if (raw === null) return new Set()
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? new Set(parsed.filter((item): item is string => typeof item === 'string')) : new Set()
  } catch {
    return new Set()
  }
}

/**
 * Persist the collapsed-group set.
 * @param collapsed - ids whose group is collapsed.
 */
function writeCollapsed(collapsed: ReadonlySet<string>): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]))
  } catch {
    // Storage may be full or denied; collapsing still works for this session.
  }
}
