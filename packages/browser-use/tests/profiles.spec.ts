/**
 * 「另开一个浏览器 profile」这条路径的行为：挑通道、拼参数、等扩展连上来、
 * 关掉时连带收尸。
 *
 * 这里不启动真浏览器（CI 上没有 Windows / Edge）：进程、实例枚举、文件系统全部
 * 走注入点。真正需要真浏览器才能确认的部分（扩展能否加载、daemon 是否认这条实例）
 * 由 docs/browser-skill-fork.md 里的实测记录覆盖。
 */

import { describe, expect, it, vi } from 'vitest'
import type { BrowserChannel } from '../src/profiles/contract.ts'
import { BrowserProfileHost } from '../src/profiles/launch.ts'
import { BrowserChannelRegistry } from '../src/profiles/registry.ts'
import { chromeChannel, chromiumChannel, edgeChannel } from '../src/profiles/channels.ts'

/** A registry holding the three built-in channels. */
function channelSet(): BrowserChannelRegistry {
  const channels = new BrowserChannelRegistry()
  channels.register(edgeChannel)
  channels.register(chromeChannel)
  channels.register(chromiumChannel)
  return channels
}

/** A channel that claims one executable that exists on every platform. */
const fakeChannel: BrowserChannel = {
  id: 'fake',
  label: 'Fake',
  candidates: () => ['C:\\fake\\browser.exe'],
}

/**
 * A host that never touches the real machine.
 * @param options - what to override.
 */
function fixture(options: {
  existing?: readonly string[]
  spawned?: number
  instances?: readonly (readonly string[])[]
  waitMs?: number
  /** 让前 N 次删目录失败，用来看重试有没有真的发生。 */
  removeFails?: number
  /** 让所有删除都失败（目录被占用的最坏情况）。 */
  removeAlwaysFails?: boolean
  killFails?: number
} = {}) {
  const existing = new Set(options.existing ?? ['C:\\fake\\browser.exe'])
  const spawnCalls: { executable: string; args: readonly string[] }[] = []
  const killed: number[] = []
  const sleeps: number[] = []
  const removeAttempts: string[] = []
  let removeFailuresLeft = options.removeFails ?? 0
  let killFailuresLeft = options.killFails ?? 0
  // The first call is the "before" snapshot, so an empty one keeps the new
  // instance interesting in every test that does not say otherwise.
  const instances = [...(options.instances ?? [[], ['inst-1']])]
  let instanceCalls = 0
  const channels = channelSet()
  channels.register(fakeChannel)
  const host = new BrowserProfileHost({
    channels,
    extensionDir: 'C:\\ext',
    platform: 'win32',
    exists: path => existing.has(path),
    spawn: (executable, args) => {
      spawnCalls.push({ executable, args })
      return { pid: options.spawned ?? 4242, unref: () => undefined }
    },
    kill: pid => {
      if (killFailuresLeft-- > 0) throw new Error('cannot verify process ownership')
      killed.push(pid)
    },
    listInstances: async () => {
      const value = instances[Math.min(instanceCalls, instances.length - 1)] ?? []
      instanceCalls += 1
      return value
    },
    ensureDir: async () => undefined,
    remove: async dir => {
      removeAttempts.push(dir)
      if (options.removeAlwaysFails || removeFailuresLeft > 0) {
        removeFailuresLeft -= 1
        throw new Error('EBUSY: resource busy or locked')
      }
    },
    tmpdir: () => 'C:\\tmp',
    homedir: () => 'C:\\home',
    waitMs: options.waitMs ?? 1000,
    pollMs: 1,
    sleep: async ms => { sleeps.push(ms) },
    now: (() => {
      let clock = 0
      return () => { clock += 10; return clock }
    })(),
  })
  return { host, spawnCalls, killed, sleeps, removeAttempts }
}

describe('browser channel registry', () => {
  it('keeps registration order and refuses a duplicate id', () => {
    const channels = channelSet()
    expect(channels.list().map(channel => channel.id)).toEqual(['edge', 'chrome', 'chromium'])
    expect(channels.get('edge')).toBe(edgeChannel)
    expect(channels.get('nope')).toBeUndefined()
    expect(() => { channels.register(edgeChannel) }).toThrow(/通道 id 重复/)
  })

  it('offers the platform install paths, and none for Chromium on Windows', () => {
    expect(edgeChannel.candidates('win32').every(path => path.endsWith('msedge.exe'))).toBe(true)
    expect(chromeChannel.candidates('win32').every(path => path.endsWith('chrome.exe'))).toBe(true)
    expect(chromiumChannel.candidates('win32')).toEqual([])
    expect(edgeChannel.candidates('darwin').length).toBe(1)
    expect(chromiumChannel.candidates('linux').length).toBeGreaterThan(0)
  })
})

