/**
 * The browser-side workbench contract shared by the workbench and every plugin
 * that adopts one of its panel seats.
 *
 * The built module has no runtime imports: an adopter's browser bundle inlines
 * it, and only the shell's own platform modules are seeded into the page's
 * module table.
 *
 * @module @free-lzj/dsh-workbench-contract
 */

import type { ComponentType, ReactNode } from 'react'

/**
 * Name of the client service the workbench shell provides.
 *
 * An adopting plugin calls {@link useWorkbenchPanel} and never names the service
 * itself. This package's Host-side counterpart also augments `ctx.workbench`
 * with the notification hub, so one interface cannot carry both surfaces.
 */
export const WORKBENCH_SERVICE = 'workbench'

/**
 * The Cordis-shaped surface the helper uses.
 *
 * Kept structural so an adopter does not need to pull the workbench's complete
 * DSH declaration graph into its compilation unit.
 */
export interface WorkbenchClientContext {
  effect(effect: () => (() => void) | void, label: string): void
  inject(
    services: readonly string[],
    callback: (inner: WorkbenchClientContext & WorkbenchLookup) => (() => void) | void,
  ): void
}

/** The service lookup shared by Cordis contexts. */
export interface WorkbenchLookup {
  get(name: string): unknown
}

/**
 * The minimum identity of a task another panel may take over.
 *
 * The workbench only exposes "which thing to follow", not the task's execution
 * history.
 */
export interface TaskJump {
  readonly connector: string
  /**
   * Connector-owned task identity.
   *
   * Mail uses `mail:v3:{kind}:{account}:{value}`; the value is a message id or
   * weak fingerprint, so the identity survives moving the message.
   */
  readonly key: string
}

/** What the workbench offers an adopting plugin on the browser side. */
export interface WorkbenchClientService {
  /**
   * Register one panel with the workbench.
   *
   * A second registration for the same panel id replaces the first. The
   * returned disposer is idempotent and only removes the registration it
   * created.
   * @param descriptor - what the panel is and how to render it.
   * @returns the explicit disposer owned by the caller's effect lifetime.
   */
  register(descriptor: WorkbenchPanelDescriptor): () => void
}

/** What an adopting plugin declares about its panel. */
export interface WorkbenchPanelDescriptor {
  /** Panel id: the `main` key the panel occupies, and the workbench's row key. */
  readonly id: string
  /** Localized title, resolved through the caller's own `t`. */
  readonly title: () => string
  /** Localized one-line description. */
  readonly description?: () => string
  /** Localized search terms beyond the title. */
  readonly keywords?: () => readonly string[]
  /** Ascending position in the home list; ties fall back to the title. */
  readonly order?: number
  /**
   * The panel's component, registered into `main` under this descriptor's id.
   *
   * The workbench opens a panel by selecting that key with `ctx.layout`, so this
   * component keeps the same props seat it would have had as a plain sidebar
   * panel; the layout renders it, not the workbench.
   */
  readonly render: ComponentType<object>
  /** Glyph rendered on the home card; the workbench falls back to a letter. */
  readonly icon?: ReactNode
  /** Whether this panel can take over a task. */
  readonly acceptsTask?: (task: TaskJump) => boolean
  /** Take over a task after the workbench has selected this panel. */
  readonly openTask?: (task: TaskJump) => void
  /**
   * 任务详情里「打开来源」那个按钮的文案（如「打开邮件」）。
   *
   * 与 {@link acceptsTask} / {@link openTask} 配套，但**分开放**：文案归面板
   * 自己——它才知道源头叫什么——workbench 只负责把这段文案画成按钮，点击时
   * 切到本面板再调 {@link openTask}。不给 = 这条面板不为任务提供来源入口。
   */
  readonly openTaskLabel?: () => string
}

/**
 * The stand-alone sidebar row a plugin keeps while no workbench answers.
 */
