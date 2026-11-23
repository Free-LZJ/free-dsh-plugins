/**
 * What the model is told when the browser tools cannot reach a browser at all.
 *
 * The text below is `bsk`'s own JSON receipt (`{code, message, hint, exit_code}`),
 * which the MCP client hands over as the tool's error; the guidance keys off that
 * text, so these bodies are copied from `crates/bsk-cli`'s renderers instead of
 * being invented here.
 */

import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { EXTENSION_DIR, guideBrowserToolFailures, unavailableToolGuidance } from '../src/index.ts'

/** The receipt for "daemon up, no extension attached" — the common first run. */
const NO_BROWSER = JSON.stringify({
  code: 'no_browser_connected',
  message: 'no browser is connected to the daemon',
  hint: 'open the browser-skill extension in your browser and wait for the popup to show "connected"',
  exit_code: 1,
})

/** The receipt for "bsk cannot start its daemon inside the desktop app". */
const BROKEN_DAEMON = JSON.stringify({
  code: 'daemon_unavailable',
  message: 'ensure daemon is running: daemon process still belongs to a Job Object after breakaway',
  exit_code: 1,
})

/** What one `tools/post-execute` listener receives and returns. */
type Handler = (
  exec: { readonly name: string },
  result: unknown,
  next: () => Promise<unknown>,
) => Promise<unknown>

/**
 * Build a context that answers exactly the one call `guideBrowserToolFailures` makes.
 * @returns the fake context and the listeners it recorded by event name.
 */
function bench(): { readonly ctx: Context; readonly listeners: Map<string, unknown> } {
  const listeners = new Map<string, unknown>()
  const ctx = {
    on: (name: string, listener: unknown) => {
      listeners.set(name, listener)
      return () => undefined
    },
  } as unknown as Context
  return { ctx, listeners }
}

/**
 * Register the hook and hand back the listener it subscribed.
 * @returns the `tools/post-execute` listener.
 */
function hook(): Handler {
  const b = bench()
  guideBrowserToolFailures(b.ctx)
  const listener = b.listeners.get('tools/post-execute')
  expect(listener).toBeTypeOf('function')
  return listener as Handler
}

describe('unavailableToolGuidance', () => {
  it('carries the loading steps for a detached extension', () => {
    const text = unavailableToolGuidance(NO_BROWSER)
    expect(text).toBeDefined()
    expect(text).toContain('本插件自带')
    expect(text).toContain(EXTENSION_DIR)
    expect(text).toContain('edge://extensions')
    expect(text).toContain('chrome://extensions')
    expect(text).toContain('开发人员模式')
    expect(text).toContain('加载解压缩的扩展')
    expect(text).toContain('停用')
    expect(text).toContain('重试')
  })

  it('stays out of the failures the model can handle itself', () => {
    expect(unavailableToolGuidance('element not found: @e12')).toBeUndefined()
    expect(unavailableToolGuidance('wait for element timed out after 10000 ms')).toBeUndefined()
    // "not found" is also the executable branch; a page's wording must not load it.
    expect(unavailableToolGuidance('bsk: click: element not found')).toBeUndefined()
  })

  it('keeps the loading steps behind a broken runtime', () => {
    const text = unavailableToolGuidance(BROKEN_DAEMON)
    expect(text).toBeDefined()
    expect(text).toContain('bsk 运行时没跑起来')
    expect(text).toContain('加载解压缩的扩展')
  })
})

describe('guideBrowserToolFailures', () => {
  it('appends the guidance to a failed browser-tool receipt', async () => {
    const accept = { kind: 'accept' }
    const result = {
      isError: true,
      content: [{ type: 'text', text: NO_BROWSER }],
      error: { message: 'browser-use: bsk_session: no browser is connected to the daemon' },
    }
    const decision = await hook()({ name: 'mcp__browser-skill__bsk_session' }, result, async () => accept) as {
      kind: string
      content: readonly { type: string; text?: string }[]
    }
    expect(decision.kind).toBe('accept')
    // The original receipt stays readable; the steps are added after it.
    expect(decision.content).toHaveLength(2)
    expect(decision.content[0]?.text).toBe(NO_BROWSER)
    expect(decision.content[1]?.text).toContain(EXTENSION_DIR)
  })

  it('builds on content another listener already replaced', async () => {
    const result = {
      isError: true,
      content: [{ type: 'text', text: NO_BROWSER }],
      error: { message: 'browser-use: bsk_session: no browser is connected to the daemon' },
    }
    const replaced = { kind: 'accept', content: [{ type: 'text', text: 'replaced' }] }
    const decision = await hook()({ name: 'mcp__browser-skill__bsk_session' }, result, async () => replaced) as {
      content: readonly { type: string; text?: string }[]
    }
    expect(decision.content).toHaveLength(2)
    expect(decision.content[0]?.text).toBe('replaced')
  })

  it('leaves successes, page failures, and other servers alone', async () => {
    const handler = hook()
    const accept = { kind: 'accept' }
    const stale = {
      isError: true,
      content: [{ type: 'text', text: 'element not found: @e12' }],
      error: { message: 'element not found: @e12' },
    }
    expect(await handler({ name: 'mcp__browser-skill__bsk_interact' }, stale, async () => accept)).toBe(accept)
    expect(await handler({ name: 'mcp__browser-skill__bsk_page' }, { isError: false, value: null, content: [] }, async () => accept)).toBe(accept)
    expect(await handler({ name: 'mcp__other__do' }, stale, async () => accept)).toBe(accept)
  })

  it('does not overrule a listener that blocked the result', async () => {
    const block = { kind: 'block', feedback: [] }
    const result = {
      isError: true,
      content: [{ type: 'text', text: NO_BROWSER }],
      error: { message: 'no browser is connected to the daemon' },
    }
    expect(await hook()({ name: 'mcp__browser-skill__bsk_page' }, result, async () => block)).toBe(block)
  })
})
