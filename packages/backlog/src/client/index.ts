/**
 * The backlog panel's entry, browser half of this package.
 *
 * The panel goes through the workbench contract (`@free-lzj/dsh-workbench-contract`):
 * when a workbench is loaded the backlog lists there as one more application, and
 * when none is, the contract keeps a sidebar row of its own. Both registration
 * shapes are the contract's job, so this file only declares what the backlog is.
 *
 * @module @free-lzj/dsh-backlog/client
 */

// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: the layout's `main` keyed-slot declaration the panel occupies.
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only: the slot service (`ctx.slots`) and its registration contracts.
import type {} from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: the renderer's Context merge, which is what publishes `ctx.slots`.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: the sidebar's `sidebar.panellist` declaration the row occupies.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createElement } from 'react'
import { useWorkbenchPanel, type WorkbenchPanelDescriptor } from '@free-lzj/dsh-workbench-contract'
import { NS, PANEL_ID, PANEL_ORDER } from '../protocol.ts'
import { BacklogIcon } from './BacklogIcon.tsx'
import { BacklogPanel } from './BacklogPanel.tsx'
import { en, zh, type BacklogLocaleKey } from './locales.ts'
import { bindSessionNavigation } from './navigation.ts'
import { installBacklogStyles } from './styles.ts'

export type { BacklogPanelProps } from './BacklogPanel.tsx'
export type { BacklogLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Backlog panel copy. */
    'panel.backlog': BacklogLocaleKey
  }
}

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale']

/**
 * Register the backlog panel, with the workbench when it is there and on its own
 * sidebar row when it is not.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'backlog: dictionaries')
  ctx.effect(() => installBacklogStyles(), 'backlog: stylesheet')
  // Opening the session that recorded a leftover belongs to the workspace page;
  // when no such page is composed the action stays disabled rather than failing.
  ctx.inject(['uiWorkspace'], (inner) => {
    bindSessionNavigation(inner.get('uiWorkspace') as Parameters<typeof bindSessionNavigation>[0])
    inner.effect(() => () => { bindSessionNavigation(undefined) }, 'backlog: session navigation')
  })
  useWorkbenchPanel(ctx, {
    id: PANEL_ID,
    title: () => t('panel'),
    description: () => t('description'),
    keywords: () => [t('panel'), 'backlog', 'todo', 'leftover', '遗留', '待办'],
    order: PANEL_ORDER,
    // The panel's props are typed against this package's own namespace, which the
    // workbench cannot name; the layout hands every `main` occupant the same two
    // seats it always did.
    render: BacklogPanel as unknown as WorkbenchPanelDescriptor['render'],
    icon: createElement(BacklogIcon, { size: 16 }),
  }, {
    locale: NS,
    order: PANEL_ORDER + 15,
    label: () => t('panel'),
    Icon: BacklogIcon,
  })
}