export interface StandalonePanelOptions {
  /** Dictionary namespace the row's label translates in. */
  readonly locale: string
  /** Sidebar row order. */
  readonly order?: number
  /** Localized sidebar label. */
  readonly label: () => string
  /** Sidebar glyph. */
  readonly Icon: ComponentType<{ readonly size: number; readonly active?: boolean }>
}

/**
 * Read the workbench service without depending on it.
 * @param ctx - any browser context.
 * @returns the service, or undefined when this composition has no workbench.
 */
export function workbenchService(ctx: WorkbenchLookup): WorkbenchClientService | undefined {
  return ctx.get(WORKBENCH_SERVICE) as WorkbenchClientService | undefined
}

/**
 * Page-global panel owners, keyed by panel id.
 *
 * `Symbol.for` keeps the ledger shared when hot reload replaces this module.
 * The replacement must release the previous generation before registering its
 * own seats; the old fiber may finish unloading later.
 */
const PANEL_OWNERS = Symbol.for('@free-lzj/dsh-workbench-contract/panel-owners')

type PanelOwners = Map<string, () => void>

/** Read the page-global owner ledger. */
function panelOwners(): PanelOwners {
  const scope = globalThis as typeof globalThis & { [PANEL_OWNERS]?: PanelOwners }
  scope[PANEL_OWNERS] ??= new Map()
  return scope[PANEL_OWNERS]
}

/**
 * Register a panel with the workbench when it is reachable, and keep a classic
 * sidebar row when it is not.
 *
 * Adoption is a Cordis dependency: the workbench may load after the adopting
 * plugin, and disabling it must hand the sidebar row back. Applying the same
 * panel id again replaces the previous generation first, so a stale fiber can
 * finish unloading without removing the replacement.
 * @param ctx - the adopting plugin's browser context.
 * @param descriptor - what the workbench should list, and the panel to open.
 * @param fallback - the sidebar row used while no workbench answers.
 */
export function useWorkbenchPanel(
  ctx: object,
  descriptor: WorkbenchPanelDescriptor,
  fallback: StandalonePanelOptions,
): void {
  const clientContext = ctx as unknown as WorkbenchClientContext
  const slots = (clientContext as unknown as {
    slots: {
      inject(name: string, callback: () => () => void): () => void
      register(options: never, component: never): () => void
    }
  }).slots
  const ledger = panelOwners()
  const owner = `panel:${descriptor.id}`
  ledger.get(owner)?.()

  let main: (() => void) | undefined
  let row: (() => void) | undefined
  let adoption: (() => void) | undefined
  let disposed = false

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    adoption?.()
    adoption = undefined
    row?.()
    row = undefined
    main?.()
    main = undefined
    if (ledger.get(owner) === dispose) ledger.delete(owner)
  }

  const mountRow = (): void => {
    if (disposed || row !== undefined) return
    row = slots.inject('sidebar.panellist', () => slots.register({
      name: 'sidebar.panellist',
      id: descriptor.id,
      order: fallback.order ?? 40,
      locale: fallback.locale,
      label: fallback.label,
      registrant: `sidebar.panellist:${descriptor.id}`,
    } as never, fallback.Icon as never))
  }

  ledger.set(owner, dispose)
  try {
    main = slots.inject('main', () => slots.register({
      name: 'main',
      key: descriptor.id,
      locale: fallback.locale,
      registrant: `main:${descriptor.id}`,
    } as never, descriptor.render as never))

    mountRow()

    clientContext.inject([WORKBENCH_SERVICE], (inner) => {
      if (disposed) return
      row?.()
      row = undefined
      const client = workbenchService(inner)
      if (client === undefined) {
        mountRow()
        return
      }
      adoption = client.register(descriptor)
      return () => {
        adoption?.()
        adoption = undefined
        if (!disposed) mountRow()
      }
    })

    clientContext.effect(() => dispose, `${descriptor.id}: panel owner`)
  } catch (error) {
    dispose()
    throw error
  }
}

