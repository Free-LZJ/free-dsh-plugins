/**
 * `bsk` 版本越世代时，失败回执要多说一句什么。
 *
 * 这件事没有上游报错可抄：握手被拒发生在 daemon 与扩展之间，用户看到的
 * 只是「浏览器工具不工作」。所以这里钉住的是我们自己那两句判定 —— 版本号怎么读、
 * 1.x 不啰嗦、2.x 必须同时给出降 bsk 与升插件两条路。
 */

import type { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  bskHome,
  daemonMismatchNotice,
  FORK_PROTOCOL_MAJOR,
  guideBrowserToolFailures,
  incompatibilityNotice,
  parseBskVersion,
  parseProtocolMajor,
  probeDaemonProtocol,
} from '../src/index.ts'

/** What one `tools/post-execute` listener receives and returns. */
type Handler = (
  exec: { readonly name: string },
  result: unknown,
  next: () => Promise<unknown>,
) => Promise<unknown>

/**
 * Register the hook with an explicit version notice.
 * @param versionNotice - the block the real Host derives from `bsk --version`.
 * @returns the `tools/post-execute` listener.
 */
function hook(versionNotice: () => Promise<string | undefined>): Handler {
  const listeners = new Map<string, unknown>()
  const ctx = {
    on: (name: string, listener: unknown) => {
      listeners.set(name, listener)
      return () => undefined
    },
  } as unknown as Context
  guideBrowserToolFailures(ctx, versionNotice)
  const listener = listeners.get('tools/post-execute')
  expect(listener).toBeTypeOf('function')
  return listener as Handler
}

/** A failed browser-tool result whose text the guidance does not otherwise know. */
const OPAQUE_FAILURE = {
  isError: true,
  content: [{ type: 'text', text: '{"code":"version_too_old"}' }],
  error: { message: 'bsk: handshake rejected' },
}

describe('parseBskVersion', () => {
  it('reads the plain version line', () => {
    expect(parseBskVersion('bsk 0.5.0\n')).toMatchObject({ text: '0.5.0', major: 0, minor: 5, patch: 0 })
  })

  it('reads a version wrapped in build metadata', () => {
    expect(parseBskVersion('bsk 2.0.0 (ecdee89, protocol 2.0)')).toMatchObject({
      text: '2.0.0',
      major: 2,
      minor: 0,
      patch: 0,
    })
  })

  it('reports nothing rather than guessing at unparsable output', () => {
    expect(parseBskVersion('bsk: command not found')).toBeUndefined()
  })
})

describe('incompatibilityNotice', () => {
  it('stays quiet inside the fork protocol generation', () => {
    expect(incompatibilityNotice(parseBskVersion(`bsk ${FORK_PROTOCOL_MAJOR}.0.0`))).toBeUndefined()
    expect(incompatibilityNotice(parseBskVersion(`bsk ${FORK_PROTOCOL_MAJOR}.9.9`))).toBeUndefined()
  })

  it('stays quiet when the probe could not run', () => {
    expect(incompatibilityNotice(undefined)).toBeUndefined()
  })

  it('names both repairs once bsk is past the fork generation', () => {
    const text = incompatibilityNotice(parseBskVersion('bsk 3.0.0'))
    expect(text).toBeDefined()
    // 只说「升级插件」会让人以为今天就能修好；只说「降 bsk」又和自动更新对着干。
    expect(text).toContain('BSK_AUTO_UPDATE=off')
    expect(text).toContain('DSH_BSK_PATH')
    expect(text).toContain('@free-lzj/dsh-browser-use')
    expect(text).toContain('VersionTooOld')
  })

  it('tells the user to upgrade bsk when it predates the fork generation', () => {
    const text = incompatibilityNotice(parseBskVersion('bsk 1.9.0'))
    expect(text).toBeDefined()
    // 旧世代的方向上「降/留 bsk」没有意义，只能升 bsk 或等插件换代。
    expect(text).toContain('2.x')
    expect(text).toContain('VersionTooOld')
    expect(text).not.toContain('DSH_BSK_PATH')
  })
})

describe('parseProtocolMajor', () => {
  it('reads the two-part protocol number', () => {
    expect(parseProtocolMajor('1.9')).toBe(1)
    expect(parseProtocolMajor('2.0')).toBe(2)
    expect(parseProtocolMajor(' 1.10 ')).toBe(1)
  })

  it('reports nothing for shapes the daemon never writes', () => {
    expect(parseProtocolMajor('2')).toBeUndefined()
    expect(parseProtocolMajor('')).toBeUndefined()
    expect(parseProtocolMajor('n/a')).toBeUndefined()
  })
})

