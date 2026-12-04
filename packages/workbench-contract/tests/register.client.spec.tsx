// @vitest-environment jsdom
/**
 * The workbench contract at the boundary it exists for: who owns the panel seat.
 *
 * @module @free-lzj/dsh-workbench-contract/tests/register
 */

import type { Context, Fiber } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import {
  useWorkbenchPanel,
  type WorkbenchPanelDescriptor,
  type StandalonePanelOptions,
} from '../src/index.ts'
import { bench, type ConsoleBench } from './support/bench.ts'

/** A component stand-in: the contract never renders, it only registers. */
const Panel = (): null => null
const ReplacementPanel = (): null => null
const Icon = (): null => null

/** What every adopting plugin passes. */
function fixtures(
  render: WorkbenchPanelDescriptor['render'] = Panel,
  title = '邮件',
): { descriptor: WorkbenchPanelDescriptor; fallback: StandalonePanelOptions } {
  return {
    descriptor: {
      id: 'mail',
      title: () => title,
      description: () => '读邮件',
      order: 20,
      render,
    },
    fallback: { locale: 'panel.mail', order: 40, label: () => '邮件', Icon },
  }
}

/**
 * Mount a plugin that adopts the contract.
 * @param suite - the bench.
 * @returns the fiber, so a spec can unload the adopter.
 */
async function mountAdopter(
  suite: ConsoleBench,
  render: WorkbenchPanelDescriptor['render'] = Panel,
  title = '邮件',
): Promise<Fiber> {
  const { descriptor, fallback } = fixtures(render, title)
  return suite.mount((ctx: Context) => {
    useWorkbenchPanel(ctx, descriptor, fallback)
  })
}

describe('workbench contract', () => {
  it('keeps the classic panel when no workbench is composed', async () => {
    const suite = await bench()
    await mountAdopter(suite)
    expect(suite.mainKeys()).toEqual(['mail'])
    expect(suite.sidebarIds()).toEqual(['mail'])
  })

  it('replaces the previous owner before a repeated load registers its seats', async () => {
    const suite = await bench()
    const first = await mountAdopter(suite)
    const second = await mountAdopter(suite, ReplacementPanel)

    const main = suite.slots.entries('main')
    const sidebar = suite.slots.entries('sidebar.panellist')
    expect(main).toHaveLength(1)
    expect(main[0]?.component).toBe(ReplacementPanel)
    expect(main[0]?.options.priority).toBeUndefined()
    expect(main[0]?.registrant).toBe('main:mail')
    expect(sidebar).toHaveLength(1)
    expect(sidebar[0]?.registrant).toBe('sidebar.panellist:mail')
    expect(suite.mainKeys()).toEqual(['mail'])

    await first.dispose()
    expect(suite.slots.entries('main')[0]?.component).toBe(ReplacementPanel)
    expect(suite.sidebarIds()).toEqual(['mail'])

    await second.dispose()
    expect(suite.mainKeys()).toEqual([])
    expect(suite.sidebarIds()).toEqual([])
  })

  it('takes only the sidebar row away from a workbench that is already there', async () => {
    const suite = await bench()
    const adopted: string[] = []
    await suite.composeWorkbench({
      register: (descriptor) => {
        adopted.push((descriptor as WorkbenchPanelDescriptor).id)
        return () => {}
      },
    })
    await mountAdopter(suite)
    expect(adopted).toEqual(['mail'])
    expect(suite.mainKeys()).toEqual(['mail'])
    expect(suite.sidebarIds()).toEqual([])
  })

  it('disposes the previous workbench registration before replacing it', async () => {
    const suite = await bench()
    const events: string[] = []
    await suite.composeWorkbench({
      register: (value) => {
        const descriptor = value as WorkbenchPanelDescriptor
        events.push(`register:${descriptor.title()}`)
        return () => {
          events.push(`dispose:${descriptor.title()}`)
        }
      },
    })

    const first = await mountAdopter(suite, Panel, 'first')
    const second = await mountAdopter(suite, ReplacementPanel, 'second')
    expect(events).toEqual(['register:first', 'dispose:first', 'register:second'])
    expect(suite.mainKeys()).toEqual(['mail'])
    expect(suite.sidebarIds()).toEqual([])

    await first.dispose()
    expect(events).toEqual(['register:first', 'dispose:first', 'register:second'])
    expect(suite.mainKeys()).toEqual(['mail'])

    await second.dispose()
    expect(events).toEqual(['register:first', 'dispose:first', 'register:second', 'dispose:second'])
    expect(suite.mainKeys()).toEqual([])
    expect(suite.sidebarIds()).toEqual([])
  })

  it('hands the row over when the workbench is composed after it', async () => {
    const suite = await bench()
    await mountAdopter(suite)
    expect(suite.sidebarIds()).toEqual(['mail'])

    const adopted: string[] = []
    await suite.composeWorkbench({
      register: (descriptor) => {
        adopted.push((descriptor as WorkbenchPanelDescriptor).id)
        return () => {}
      },
    })
    expect(adopted).toEqual(['mail'])
    expect(suite.mainKeys()).toEqual(['mail'])
    expect(suite.sidebarIds()).toEqual([])
  })

  it('takes the row back when the workbench goes away', async () => {
    const suite = await bench()
    await mountAdopter(suite)
    const workbench = await suite.composeWorkbench({ register: () => () => {} })
    expect(suite.sidebarIds()).toEqual([])

    await workbench.dispose()
    expect(suite.mainKeys()).toEqual(['mail'])
    expect(suite.sidebarIds()).toEqual(['mail'])
  })

  it('withdraws every seat when the adopting plugin unloads', async () => {
    const suite = await bench()
    const fiber = await mountAdopter(suite)
    expect(suite.sidebarIds()).toEqual(['mail'])
    await fiber.dispose()
    expect(suite.mainKeys()).toEqual([])
    expect(suite.sidebarIds()).toEqual([])
  })

  it('leaves exactly one row behind whichever order the plugin and the workbench unload', async () => {
    const suite = await bench()
    const fiber = await mountAdopter(suite)
    const workbench = await suite.composeWorkbench({ register: () => () => {} })
    expect(suite.sidebarIds()).toEqual([])

    await workbench.dispose()
    await fiber.dispose()
    expect(suite.mainKeys()).toEqual([])
    expect(suite.sidebarIds()).toEqual([])
  })

  it('withdraws the panel once, however many times it is mounted and dropped', async () => {
    const suite = await bench()
    const fiber = await mountAdopter(suite)
    const workbench = await suite.composeWorkbench({ register: () => () => {} })
    await workbench.dispose()
    expect(suite.sidebarIds()).toEqual(['mail'])
    await fiber.dispose()
    expect(suite.sidebarIds()).toEqual([])
  })
})
