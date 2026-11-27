/**
 * What the model is told right after it lists the person's open tabs.
 *
 * The `bsk_tabs` description the MCP server ships is upstream text that this
 * fork contradicts: it says `borrow` "moves one of the user's tabs into the
 * Agent Window after the user confirms". A model that believes that avoids
 * `borrow` and reaches for `bsk_page navigate` instead — which really does add
 * a tab to the person's window, the exact complaint this text exists to stop.
 *
 * The description is compiled into `bsk.exe`, which the fork deliberately never
 * rebuilds (`docs/browser-skill-fork.md`), so the correction has to ride the
 * tool receipt that the model reads at the decision point: the list it calls
 * immediately before choosing between `borrow` and `navigate`.
 */

import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { tabsListGuidance } from '../src/guidance.ts'
import { guideBrowserToolFailures } from '../src/index.ts'
import { BROWSER_SKILL } from '../src/skill.ts'

/** The public name the harness exposes for one BrowserSkill tool. */
const TABS_TOOL = 'mcp__browser-skill__bsk_tabs'

/** One successful `bsk_tabs { action: 'list' }` receipt. */
const LIST_OK = {
  isError: false,
  value: { tabs: [{ tab_id: 299877944, title: '职慧AI陪练' }] },
  content: [{ type: 'text', text: '299877944  职慧AI陪练  http://localhost:5180/' }],
}

/** What one `tools/post-execute` listener receives and returns. */
type Handler = (
  exec: { readonly name: string; readonly arguments: unknown },
  result: unknown,
  next: () => Promise<unknown>,
) => Promise<unknown>

/**
 * Register the hook and hand back the listener it subscribed.
 * @returns the `tools/post-execute` listener.
 */
function hook(): Handler {
  const listeners = new Map<string, unknown>()
  const ctx = {
    on: (name: string, listener: unknown) => {
      listeners.set(name, listener)
      return () => undefined
    },
  } as unknown as Context
  guideBrowserToolFailures(ctx)
  const listener = listeners.get('tools/post-execute')
  expect(listener).toBeTypeOf('function')
  return listener as Handler
}

describe('tabsListGuidance', () => {
  it('corrects the two claims that make the model skip borrow', () => {
    const text = tabsListGuidance({ action: 'list' })
    expect(text).toBeDefined()
    // The fork borrows in place; the upstream wording says it moves the page.
    expect(text).toContain('就地接管')
    // The fork never asks; the upstream wording says it waits for confirmation.
    expect(text).toContain('不需要用户确认')
    // The move that actually hurts: opening an address that is already open.
    expect(text).toContain('navigate')
    expect(text).toContain('多出一个标签页')
  })

  it('stays out of the other tab actions', () => {
    // After a borrow the model already did the right thing; repeating the
    // lecture would be noise on every subsequent call.
    expect(tabsListGuidance({ action: 'borrow', tab_id: 1, session: 'xyvp' })).toBeUndefined()
    expect(tabsListGuidance({ action: 'close', tab_id: 1 })).toBeUndefined()
    expect(tabsListGuidance(undefined)).toBeUndefined()
    expect(tabsListGuidance('list')).toBeUndefined()
    expect(tabsListGuidance({})).toBeUndefined()
  })
})

describe('guideBrowserToolFailures after a tab list', () => {
  it('appends the borrow correction to a successful list receipt', async () => {
    const accept = { kind: 'accept' }
    const decision = (await hook()(
      { name: TABS_TOOL, arguments: { action: 'list', scope: 'all' } },
      LIST_OK,
      async () => accept,
    )) as { kind: string; content: readonly { type: string; text?: string }[] }
    expect(decision.kind).toBe('accept')
    // The list itself stays readable; the correction follows it.
    expect(decision.content).toHaveLength(2)
    expect(decision.content[0]?.text).toBe(LIST_OK.content[0]?.text)
    expect(decision.content[1]?.text).toContain('就地接管')
  })

  it('builds on content another listener already replaced', async () => {
    const replaced = { kind: 'accept', content: [{ type: 'text', text: 'replaced' }] }
    const decision = (await hook()(
      { name: TABS_TOOL, arguments: { action: 'list' } },
      LIST_OK,
      async () => replaced,
    )) as { content: readonly { type: string; text?: string }[] }
    expect(decision.content).toHaveLength(2)
    expect(decision.content[0]?.text).toBe('replaced')
    expect(decision.content[1]?.text).toContain('就地接管')
  })

  it('leaves other tab actions, tools, and servers alone', async () => {
    const handler = hook()
    const accept = { kind: 'accept' }
    const borrow = { name: TABS_TOOL, arguments: { action: 'borrow', tab_id: 299877944, session: 'xyvp' } }
    expect(await handler(borrow, LIST_OK, async () => accept)).toBe(accept)
    const page = { name: 'mcp__browser-skill__bsk_page', arguments: { action: 'navigate' } }
    expect(await handler(page, LIST_OK, async () => accept)).toBe(accept)
    const foreign = { name: 'mcp__other__bsk_tabs', arguments: { action: 'list' } }
    expect(await handler(foreign, LIST_OK, async () => accept)).toBe(accept)
  })

  it('never replaces a decision that carries a structured value', async () => {
    // `accept` has two shapes: content override and value override. Adding
    // content to the value shape would drop the value PTC programs read.
    const withValue = { kind: 'accept', value: { tabs: [] } }
    const decision = await hook()(
      { name: TABS_TOOL, arguments: { action: 'list' } },
      LIST_OK,
      async () => withValue,
    )
    expect(decision).toBe(withValue)
  })

  it('still carries the extension steps for failures', async () => {
    const noBrowser = JSON.stringify({
      code: 'no_browser_connected',
      message: 'no browser is connected to the daemon',
      exit_code: 1,
    })
    const failed = {
      isError: true,
      content: [{ type: 'text', text: noBrowser }],
      error: { message: 'no browser is connected to the daemon' },
    }
    const decision = (await hook()(
      { name: TABS_TOOL, arguments: { action: 'list' } },
      failed,
      async () => ({ kind: 'accept' }),
    )) as { content: readonly { type: string; text?: string }[] }
    // Two blocks: the failure text and the repair steps, never the borrow text.
    expect(decision.content).toHaveLength(2)
    expect(decision.content[1]?.text).toContain('加载解压缩的扩展')
  })
})

describe('bundled skill', () => {
  it('contradicts the stale tool description where the model reads it', () => {
    expect(BROWSER_SKILL.content).toContain('上游旧文案')
    expect(BROWSER_SKILL.content).toContain('就地接管')
  })

  it('warns against navigating to a page that is already open', () => {
    expect(BROWSER_SKILL.content).toContain('不要用 `navigate`')
    expect(BROWSER_SKILL.content).toContain('多出一个标签页')
  })
})
