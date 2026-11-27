/**
 * The registration helper every adopting plugin calls.
 *
 * A plugin contributes two seats, and the workbench only ever takes one of them
 * away:
 *
 * - **`main:<id>`** — the panel itself. Registered in *both* modes, because the
 *   workbench opens a panel by selecting exactly this key through
 *   `ctx.layout.selectPanel`. Withdrawing it would leave a card that opens
 *   nothing.
 * - **`sidebar.panellist` row** — the stand-alone way in. A workbench replaces
 *   it with a card on its own home list, so it is the one seat adoption drops.
 *
 * The mode is not decided once, at this plugin's own startup: the Loader may
 * mount the workbench's row *after* this one, and disabling the workbench in the
 * profile must hand the row back. So adoption is expressed as a **dependency**
 * (`ctx.inject`), which cordis runs when the service appears and unloads when it
 * goes away, while the stand-alone row covers every moment in between. That is
 * the whole reason this is a helper rather than a line at each call site.
 *
 * @module @free-lzj/dsh-workbench/client/register
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import {
  WORKBENCH_SERVICE,
  workbenchService,
  type WorkbenchClientService,
  type WorkbenchPanelDescriptor,
  type StandalonePanelOptions,
} from './contract.ts'

export type { WorkbenchClientService, WorkbenchPanelDescriptor, StandalonePanelOptions }
export { WORKBENCH_SERVICE, workbenchService }

/**
 * 本页面里已经发生过多少次面板注册。
 *
 * 只用来给每次注册一个**唯一的、递减的**优先级，见 {@link useWorkbenchPanel} 的注释。
 */
let loadSeq = 0

/** 取下一个序号。 */
function nextLoadSeq(): number {
  loadSeq += 1
  return loadSeq
}

/**
 * Register a panel with the workbench when it is reachable, and keep a classic
 * sidebar row when it is not.
 *
 * Call it from the plugin's own `apply`, synchronously. Every registration rides
 * the caller's fiber (each is a `ctx.effect`, `ctx.slots.inject`, or
 * `ctx.inject`), so the plugin's unload removes whichever are live.
 *
 * The registration sites are typed `as never` on purpose: which dictionary
 * namespace a caller's `main` seat carries is decided by the *caller's* module
 * augmentation, which this package cannot see across packages. The call is the
 * contract; the shape is checked at the caller's own component, where it already
 * was.
 * @param ctx - the adopting plugin's browser context.
 * @param descriptor - what the workbench should list, and the panel to open.
 * @param fallback - the sidebar row used while no workbench answers.
 */
export function useWorkbenchPanel(
  ctx: ClientContext,
  descriptor: WorkbenchPanelDescriptor,
  fallback: StandalonePanelOptions,
): void {
  // 每次注册都往下借一格优先级。
  //
  // `main` 是**键控**槽，外壳的规则是：同键**同优先级**再注册直接抛
  // `keyed slot "main" already has an entry for key "x" at priority 0`；同键不同优先级
  // 允许，且**优先级越低越先渲染**。
  //
  // 为什么需要这一层：客户端半边会被热重载，而上一次加载留下的槽条目不一定被回收。那种
  // 僵尸条目会让下一次注册抛错——于是面板「注册了但打不开」，界面上就是一片空白，且没有
  // 任何可见的原因（这条在真机上实测到过）。递减的优先级让每一次加载都能盖住上一次，
  // 从根上不依赖「旧的被干净回收」这个假设。
  const priority = -nextLoadSeq()
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: descriptor.id, locale: fallback.locale, priority,
  } as never, descriptor.render as never)), `${descriptor.id}: panel`)

  let row: (() => void) | undefined
  const mountRow = (): void => {
    if (row !== undefined) return
    // 同一个 `priority` 也要给这一行：`sidebar.panellist` 是**列表**槽，同 id 同优先级
    // 再注册一样会抛（`list slot "sidebar.panellist" already has an entry with id "x"`）。
    // 没有它，第二次加载会先从这一行炸起来，`apply` 就此中断——真机上表现为「面板没了」。
    row = ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: descriptor.id,
      order: fallback.order ?? 40,
      locale: fallback.locale,
      label: fallback.label,
      priority,
    } as never, fallback.Icon as never))
  }

  mountRow()

  ctx.inject([WORKBENCH_SERVICE], (inner) => {
    row?.()
    row = undefined
    const client = workbenchService(inner) as WorkbenchClientService
    inner.effect(() => client.register(descriptor), `${descriptor.id}: workbench panel`)
    // The workbench unloaded (or was disabled): hand the row back.
    return () => {
      mountRow()
    }
  })
}
