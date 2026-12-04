/**
 * Mount this package's workspace browser in DSH's `sidebar.workspaces` slot.
 *
 * The browser owns its list and rendering behavior. It consumes the DSH entry's
 * live actions and hooks so menus, shortcuts, and overlays keep one state owner.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { HostObservable, StoredEntry } from '@deepseek-ai/dsh-client-ui-slots'
import type { WorkspaceBrowserInjected as DshWorkspaceBrowserInjected } from '@deepseek-ai/dsh-client-ui-workspace/client'
import { NS, SIDEBAR_PRIORITY } from '../protocol.ts'
import { WorkspaceBrowser } from './workspace/WorkspaceBrowser.tsx'
import { createWorkspaceViewStore } from './workspace/stores.ts'
import type { WorkspaceBrowserInjected } from './workspace/contract.ts'
import { cssText as browserCssText } from './workspace/WorkspaceBrowser.module.css.ts'
import { cssText as rowsCssText } from './workspace/Rows.module.css.ts'
import { cssText as pickerCssText } from './workspace/WorkspacePickFlow.module.css.ts'
import { en, zh, type SidebarKey } from './locales.ts'
import { hasSidenote, SideChatSource } from './side-chat.ts'
import { WorkbenchHiddenSource } from './visibility.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'workspace-sidebar': SidebarKey
  }
}

export const inject = ['slots', 'locale']

/** Mount only while DSH's workspace entry supplies the shared actions. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'workspace-sidebar: dictionaries')
  ctx.effect(() => installWorkspaceStyles([browserCssText, rowsCssText, pickerCssText].join('\n')), 'workspace-sidebar: styles')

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
      const hostEntry = ctx.slots.entries('sidebar.workspaces').find(entry =>
        entry.locale === 'workspace' && (entry.options.priority ?? 0) === 0 && entry.inject !== undefined)
      if (hostEntry === source) return
      unmount?.()
      unmount = undefined
      source = hostEntry
      if (hostEntry?.inject === undefined) return
      const injected = hostEntry.inject as () => DshWorkspaceBrowserInjected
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
      // DSH's entry already declares these seats. Share its render authorization
      // without declaring the same children twice.
      const entry = ctx.slots.entries('sidebar.workspaces').find(candidate => candidate.component === WorkspaceBrowser)
      if (entry !== undefined) entry.children = hostEntry.children
    }
    const unsubscribe = ctx.slots.subscribe('sidebar.workspaces', refresh)
    refresh()
    return () => {
      unsubscribe()
      unmount?.()
    }
  }), 'workspace-sidebar: browsing region')
}

/** Install the browser CSS once per document and release it with the plugin. */
function installWorkspaceStyles(cssText: string): () => void {
  if (typeof document === 'undefined') return () => {}
  const id = 'dsh-workspace-sidebar'
  const existing = document.querySelector<HTMLStyleElement>(`style[data-plugin-css="${id}"]`)
  if (existing !== null) return () => {}
  const style = document.createElement('style')
  style.dataset.pluginCss = id
  style.textContent = cssText
  document.head.append(style)
  return () => { style.remove() }
}