describe('BrowserProfileHost.launch', () => {
  it('serializes simultaneous launches so each gets its own daemon instance', async () => {
    const channels = new BrowserChannelRegistry()
    channels.register(fakeChannel)
    const instances: string[] = []
    const host = new BrowserProfileHost({
      channels, extensionDir: 'C:\\ext', exists: () => true,
      ensureDir: async () => {},
      listInstances: async () => [...instances],
      spawn: () => {
        instances.push(`instance-${instances.length + 1}`)
        return { pid: instances.length, unref() {} }
      },
    })
    const [first, second] = await Promise.all([host.launch(), host.launch()])
    expect([first.instance_id, second.instance_id]).toEqual(['instance-1', 'instance-2'])
    expect(host.list()).toEqual([first, second])
  })

  it('keeps an ambiguous new process closable instead of claiming an unrelated instance', async () => {
    const f = fixture({ instances: [[], ['inst-1', 'inst-2']] })
    await expect(f.host.launch()).rejects.toThrow(/无法确认实例归属/)
    expect(f.host.list()).toMatchObject([{ instance_id: '', pid: 4242 }])
    await expect(f.host.launch()).rejects.toThrow(/关闭上次未连接/)
    expect(f.spawnCalls).toHaveLength(1)
    await expect(f.host.close({ pid: 4242 })).resolves.toMatchObject({ pid: 4242 })
  })

  it('continues the launch queue after a request fails before spawning', async () => {
    const f = fixture()
    const bad = f.host.launch({ channel: 'missing' })
    const good = f.host.launch()
    await expect(bad).rejects.toThrow(/没有这个浏览器通道/)
    await expect(good).resolves.toMatchObject({ instance_id: 'inst-1' })
  })

  it('disposes a process still waiting for its extension and does not start queued launches', async () => {
    const channels = new BrowserChannelRegistry()
    channels.register(fakeChannel)
    let finishList: (ids: readonly string[]) => void = () => {}
    let spawned = 0
    const killed: number[] = []
    const host = new BrowserProfileHost({
      channels, extensionDir: 'C:\\ext', exists: () => true,
      ensureDir: async () => {}, remove: async () => {},
      listInstances: async () => spawned === 0 ? [] : new Promise(resolve => { finishList = resolve }),
      spawn: () => ({ pid: ++spawned, unref() {} }),
      kill: pid => { killed.push(pid) },
    })
    const pending = host.launch().catch((error: unknown) => error)
    const queued = host.launch().catch((error: unknown) => error)
    await vi.waitFor(() => { expect(spawned).toBe(1) })
    host.disposeAll()
    finishList(['instance-1'])
    expect(await pending).toBeInstanceOf(Error)
    expect(await queued).toBeInstanceOf(Error)
    expect(killed).toEqual([1])
    expect(host.list()).toEqual([])
    expect(spawned).toBe(1)
  })

  it('starts a temporary profile with the extension and waits for the new instance', async () => {
    const f = fixture({ instances: [[], ['inst-7']] })
    const instance = await f.host.launch({ url: 'http://127.0.0.1:8899/' })

    expect(instance).toMatchObject({
      instance_id: 'inst-7',
      channel: 'fake',
      executable: 'C:\\fake\\browser.exe',
      pid: 4242,
      url: 'http://127.0.0.1:8899/',
    })
    expect(instance.profile_dir.startsWith('C:\\tmp\\dsh-bsk-profile-')).toBe(true)
    const args = f.spawnCalls[0]!.args
    expect(args).toContain(`--user-data-dir=${instance.profile_dir}`)
    expect(args).toContain('--load-extension=C:\\ext')
    expect(args).toContain('--no-first-run')
    expect(args).toContain('--no-default-browser-check')
    expect(args.at(-1)).toBe('http://127.0.0.1:8899/')
    expect(f.host.list()).toEqual([instance])
  })

  it('polls until the instance shows up instead of accepting one that was already there', async () => {
    const f = fixture({ instances: [['inst-1'], ['inst-1'], ['inst-1', 'inst-2']] })
    const instance = await f.host.launch()
    expect(instance.instance_id).toBe('inst-2')
    // One poll happened before it showed up — and it never took `inst-1` instead.
    expect(f.sleeps.length).toBe(1)
  })

  it('uses a named persistent directory under ~/.bsk/profiles', async () => {
    const f = fixture()
    const instance = await f.host.launch({ profile: 'persistent', name: 'work' })
    expect(instance.profile_dir).toBe('C:\\home\\.bsk\\profiles\\work')
  })

  it.each(['../Default', '..\\Default', '..', '.', 'work/child', 'work.'])('rejects a profile name that can escape its folder: %s', async name => {
    const f = fixture()
    await expect(f.host.launch({ profile: 'persistent', name })).rejects.toThrow(/文件夹名/)
    expect(f.spawnCalls).toEqual([])
  })

  it('adds --headless=new and defaults the url to about:blank', async () => {
    const f = fixture()
    await f.host.launch({ headless: true })
    const args = f.spawnCalls[0]!.args
    expect(args).toContain('--headless=new')
    expect(args.at(-1)).toBe('about:blank')
  })

  it('refuses an unknown channel by listing the ones it knows', async () => {
    const f = fixture()
    await expect(f.host.launch({ channel: 'opera' })).rejects.toThrow(/opera[\s\S]*edge \/ chrome \/ chromium/)
    expect(f.spawnCalls).toEqual([])
  })

  it('refuses when no channel has an installed executable', async () => {
    const f = fixture({ existing: [] })
    await expect(f.host.launch()).rejects.toThrow(/没找到可用的浏览器/)
    expect(f.spawnCalls).toEqual([])
  })

  it('explains that brand-name Chrome ignores --load-extension when the chrome channel times out', async () => {
    const f = fixture({
      existing: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
      instances: [[]],
      waitMs: 20,
    })
    await expect(f.host.launch({ channel: 'chrome' })).rejects.toThrow(/Chrome 137[\s\S]*Edge/)
  })

  it('says the platform has no known install location when a channel lists no candidates', async () => {
    // Chromium on Windows: candidates() is empty on purpose (no official location).
    const f = fixture({ existing: [] })
    await expect(f.host.launch({ channel: 'chromium' })).rejects.toThrow(/这个平台没有已知的安装位置/)
    expect(f.spawnCalls).toEqual([])
  })

  it('reports the pid and keeps it closable when the extension never connects', async () => {
    const f = fixture({ instances: [[]], waitMs: 20 })
    await expect(f.host.launch()).rejects.toThrow(/pid 4242[\s\S]*没连上 daemon/)
    // The process exists even though it never joined the daemon: close must still work.
    const closed = await f.host.close({ pid: 4242 })
    expect(closed).toEqual({
      pid: 4242,
      profile_dir: expect.stringMatching(/dsh-bsk-profile-/),
      profile_removed: true,
    })
    expect(f.killed).toEqual([4242])
  })
})

