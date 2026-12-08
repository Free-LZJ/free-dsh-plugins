/**
 * One provider, several browsers: the menu has to show every connected window
 * instead of refusing to choose one. A session drives exactly one browser, so
 * each row's ref must carry the session of the window it came from.
 */

import { describe, expect, it } from 'vitest'
import { browserLabel, browserMentionProvider } from '../src/browser-mention.ts'
import type { BrowserTabs, BskMcpChannel } from '../src/mcp-tabs.ts'

/** A channel that answers with fixed per-browser tabs. */
function channel(answers: readonly BrowserTabs[]): BskMcpChannel {
  return {
    async listTabsPerBrowser() {
      return answers
    },
  } as unknown as BskMcpChannel
}

const chrome: BrowserTabs = {
  browser: { instanceId: 'a-chrome', name: 'chrome', connectedAtMs: 1 },
  session: 'sess-chrome',
  tabs: [
    { tabId: 11, title: 'Jira board', url: 'https://jira.example.com/board', active: false },
    { tabId: 12, title: 'Empty', url: 'about:blank', active: false },
  ],
}

const edge: BrowserTabs = {
  browser: { instanceId: 'b-edge', name: 'edge', connectedAtMs: 2 },
  session: 'sess-edge',
  tabs: [
    { tabId: 21, title: 'Designer', url: 'https://app.example.com/page/designer', active: true },
  ],
}

describe('browserLabel', () => {
  it('names the browser families the person knows', () => {
    expect(browserLabel('chrome')).toBe('Chrome')
    expect(browserLabel('edge')).toBe('Edge')
  })

  it('falls back to the generic heading for an unnamed family', () => {
    expect(browserLabel('')).toBe('浏览器')
  })
})

describe('browserMentionProvider', () => {
  it('section every row by its browser and keep the driving session in the ref', async () => {
    const provider = browserMentionProvider(channel([chrome, edge]))
    const items = await provider.candidates('', new AbortController().signal)
    expect(items.map(item => [item.section, item.ref])).toEqual([
      ['Chrome', 'browser:11#sess-chrome'],
      ['Edge', 'browser:21#sess-edge'],
    ])
  })

  it('drops the scratch tab a session opens for itself', async () => {
    const provider = browserMentionProvider(channel([chrome, edge]))
    const items = await provider.candidates('', new AbortController().signal)
    expect(items.some(item => item.label === 'Empty')).toBe(false)
  })

  it('filters by title or url across every browser', async () => {
    const provider = browserMentionProvider(channel([chrome, edge]))
    const items = await provider.candidates('designer', new AbortController().signal)
    expect(items.map(item => item.label)).toEqual(['Designer'])
  })

  it('answers nothing when no browser has a usable tab', async () => {
    const provider = browserMentionProvider(channel([
      { ...chrome, tabs: [] },
    ]))
    expect(await provider.candidates('', new AbortController().signal)).toEqual([])
  })

  it('translates a channel failure into the repair sentence', async () => {
    const failing = {
      async listTabsPerBrowser(): Promise<readonly BrowserTabs[]> {
        throw new Error('browser-use: bsk is running, but no browser is connected to the daemon')
      },
    } as unknown as BskMcpChannel
    await expect(browserMentionProvider(failing).candidates('', new AbortController().signal))
      .rejects.toThrow(/没有浏览器连上来/)
  })
})
