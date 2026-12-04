/**
 * The two preferences the Host keeps about the home list, and the notice list it
 * keeps about itself.
 *
 * The Host deliberately holds **no catalog**: a panel is declared by its own
 * plugin's browser half, so the only panel facts here are two id lists. These
 * tests pin that split — including that an id the browser never mentioned is
 * still stored verbatim, because the Host is not the place that decides which
 * ids are real.
 *
 * @module @free-lzj/dsh-workbench/tests/workbench-host
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkbenchHost } from '../src/workbench-host.ts'
import type { WorkbenchLayout } from '../src/protocol.ts'
import { STATE_DIR } from '../src/store.ts'

/** Homes created by one test, removed afterwards. */
const homes: string[] = []

/** @returns a fresh directory this test owns. */
async function home(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-workbench-'))
  homes.push(directory)
  return directory
}

afterEach(async () => {
  for (const directory of homes.splice(0)) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

/**
 * Build a host over a temporary home.
 * @param root - the directory the preferences live below.
 * @param config - the Loader row's defaults, when a test needs more than one.
 * @returns the host.
 */
function bench(
  root: string,
  config: { channels?: () => string[]; layout?: () => WorkbenchLayout } = {},
  ctx: Context = new Context(),
): WorkbenchHost {
  return new WorkbenchHost(ctx, {
    homeDir: root,
    channels: config.channels ?? (() => ['inapp']),
    layout: config.layout ?? (() => 'grid'),
  })
}

describe('the Host state', () => {
  it('carries no panel catalog', () => {
    const host = bench('nowhere')
    expect(host.state()).toEqual({
      notices: [],
      // 待处理条目数由 Host 算，界面不自己数——所以它也在状态里。
      awaiting: 0,
      availableChannels: [],
      layout: 'grid',
      // 布局的选择是内存状态，所以「上次停在哪一页」由这里记着。
      currentView: 'board',
      pinned: [],
      // 没接会话服务时首页只是少一块，不是坏掉。
      running: [],
      // 没接台账时执行体页是空的，同样不是坏掉。
      runs: [],
      hiddenSessionIds: [],
      hiddenWorkspaceIds: [],
      // 还没做过任何自动化的事。
      log: [],
      revision: 0,
    })
  })

  it('reports the channels it implements and which are on', () => {
    const host = bench('nowhere')
    host.channels.register({ id: 'inapp', plan: () => true, deliver: () => Promise.resolve(true) })
    host.channels.register({ id: 'sound', plan: () => true, deliver: () => Promise.resolve(true) })
    expect(host.state().availableChannels).toEqual([
      { id: 'inapp', enabled: true },
      { id: 'sound', enabled: false },
    ])
  })

  it('stores an id it has never seen, because the browser knows which ids exist', async () => {
    const host = bench(await home())
    await host.setPinned('plugin:nobody-declared-this', true)
    expect(host.state().pinned).toEqual(['plugin:nobody-declared-this'])
  })

  it('advances the revision on every change and pushes the new state', async () => {
    const host = bench(await home())
    await host.ready
    const seen: number[] = []
    host.subscribe((event) => {
      if (event.type === 'state') seen.push(event.state.revision)
    })
    await host.setPinned('a', true)
    await host.setPinned('b', true)
    expect(seen).toEqual([2, 3])
    expect(host.state().revision).toBe(3)
  })

  it('drops the notice list but keeps the preference', async () => {
    const host = bench(await home())
    await host.setPinned('a', true)
    await host.notify({ title: '一条' })
    host.clearNotices()
    const state = host.state()
    expect(state.notices).toEqual([])
    expect(state.pinned).toEqual(['a'])
  })
})

describe('preferences on disk', () => {
  it('survives a restart', async () => {
    const root = await home()
    await bench(root).setPinned('mail', true)

    const second = bench(root)
    await second.ready
    expect(second.state().pinned).toEqual(['mail'])
  })

  it('queues every preference change behind the initial read', async () => {
    const root = await home()
    const first = bench(root, { channels: () => ['inapp', 'sound'] })
    first.channels.register({ id: 'inapp', plan: () => true, deliver: () => Promise.resolve(true) })
    first.channels.register({ id: 'sound', plan: () => true, deliver: () => Promise.resolve(true) })
    await first.setPinned('mail', true)
    await first.setChannels(['inapp'])

    // A fresh host starts empty and reads asynchronously. Changes made before that
    // read must merge onto the saved document instead of overwriting it.
    const second = bench(root, { channels: () => ['inapp', 'sound'] })
    second.channels.register({ id: 'inapp', plan: () => true, deliver: () => Promise.resolve(true) })
    second.channels.register({ id: 'sound', plan: () => true, deliver: () => Promise.resolve(true) })
    await Promise.all([
      second.setPinned('other', true),
      second.setView('runs'),
      second.setLayout('list'),
      second.setChannels(['sound']),
    ])
    await second.ready
    expect(second.preferences()).toEqual({
      pinned: ['mail', 'other'],
      currentView: 'runs',
      layout: 'list',
      channels: ['sound'],
    })
  })

  it('serializes concurrent preference changes in call order', async () => {
    const root = await home()
    const host = bench(root, { channels: () => ['inapp', 'sound'] })
    host.channels.register({ id: 'inapp', plan: () => true, deliver: () => Promise.resolve(true) })
    host.channels.register({ id: 'sound', plan: () => true, deliver: () => Promise.resolve(true) })
    await host.ready

    await Promise.all([
      host.setPinned('first', true),
      host.setPinned('second', true),
      host.setView('runs'),
      host.setLayout('compact'),
      host.setChannels(['sound']),
      host.setPinned('first', false),
    ])

    expect(host.preferences()).toEqual({
      pinned: ['second'],
      currentView: 'runs',
      layout: 'compact',
      channels: ['sound'],
    })
    expect(JSON.parse(await readFile(join(root, STATE_DIR, 'prefs.json'), 'utf8'))).toEqual(host.preferences())
  })

  it('falls back to empty rather than failing on a hand-edited file', async () => {
    const root = await home()
    await mkdir(join(root, STATE_DIR), { recursive: true })
    await writeFile(join(root, STATE_DIR, 'prefs.json'), '{ oops', 'utf8')
    const host = bench(root)
    await host.ready
    expect(host.preferences()).toEqual({ pinned: [] })
  })

  it('ignores values a hand-edited file put in the wrong shape', async () => {
    const root = await home()
    await mkdir(join(root, STATE_DIR), { recursive: true })
    await writeFile(join(root, STATE_DIR, 'prefs.json'), JSON.stringify({ pinned: ['a', 3, null], extra: 'ignored' }), 'utf8')
    const host = bench(root)
    await host.ready
    expect(host.preferences()).toEqual({ pinned: ['a'] })
  })

  it('writes the document the reader expects', async () => {
    const root = await home()
    const host = bench(root)
    await host.setPinned('mail', true)
    const raw = JSON.parse(await readFile(join(root, STATE_DIR, 'prefs.json'), 'utf8')) as unknown
    expect(raw).toEqual({ pinned: ['mail'] })
  })

  it('remembers the view across a restart', async () => {
    // 布局不持久化（刷新落回对话页），所以「上次停在哪」只能记在这里，否则刷新后就回不到那一页。
    const root = await home()
    await bench(root).setView('runs')

    const second = bench(root)
    await second.ready
    expect(second.state().currentView).toBe('runs')
  })

  it('remembers the layout across a restart', async () => {
    // 点了刷新就回默认值，和设置行的承诺不符：用户点过的布局要活过重启。
    const root = await home()
    await bench(root).setLayout('list')

    const second = bench(root)
    await second.ready
    expect(second.state().layout).toBe('list')
  })

  it('falls back to the configured layout when the saved one is unusable', async () => {
    const root = await home()
    await mkdir(join(root, STATE_DIR), { recursive: true })
    await writeFile(join(root, STATE_DIR, 'prefs.json'), JSON.stringify({ pinned: [], layout: 'timeline' }), 'utf8')
    const host = bench(root, { layout: () => 'compact' })
    await host.ready
    expect(host.state().layout).toBe('compact')
  })

  it('remembers the channel selection and delivers through it', async () => {
    // 选中的渠道只改内存的话，重启后该走的渠道又全回来了——而且发不受影响才叫真的记住。
    const root = await home()
    const delivered: string[] = []
    const first = bench(root, { channels: () => ['inapp', 'sound'] })
    for (const id of ['inapp', 'sound']) {
      first.channels.register({ id, plan: () => true, deliver: () => Promise.resolve(true) })
    }
    await first.setChannels(['sound'])

    const second = bench(root, { channels: () => ['inapp', 'sound'] })
    for (const id of ['inapp', 'sound']) {
      second.channels.register({
        id,
        plan: () => true,
        deliver: () => {
          delivered.push(id)
          return Promise.resolve(true)
        },
      })
    }
    await second.ready
    expect(second.state().availableChannels).toEqual([
      { id: 'inapp', enabled: false },
      { id: 'sound', enabled: true },
    ])
    await second.notify({ title: '只走声音' })
    expect(delivered).toEqual(['sound'])
  })

  it('refuses a selection that would switch every channel off', async () => {
    const host = bench(await home())
    await expect(host.setChannels([])).rejects.toThrow('at least one notification channel must stay enabled')
  })

  it('drops unknown channel ids and warns', async () => {
    const ctx = new Context()
    const warn = vi.spyOn(ctx.logger, 'warn')
    const host = bench(await home(), {}, ctx)
    host.channels.register({ id: 'inapp', plan: () => true, deliver: () => Promise.resolve(true) })

    await host.setChannels(['inapp', 'missing'])

    expect(host.preferences().channels).toEqual(['inapp'])
    expect(warn).toHaveBeenCalledWith('workbench: ignoring unknown notification channel "missing"')
  })

  it('uses a channel supplied by its registry', async () => {
    const delivered: string[] = []
    const ctx = new Context()
    const warn = vi.spyOn(ctx.logger, 'warn')
    const host = bench(await home(), { channels: () => ['custom', 'missing'] }, ctx)
    host.channels.register({
      id: 'custom',
      plan: () => true,
      deliver: () => {
        delivered.push('custom')
        return Promise.resolve(true)
      },
    })
    await host.ready

    expect(host.state().availableChannels).toEqual([{ id: 'custom', enabled: true }])
    expect(warn).toHaveBeenCalledWith('workbench: ignoring unknown notification channel "missing"')
    await host.notify({ title: '走动态渠道' })
    expect(delivered).toEqual(['custom'])
  })

  it('lets a live config change drop the click it replaces', async () => {
    // 配置行是默认值：手改 YAML 应该当场生效，那份过时的点击不能留在盘上。
    const root = await home()
    await bench(root).setLayout('list')

    const second = bench(root)
    await second.ready
    expect(second.state().layout).toBe('list')
    await second.applyConfig('compact')
    expect(second.state().layout).toBe('compact')

    await vi.waitFor(async () => {
      const raw = JSON.parse(await readFile(join(root, STATE_DIR, 'prefs.json'), 'utf8')) as { layout?: string }
      expect(raw.layout).toBeUndefined()
    })
    // 重启后仍读配置行（已经改成 compact），而不是那份被作废的点击。
    const third = bench(root, { layout: () => 'compact' })
    await third.ready
    expect(third.state().layout).toBe('compact')
  })

  it('waits for the initial read before applying a live config change', async () => {
    const root = await home()
    await bench(root).setLayout('list')

    const second = bench(root)
    await second.applyConfig('compact')
    expect(second.state().layout).toBe('compact')
    expect(second.preferences().layout).toBeUndefined()
    const raw = JSON.parse(await readFile(join(root, STATE_DIR, 'prefs.json'), 'utf8')) as { layout?: string }
    expect(raw.layout).toBeUndefined()
  })

  it('rolls back a failed preference write and keeps the queue usable', async () => {
    const root = await home()
    const ctx = new Context()
    const warn = vi.spyOn(ctx.logger, 'warn')
    const host = bench(root, {}, ctx)
    await host.ready
    const revision = host.state().revision
    await writeFile(join(root, STATE_DIR), 'not a directory', 'utf8')

    await expect(host.setPinned('lost', true)).rejects.toThrow()
    expect(host.preferences().pinned).toEqual([])
    expect(host.state().revision).toBe(revision)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('saving preferences failed:'))

    await rm(join(root, STATE_DIR), { force: true })
    await host.setPinned('kept', true)
    expect(host.preferences().pinned).toEqual(['kept'])
  })

  it('does not publish a live config change until clearing the saved layout succeeds', async () => {
    const root = await home()
    const host = bench(root)
    await host.setLayout('list')
    await rm(join(root, STATE_DIR), { recursive: true, force: true })
    await writeFile(join(root, STATE_DIR), 'not a directory', 'utf8')

    await expect(host.applyConfig('compact')).rejects.toThrow()
    expect(host.state().layout).toBe('list')
    expect(host.preferences().layout).toBe('list')

    await rm(join(root, STATE_DIR), { force: true })
    await host.applyConfig('compact')
    expect(host.state().layout).toBe('compact')
    expect(host.preferences().layout).toBeUndefined()
  })

  it('drops a view a newer build wrote, instead of showing no page at all', async () => {
    const root = await home()
    await mkdir(join(root, STATE_DIR), { recursive: true })
    // 'focus' 就是一个真实例子：它在这版里被删掉了，旧 prefs 仍可能写着它。
    await writeFile(join(root, STATE_DIR, 'prefs.json'), JSON.stringify({ pinned: [], currentView: 'focus' }), 'utf8')
    const host = bench(root)
    await host.ready
    expect(host.state().currentView).toBe('board')
  })
})

describe('seeing a notice', () => {
  it('stamps a seen mark without pretending it was handled', async () => {
    const host = bench(await home())
    await host.ready
    await host.raise({ title: '一条' })
    const id = host.state().notices[0]?.id as string

    expect(host.markSeen(id)).toEqual({ ok: true })
    const notice = host.state().notices[0]
    expect(notice?.seenAt).toBeTypeOf('number')
    // 「看过」不是「处理过」：还在等你决定的条目仍然算数。
    expect(notice?.state).toBe('new')
    expect(host.state().awaiting).toBe(1)
  })

  it('does not push a new revision when the same notice is opened again', async () => {
    const host = bench(await home())
    await host.ready
    await host.raise({ title: '一条' })
    const id = host.state().notices[0]?.id as string
    host.markSeen(id)
    const revision = host.state().revision
    expect(host.markSeen(id)).toEqual({ ok: true })
    expect(host.state().revision).toBe(revision)
  })

  it('says no to a notice that is already gone', async () => {
    const host = bench(await home())
    await host.ready
    expect(host.markSeen('nobody')).toEqual({ ok: false, message: '这个条目已经不在了' })
  })

  it('marks every unread notice and reports how many changed', async () => {
    const host = bench(await home())
    await host.ready
    await host.raise({ title: '一' })
    await host.raise({ title: '二' })
    host.markSeen(host.state().notices[0]?.id as string)

    expect(host.markAllSeen()).toEqual({ ok: true, changed: 1 })
    expect(host.state().notices.every(notice => notice.seenAt !== undefined)).toBe(true)
    // 都读过了就没什么可改的，也不该再推一次状态。
    expect(host.markAllSeen()).toEqual({ ok: true, changed: 0 })
  })

  it('keeps the seen mark across a restart', async () => {
    const root = await home()
    const first = bench(root)
    await first.ready
    await first.raise({ title: '看过的那条' })
    first.markSeen(first.state().notices[0]?.id as string)

    await vi.waitFor(async () => {
      const saved = JSON.parse(await readFile(join(root, STATE_DIR, 'records.json'), 'utf8')) as {
        notices: { seenAt?: number }[]
      }
      expect(saved.notices[0]?.seenAt).toBeTypeOf('number')
    })

    const second = bench(root)
    await second.ready
    expect(second.state().notices[0]?.seenAt).toBeTypeOf('number')
  })
})

describe('records across a restart', () => {
  it('brings the waiting items and the automation log back', async () => {
    // 这两样是「我不在的时候发生过什么」的全部证据：重启后清空，工作台就只剩最近几分钟。
    const root = await home()
    const first = bench(root)
    await first.ready
    await first.raise({ title: 'GitHub 待办：有人回复了 #951', tone: 'info', kind: 'mail' })
    first.log({ source: 'mail', title: '已归档到 GitHub', detail: '其他文件夹/GitHub' })

    // 写是串行的：等链上最后一次快照落盘，再看文件。
    await vi.waitFor(async () => {
      const saved = JSON.parse(await readFile(join(root, STATE_DIR, 'records.json'), 'utf8')) as {
        notices: { title: string }[]
        log: { title: string }[]
      }
      expect(saved.log.map(entry => entry.title)).toEqual(['已归档到 GitHub'])
    })

    const second = bench(root)
    await second.ready
    expect(second.state().notices.map(notice => notice.title)).toEqual(['GitHub 待办：有人回复了 #951'])
    expect(second.state().log.map(entry => entry.title)).toEqual(['已归档到 GitHub'])
    // 恢复的条目仍然算「在等你」——这是重启后角标要对得上的那一半。
    expect(second.state().awaiting).toBe(1)
  })

  it('does not resurrect items the user cleared', async () => {
    const root = await home()
    const first = bench(root)
    await first.ready
    await first.raise({ title: '看过就算了的' })
    first.clearNotices()

    await vi.waitFor(async () => {
      const saved = JSON.parse(await readFile(join(root, STATE_DIR, 'records.json'), 'utf8')) as { notices: unknown[] }
      expect(saved.notices).toEqual([])
    })

    const second = bench(root)
    await second.ready
    expect(second.state().notices).toEqual([])
  })
})