describe('bskHome', () => {
  it('honours BSK_HOME, which is how bsk itself relocates', () => {
    expect(bskHome({ BSK_HOME: 'D:/alt-bsk' })).toBe('D:/alt-bsk')
  })

  it('falls back to ~/.bsk for an empty override', () => {
    expect(bskHome({ BSK_HOME: '' })).toContain('.bsk')
  })
})

describe('probeDaemonProtocol', () => {
  /** A live pid is the one running these tests; a dead one has to be impossible. */
  const DEAD_PID = 2_147_483_647

  /**
   * Build a throwaway bsk home holding one `daemon.json`.
   * @param info - the file's JSON body.
   * @returns the directory; the caller removes it.
   */
  async function fakeHome(info: unknown): Promise<string> {
    const home = await mkdtemp(join(tmpdir(), 'bsk-home-'))
    await writeFile(join(home, 'daemon.json'), JSON.stringify(info), 'utf8')
    return home
  }

  it('reads the protocol of a daemon whose pid is alive', async () => {
    const home = await fakeHome({ pid: process.pid, protocol_version: '1.9' })
    try {
      expect(await probeDaemonProtocol(home)).toEqual({ text: '1.9', major: 1 })
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('ignores a stale file whose daemon is gone', async () => {
    const home = await fakeHome({ pid: DEAD_PID, protocol_version: '2.0' })
    try {
      expect(await probeDaemonProtocol(home)).toBeUndefined()
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('ignores daemons that predate the field', async () => {
    const home = await fakeHome({ pid: process.pid })
    try {
      expect(await probeDaemonProtocol(home)).toBeUndefined()
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('reports nothing when bsk has never run', async () => {
    expect(await probeDaemonProtocol(join(tmpdir(), 'bsk-home-does-not-exist'))).toBeUndefined()
  })
})

describe('daemonMismatchNotice', () => {
  it('stays quiet inside the fork protocol generation', () => {
    expect(daemonMismatchNotice({ text: '2.0', major: FORK_PROTOCOL_MAJOR })).toBeUndefined()
    expect(daemonMismatchNotice(undefined)).toBeUndefined()
  })

  it('also flags a daemon older than the fork generation', () => {
    expect(daemonMismatchNotice({ text: '1.9', major: 1 })).toContain('VersionTooOld')
  })

  it('says the whole tool set is down, not just this page', () => {
    const text = daemonMismatchNotice({ text: '3.0', major: 3 })
    expect(text).toBeDefined()
    expect(text).toContain('VersionTooOld')
    expect(text).toContain('daemon.json')
    expect(text).toContain('BSK_AUTO_UPDATE=off')
    expect(text).toContain('DSH_BSK_PATH')
  })
})

describe('guideBrowserToolFailures version block', () => {
  it('appends the mismatch even when the failure text is otherwise unknown', async () => {
    const notice = incompatibilityNotice(parseBskVersion('bsk 3.0.0'))
    const listener = hook(async () => notice)
    const decision = { kind: 'accept', content: [{ type: 'text', text: 'original' }] }
    const out = (await listener(
      { name: 'mcp__browser-skill__bsk_session' },
      OPAQUE_FAILURE,
      async () => decision,
    )) as { content: { type: string; text: string }[] }
    expect(out.content).toHaveLength(2)
    expect(out.content[0]?.text).toBe('original')
    expect(out.content[1]?.text).toContain('VersionTooOld')
  })

  it('leaves the receipt alone when the versions agree', async () => {
    const listener = hook(async () => undefined)
    const decision = { kind: 'accept', content: [{ type: 'text', text: 'original' }] }
    const out = (await listener(
      { name: 'mcp__browser-skill__bsk_session' },
      OPAQUE_FAILURE,
      async () => decision,
    )) as { content: unknown[] }
    expect(out.content).toHaveLength(1)
  })

  it('does not pay for the probe when the call succeeded', async () => {
    let called = 0
    const listener = hook(async () => {
      called += 1
      return undefined
    })
    await listener(
      { name: 'mcp__browser-skill__bsk_session' },
      { isError: false, content: [], error: { message: 'ok' } },
      async () => ({ kind: 'accept', content: [] }),
    )
    expect(called).toBe(0)
  })
})
