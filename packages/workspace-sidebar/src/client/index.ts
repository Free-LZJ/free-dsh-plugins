/**
 * Reuse the shipped sidebar's actions and live hooks, adding this plugin's
 * filtering and viewing store to its forked browsing component.
 *
 * Menus, shortcuts and overlays stay with ui-workspace; their request state
 * must stay there too, so the visible browser consumes the same injected face.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { HostObservable, StoredEntry } from '@deepseek-ai/dsh-client-ui-slots'
import type { WorkspaceBrowserInjected as ShippedBrowserInjected } from '@deepseek-ai/dsh-client-ui-workspace/client'
import { NS, SIDEBAR_PRIORITY } from '../protocol.ts'
import { WorkspaceBrowser } from './official/WorkspaceBrowser.tsx'
import { createWorkspaceViewStore } from './official/stores.ts'
import type { WorkspaceBrowserInjected } from './official/contract.ts'
import { cssText as browserCssText } from './official/WorkspaceBrowser.module.css.ts'
import { cssText as rowsCssText } from './official/Rows.module.css.ts'
import { cssText as pickerCssText } from './official/WorkspacePickFlow.module.css.ts'
import { en, zh, type SidebarKey } from './locales.ts'
import { hasSidenote, SideChatSource } from './side-chat.ts'
import { WorkbenchHiddenSource } from './visibility.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'workspace-sidebar': SidebarKey
  }
}

export const inject = ['slots', 'locale']

/** Mount only while the official browser supplies its shared actions. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'workspace-sidebar: dictionaries')
  ctx.effect(() => installForkStyles([browserCssText, rowsCssText, pickerCssText].join('\n')), 'workspace-sidebar: forked styles')

  const hidden = new WorkbenchHiddenSource()
  ctx.effect(() => () => hidden.dispose(), 'workspace-sidebar: hidden sets')
  const sideChats = new SideChatSource()
  ctx.effect(() => () => sideChats.dispose(), 'workspace-sidebar: side chats')
  const sideChatPresence: HostObservable<boolean> = {
    getSnapshot: () => hasSidenote(ctx.slots.entries('settings.section')),
    subscribe: listener => ctx.slots.subscribe('settings.section', listener),
  }
  const viewHandle = createWorkspaceViewStore()
  const viewInstance = viewHandle.create()
  const viewStore: typeof viewHandle = { ...viewHandle, create: () => viewInstance }

  ctx.effect(() => ctx.slots.inject('sidebar.workspaces', () => {
    let source: StoredEntry | undefined
    let unmount: (() => void) | undefined
    const refresh = (): void => {
      const shipped = ctx.slots.entries('sidebar.workspaces').find(entry =>
        entry.locale === 'workspace' && (entry.options.priority ?? 0) === 0 && entry.inject !== undefined)
      if (shipped === source) return
      unmount?.()
      unmount = undefined
      source = shipped
      if (shipped?.inject === undefined) return
      const injected = shipped.inject as () => ShippedBrowserInjected
      unmount = ctx.slots.register({
        name: 'sidebar.workspaces',
        priority: SIDEBAR_PRIORITY,
        locale: NS,
        store: viewStore,
        inject: (): WorkspaceBrowserInjected => {
          const original = injected()
          return {
            ...original,
            hooks: {
              ...original.hooks,
              hiddenSets: hidden,
              sideChats,
              hasSideChats: sideChatPresence,
            },
          }
        },
      } as never, WorkspaceBrowser as never)
      // The official entry already declares these seats; share its render
      // authorization without attempting to declare the same children twice.
      const entry = ctx.slots.entries('sidebar.workspaces').find(candidate => candidate.component === WorkspaceBrowser)
      if (entry !== undefined) entry.children = shipped.children
    }
    const unsubscribe = ctx.slots.subscribe('sidebar.workspaces', refresh)
    refresh()
    return () => {
      unsubscribe()
      unmount?.()
    }
  }), 'workspace-sidebar: browsing region')
}

/** Install the forked CSS once per document and release it with the plugin. */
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
