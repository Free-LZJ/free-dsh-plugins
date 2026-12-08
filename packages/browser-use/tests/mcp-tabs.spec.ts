/**
 * 会话归属的两个纯函数。
 *
 * 插件里有两个 `bsk mcp` 子进程（工具的、`@` 菜单的）。它们共用同一个 caller scope
 * 之后，菜单这份要先问「这个 scope 上已经有会话了吗」，有就采纳、没有才新开——否则
 * 一份 Host 会留下两个会话，其中一个常驻不退。这里钉住的就是那两个判定：账本答复里
 * 哪个字段算会话 id，哪些报错说明缓存的那个会话已经没了。
 */

import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { BskMcpChannel, isStaleSessionFailure, parseBrowsers, sessionFromLedger } from '../src/mcp-tabs.ts'

describe('sessionFromLedger', () => {
  it('reads the session id a bound scope answers with', () => {
    expect(sessionFromLedger({ session_id: 'jbte', frozen: false })).toBe('jbte')
  })

  it('answers nothing when the scope has no session', () => {
    expect(sessionFromLedger({ frozen: false, pending_unknown: [], recent: [] })).toBeUndefined()
    expect(sessionFromLedger({ session_id: '' })).toBeUndefined()
    expect(sessionFromLedger({ session_id: null })).toBeUndefined()
    expect(sessionFromLedger({ session_id: 42 })).toBeUndefined()
  })
})

describe('isStaleSessionFailure', () => {
  it('recognises a session that ended under the menu', () => {
    expect(isStaleSessionFailure(
      "browser-use: bsk_tabs: session 'bqcg' in scope 'scope:dsh-host-1' has ended (session_stopped)",
    )).toBe(true)
    expect(isStaleSessionFailure(
      "browser-use: bsk_tabs: no active session in scope 'scope:dsh-host-1'; run 'bsk open <url>' first (or pass --session <id>)",
    )).toBe(true)
    expect(isStaleSessionFailure(
      'browser-use: bsk_tabs: the session previously bound to this scope has ended',
    )).toBe(true)
  })

  it('leaves failures a retry cannot fix alone', () => {
    expect(isStaleSessionFailure('browser-use: bsk_tabs: tab 123 not found')).toBe(false)
    expect(isStaleSessionFailure(
      'browser-use: bsk_tabs: tab_borrow: tab 7 belongs to another session\'s Agent Window',
    )).toBe(false)
    expect(isStaleSessionFailure('browser-use: bsk_tabs: bsk_tabs timed out after 8000ms')).toBe(false)
    expect(isStaleSessionFailure('browser-use: channel disposed')).toBe(false)
  })
})
describe('parseBrowsers', () => {
  it('orders instances by when they connected, not by the daemon\'s serialization', () => {
    expect(parseBrowsers({
      browsers: [
        { instance_id: 'edge-2', browser_name: 'edge', connected_at_ms: 200 },
        { instance_id: 'chrome-1', browser_name: 'chrome', connected_at_ms: 100 },
      ],
    }).map(browser => browser.instanceId)).toEqual(['chrome-1', 'edge-2'])
  })

  it('drops rows a session cannot be started on', () => {
    expect(parseBrowsers({
      browsers: [
        { instance_id: '', browser_name: 'chrome' },
        { browser_name: 'edge' },
        null,
        'junk',
        { instance_id: 'ok', browser_name: 'chrome' },
      ],
    }).map(browser => browser.instanceId)).toEqual(['ok'])
  })

  it('keeps a family-less instance addressable', () => {
    expect(parseBrowsers({ browsers: [{ instance_id: 'x' }] })[0])
      .toEqual({ instanceId: 'x', name: 'browser', connectedAtMs: 0 })
  })

  it('answers nothing for a payload without browsers', () => {
    expect(parseBrowsers({})).toEqual([])
    expect(parseBrowsers({ browsers: 'nope' })).toEqual([])
  })
})

/** One JSON-RPC call a fake server was asked to answer. */
interface FakeCall {
  readonly name?: string
  readonly arguments?: Record<string, unknown>
}

/**
 * A `bsk mcp` that exists only in this file.
 *
 * The real one needs a daemon, an extension and a person's browser; what the
 * channel actually decides — keep the child, or throw it away — is driven by the
 * answers alone, so the transport is the only part worth faking.
 */
class FakeChild extends EventEmitter {
  readonly pid = 4242
  killed = false
  readonly writes: string[] = []
  readonly stdin = {
    write: (line: string): void => {
      this.writes.push(line)
      this.#answer(line)
    },
  }
  readonly stdout = new EventEmitter()
  readonly stderr = new EventEmitter()

  constructor(private readonly reply: (call: FakeCall) => Record<string, unknown>) {
    super()
    queueMicrotask(() => { this.emit('spawn') })
  }

  kill(): boolean {
    this.killed = true
    this.emit('exit', 0)
    return true
  }

  #answer(line: string): void {
    const message = JSON.parse(line) as { id?: number, method?: string, params?: FakeCall }
    if (typeof message.id !== 'number') return
    const result = message.method === 'initialize'
      ? { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'fake' } }
      : {
        content: [{ type: 'text', text: JSON.stringify(this.reply(message.params ?? {})) }],
        isError: false,
      }
    this.stdout.emit('data', Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n'))
  }
}

describe('BskMcpChannel 的自愈', () => {
  it('丢掉了「没有浏览器」的子进程，下一次重新拉起一个', async () => {
    let spawns = 0
    const children: FakeChild[] = []
    const spawnProcess = (() => {
      spawns += 1
      const round = spawns
      const child = new FakeChild((call) => {
        if (call.name === 'bsk_session' && call.arguments?.['action'] === 'browsers') {
          // 第一轮：这个子进程的视角里没有浏览器，和线上那次一模一样。
          return round === 1
            ? { browsers: [] }
            : { browsers: [{ instance_id: 'chrome-1', browser_name: 'chrome', connected_at_ms: 1 }] }
        }
        if (call.name === 'bsk_ledger') return {}
        if (call.name === 'bsk_session') return { session_id: 'aaaa' }
        if (call.name === 'bsk_tabs') return { tabs: [] }
        return {}
      })
      children.push(child)
      return child
    }) as unknown as typeof import('node:child_process').spawn

    const channel = new BskMcpChannel(spawnProcess)
    try {
      await expect(channel.listTabsPerBrowser(new AbortController().signal))
        .rejects.toThrow(/no browser is connected/)
      expect(children).toHaveLength(1)
      expect(children[0]?.killed).toBe(true)

      const answers = await channel.listTabsPerBrowser(new AbortController().signal)
      expect(children).toHaveLength(2)
      expect(answers.map(answer => answer.browser.instanceId)).toEqual(['chrome-1'])
    } finally {
      channel.dispose()
    }
  })
})