describe('BrowserProfileHost.close', () => {
  it('keeps the instance and directory when process ownership cannot be checked', async () => {
    const f = fixture({ killFails: 1 })
    const instance = await f.host.launch()
    await expect(f.host.close({ instance_id: instance.instance_id })).rejects.toThrow(/ownership/)
    expect(f.host.list()).toEqual([instance])
    expect(f.removeAttempts).toEqual([])
    await expect(f.host.close({ instance_id: instance.instance_id })).resolves.toMatchObject({ profile_removed: true })
  })

  it('kills the process and reports what it closed', async () => {
    const f = fixture()
    const instance = await f.host.launch()
    const closed = await f.host.close({ instance_id: instance.instance_id })
    expect(closed).toEqual({
      instance_id: instance.instance_id,
      pid: 4242,
      profile_dir: instance.profile_dir,
      profile_removed: true,
    })
    expect(f.killed).toEqual([4242])
    expect(f.host.list()).toEqual([])
    // A second close is a no-op rather than a second kill.
    expect(await f.host.close({ instance_id: instance.instance_id })).toBeUndefined()
    expect(f.killed).toEqual([4242])
  })

  it('closes by pid and tolerates unknown targets', async () => {
    const f = fixture()
    await f.host.launch()
    expect(await f.host.close({ pid: 4242 })).toMatchObject({ pid: 4242 })
    expect(await f.host.close({ pid: 999 })).toBeUndefined()
    expect(f.killed).toEqual([4242])
  })

  it('retries removing a temporary profile the browser still had locked', async () => {
    const f = fixture({ removeFails: 2 })
    const instance = await f.host.launch()
    const closed = await f.host.close({ instance_id: instance.instance_id })
    expect(closed?.profile_removed).toBe(true)
    expect(f.removeAttempts).toEqual([instance.profile_dir, instance.profile_dir, instance.profile_dir])
  })

  it('reports a temporary profile it could not remove instead of pretending it is clean', async () => {
    const f = fixture({ removeAlwaysFails: true })
    const instance = await f.host.launch()
    const closed = await f.host.close({ instance_id: instance.instance_id })
    expect(closed).toMatchObject({ profile_dir: instance.profile_dir, profile_removed: false })
  })

  it('disposeAll kills everything it started', async () => {
    const f = fixture({ instances: [[], ['inst-1'], ['inst-1'], ['inst-2']] })
    await f.host.launch()
    await f.host.launch()
    f.host.disposeAll()
    expect(f.killed).toEqual([4242, 4242])
    expect(f.host.list()).toEqual([])
  })
})
