/**
 * The workbench's home list, assembled where the facts are.
 *
 * A panel's title, description, order and glyph are declared by the *adopting
 * plugin's own browser half*, so only this side can render them; the Host knows
 * one id list about panels (pinned) and nothing more. This module is the join
 * the join between those two facts, plus the observable the home list
 * subscribes to.
 *
 * The list therefore contains **only adopted panels** — the workbench shows the
 * plugins that joined it, not everything the profile happens to have loaded.
 *
 * @module @free-lzj/dsh-workbench/client/registry
 */

import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ReactNode } from 'react'
import type { WorkbenchPanelDescriptor } from '@free-lzj/dsh-workbench-contract'
import { WORKBENCH_PANEL_ID, type TaskJump } from '../protocol.ts'

/** One adopted panel, plus the rendered glyph the descriptor carried. */
export interface RegisteredPanel {
  readonly descriptor: WorkbenchPanelDescriptor
  readonly id: string
}

/** One row of the home list, as a layout draws it. */
export interface PanelRow {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly order: number
  /** Whether the user pinned it to the top. */
  readonly pinned: boolean
  /** Free-text terms beyond the title, used by the home search. */
  readonly keywords?: readonly string[]
  /** Glyph the plugin contributed; a layout falls back to the first letter. */
  readonly icon?: ReactNode
}

/** The workbench's own id, which is also a home-list entry. */
export const SELF_ID = WORKBENCH_PANEL_ID

/**
 * Live set of adopted panels.
 *
 * Registration order is stable, and the snapshot reference only changes when
 * the set does — the renderer's `useSyncExternalStore` contract.
 */
export class PanelRegistry implements ObservableSnapshot<readonly RegisteredPanel[]> {
  private readonly panels = new Map<string, RegisteredPanel>()
  private readonly listeners = new Set<() => void>()
  private snapshot: readonly RegisteredPanel[] = []

  /** @returns the current entries. */
  getSnapshot(): readonly RegisteredPanel[] {
    return this.snapshot
  }

  /**
   * Observe membership changes.
   * @param fn - invalidation callback.
   * @returns the unsubscribe function.
   */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  /**
   * Adopt one panel.
   * @param descriptor - what the panel is and how to render it.
   * @returns the disposer that withdraws it.
   */
  register(descriptor: WorkbenchPanelDescriptor): () => void {
    const entry: RegisteredPanel = { descriptor, id: descriptor.id }
    this.panels.set(descriptor.id, entry)
    this.publish()
    return () => {
      if (this.panels.get(descriptor.id) !== entry) return
      this.panels.delete(descriptor.id)
      this.publish()
    }
  }

  /** @returns one entry, if it is registered. */
  get(id: string): RegisteredPanel | undefined {
    return this.panels.get(id)
  }

  /**
   * 第一个愿意接手这条任务的面板。
   *
   * 判定留给面板自己（它知道自己该拿什么），工作台只负责问一遍。
   * @param task - 要跳过去的那条任务的身份。
   * @returns 命中的那一行，或 undefined。
   */
  findTaskOpener(task: TaskJump): RegisteredPanel | undefined {
    for (const entry of this.snapshot) {
      if (entry.descriptor.openTask === undefined) continue
      if (entry.descriptor.acceptsTask?.(task) === true) return entry
    }
    return undefined
  }

  /** Replace the snapshot and notify, only when the membership actually moved. */
  private publish(): void {
    this.snapshot = [...this.panels.values()]
    for (const listener of [...this.listeners]) listener()
  }
}

/**
 * The rows matching a search term.
 * @param panels - every row.
 * @param query - the search text.
 * @returns the matching rows, order preserved.
 */
export function filterPanels(panels: readonly PanelRow[], query: string): readonly PanelRow[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') return panels
  return panels.filter((panel) => [panel.title, panel.description ?? '', ...(panel.keywords ?? [])]
    .join(' ')
    .toLowerCase()
    .includes(needle))
}

/**
 * Turn the adopted panels plus the stored pin list into home-list rows.
 *
 * Pinned rows sort first, then declaration order, then title.
 * @param panels - the adopted panels, in registration order.
 * @param pinned - panel ids the user pinned.
 * @returns the rows the home list draws.
 */
export function panelRows(
  panels: readonly RegisteredPanel[],
  pinned: readonly string[],
): PanelRow[] {
  return panels
    .map((panel): PanelRow => {
      const { descriptor } = panel
      const description = descriptor.description?.()
      const keywords = descriptor.keywords?.()
      return {
        id: descriptor.id,
        title: descriptor.title(),
        ...(description === undefined ? {} : { description }),
        order: descriptor.order ?? 1000,
        pinned: pinned.includes(descriptor.id),
        ...(keywords === undefined ? {} : { keywords }),
        ...(descriptor.icon === undefined ? {} : { icon: descriptor.icon }),
      }
    })
    .sort((left, right) =>
      Number(right.pinned) - Number(left.pinned)
      || left.order - right.order
      || left.title.localeCompare(right.title))
}
