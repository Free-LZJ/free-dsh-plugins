/**
 * Browser half: shadows the shipped sidebar browsing region with this plugin's
 * own, so sessions the workbench owns can stay out of the sidebar.
 *
 * The registration sits at `SIDEBAR_PRIORITY` (`-1`), which shadows the shipped
 * entry (rank `0`) while mounted and falls back to it on unmount — the slot
 * contract's documented takeover path, no core patch and no disabled package.
 *
 * The shipping browser's own capabilities (workspace rename/delete/create, pin,
 * archive, drag targets) reach the rows through these injected actions, so the
 * shadowed region keeps them instead of becoming read-only.
 *
 * @module @free-lzj/dsh-workspace-sidebar/client
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { UiWorkspace } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { NS, SIDEBAR_PRIORITY } from '../protocol.ts'
import { SidebarBrowser, type ActionResult } from './browser.tsx'
import { en, zh, type SidebarKey } from './locales.ts'
import { installStyles } from './styles.ts'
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

/** Services this half needs before it can mount. */
export const inject = ['slots', 'locale']

/**
 * Mount the browsing region.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'workspace-sidebar: dictionaries')
  ctx.effect(() => installStyles(), 'workspace-sidebar: styles')

  const hidden = new WorkbenchHiddenSource()
  ctx.effect(() => () => hidden.dispose(), 'workspace-sidebar: hidden sets')

  // Side chats stay out of the shipped browser because dsh-sidenote rewrites the
  // shipped component. This component renders itself, so it reads the same
  // record back and offers the matching switch in the presentation menu.
  const sideChats = new SideChatSource()
  ctx.effect(() => () => sideChats.dispose(), 'workspace-sidebar: side chats')

  // Sessions asked about for their title projection. The controller answers a
  // repeat request with an already-settled promise, so asking twice is wasted
  // work; the set also keeps the first mount from flooding the control channel.
  const titled = new Set<string>()

  /** The workspace controller, when this deployment registered it. */
  const workspaces = () => ctx.get('workspaces')

  ctx.effect(() => ctx.slots.inject('sidebar.workspaces', () => ctx.slots.register({
    name: 'sidebar.workspaces',
    priority: SIDEBAR_PRIORITY,
    locale: NS,
    inject: () => ({
      hidden,
      sideChats,
      /**
       * Read per render rather than captured: dsh-sidenote may finish loading
       * after this entry registers, and a disabled plugin must not leave a
       * menu group behind that filters nothing.
       */
      hasSideChats: (): boolean => hasSidenote(ctx.slots.entriesOfSlot('settings.section')),
      openSession: (sessionId: string) => {
        ctx.get('uiWorkspace')?.openSession(asOpenTarget(sessionId))
      },
      startSession: (workspaceId?: string) => {
        ctx.get('uiWorkspace')?.startSession(workspaceId === undefined ? undefined : asStartTarget(workspaceId))
      },
      archiveSession: (sessionId: string) => {
        void ctx.get('uiWorkspace')?.archiveSession(asArchiveTarget(sessionId))
      },
      unarchiveSession: (sessionId: string) => {
        void ctx.get('uiWorkspace')?.unarchiveSession(asArchiveTarget(sessionId))
      },
      pinSession: (sessionId: string) => {
        void ctx.get('uiWorkspace')?.pinSession(asArchiveTarget(sessionId))
      },
      unpinSession: (sessionId: string) => {
        void ctx.get('uiWorkspace')?.unpinSession(asArchiveTarget(sessionId))
      },
      openWorkspace: (workspaceId: string) => {
        void ctx.get('uiWorkspace')?.openWorkspace(asWorkspaceTarget(workspaceId))
      },
      renameWorkspace: async (workspaceId: string, title: string): Promise<ActionResult> => {
        const service = workspaces()
        const next = title.trim()
        if (service === undefined) return { ok: false, message: 'the workspace service is missing' }
        if (next === '') return { ok: false, message: 'the title is empty' }
        try {
          await service.rename(workspaceId as Parameters<typeof service.rename>[0], next)
          return { ok: true }
        } catch (error) {
          return { ok: false, message: describe(error) }
        }
      },
      deleteWorkspace: async (workspaceId: string): Promise<ActionResult> => {
        const service = workspaces()
        if (service === undefined) return { ok: false, message: 'the workspace service is missing' }
        try {
          await service.delete(workspaceId as Parameters<typeof service.delete>[0])
          return { ok: true }
        } catch (error) {
          return { ok: false, message: describe(error) }
        }
      },
      insertWorkspaceBefore: async (workspaceId: string, beforeWorkspaceId?: string): Promise<ActionResult> => {
        const service = workspaces()
        if (service === undefined) return { ok: false, message: 'the workspace service is missing' }
        try {
          await service.insertBefore(
            workspaceId as Parameters<typeof service.insertBefore>[0],
            beforeWorkspaceId === undefined
              ? undefined
              : beforeWorkspaceId as Parameters<typeof service.insertBefore>[1],
          )
          return { ok: true }
        } catch (error) {
          return { ok: false, message: describe(error) }
        }
      },
      createWorkspace: async (): Promise<ActionResult> => {
        const picker = ctx.get('uiWorkspace')
        const service = workspaces()
        if (picker === undefined || service === undefined) {
          return { ok: false, message: 'the workspace service is missing' }
        }
        try {
          const path = await picker.pickDirectory()
          if (path === null) return { ok: true }
          await service.create({ path })
          return { ok: true }
        } catch (error) {
          return { ok: false, message: describe(error) }
        }
      },
      createWorkspaceAt: async (path: string): Promise<ActionResult> => {
        const service = workspaces()
        if (service === undefined) return { ok: false, message: 'the workspace service is missing' }
        try {
          await service.create({ path })
          return { ok: true }
        } catch (error) {
          return { ok: false, message: describe(error) }
        }
      },
      /**
       * Whether a directory-picker package occupies the inline flow hole.
       *
       * The hole is owned by the shipped browser and declared on this very
       * slot, so it can be rendered here but not re-declared. When nothing
       * occupies it, the header button falls back to the host's own picker.
       */
      hasDirectoryFlow: (): boolean => ctx.slots.entriesOfSlot('sidebar.workspaces.directoryFlow').length > 0,
      insertSessionBefore: async (workspaceId: string, sessionId: string, beforeSessionId?: string): Promise<ActionResult> => {
        const service = workspaces()
        if (service === undefined) return { ok: false, message: 'the workspace service is missing' }
        try {
          await service.insertSessionBefore(
            workspaceId as Parameters<typeof service.insertSessionBefore>[0],
            sessionId as Parameters<typeof service.insertSessionBefore>[1],
            beforeSessionId === undefined
              ? undefined
              : beforeSessionId as Parameters<typeof service.insertSessionBefore>[2],
          )
          return { ok: true }
        } catch (error) {
          return { ok: false, message: describe(error) }
        }
      },
      /**
       * Ask the controller for these sessions' projection cells.
       *
       * A title is only projected on demand, so a session the user never opened
       * would keep its cwd basename forever. This reads the current title once
       * per session per mount; later changes still arrive the way the shipped
       * sidebar gets them (opening the session, or a reconnect that reloads
       * every cell).
       */
      ensureTitles: (sessionIds: readonly string[]) => {
        const sessions = ctx.get('sessions')
        if (sessions === undefined) return
        const ask = planTitleRequests(titled, sessionIds, TITLE_FETCH_LIMIT)
        for (const sessionId of ask) {
          const target = sessionId as Parameters<typeof sessions.refreshProjections>[0]
          void Promise.resolve(sessions.refreshProjections(target)).catch(() => undefined)
        }
      },
      searchSessions: async (query: string) => {
        const sessions = ctx.get('sessions')
        const empty = { items: [] as const, hasMore: false }
        if (sessions === undefined) return empty
        const outcome = await sessions.search(query, new AbortController().signal)
        if (!outcome.ok) return empty
        const value = outcome.value as {
          readonly items?: readonly { readonly sessionId: unknown; readonly snippet?: unknown }[]
          readonly hasMore?: boolean
        }
        return {
          items: (value.items ?? []).map(item => ({
            sessionId: String(item.sessionId),
            snippet: typeof item.snippet === 'string' ? item.snippet : String(item.sessionId),
          })),
          hasMore: value.hasMore === true,
        }
      },
    }),
  }, SidebarBrowser)), 'workspace-sidebar: browsing region')
}
