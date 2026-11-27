/**
 * 把桌面窗口叫到前台：能做的范围，与做不到时的理由。
 *
 * 这条路径只在 Windows 桌面客户端里成立：命令行 `dsh web` 没有窗口可唤，没注册
 * 协议的机器上启动会弹系统报错框。所以每条「不做」都单独钉一次——它们比
 * 「做到了」更容易写错，而且错了会以系统对话框的形式打扰用户。
 *
 * @module @free-lzj/dsh-workbench/tests/activate-window
 */

import { describe, expect, it } from 'vitest'
import {
  PROTOCOL_REGISTRY_KEY, PROTOCOL_URL, activateDesktopWindow, childEnvironment,
  type CommandRunner, type WindowLauncher,
} from '../src/activate-window.ts'

/** 记下跑了什么，并按给定答案回复。 @param answers - 依次回答每条命令。 */
function recorder(...answers: readonly boolean[]): { run: CommandRunner; calls: string[][] } {
  const calls: string[][] = []
  const run: CommandRunner = async (file, args) => {
    calls.push([file, ...args])
    return answers[calls.length - 1] ?? false
  }
  return { run, calls }
}

/** 记下交给系统打开的协议地址，并按给定答案回复。 @param answers - 依次回答每次启动。 */
function launcher(...answers: readonly boolean[]): { launch: WindowLauncher; urls: string[] } {
  const urls: string[] = []
  const launch: WindowLauncher = async (url) => {
    urls.push(url)
    return answers[urls.length - 1] ?? false
  }
  return { launch, urls }
}

describe('the environment handed to the protocol handler', () => {
  it('drops the node-mode flag the Host itself runs under', () => {
    // 宿主是 Electron 以 node 模式起的；带着这个变量出去，协议处理器会跑成 node、
    // 立刻退出，窗口一次都不会到前面。
    const env = childEnvironment({ ELECTRON_RUN_AS_NODE: '1', PATH: 'C:/Windows', DSH_CLIENT_VERSION: '0.3.1' })
    expect(env).toEqual({ PATH: 'C:/Windows', DSH_CLIENT_VERSION: '0.3.1' })
  })

  it('leaves the caller\'s environment untouched', () => {
    const original = { ELECTRON_RUN_AS_NODE: '1', PATH: 'C:/Windows' }
    childEnvironment(original)
    expect(original.ELECTRON_RUN_AS_NODE).toBe('1')
  })
})

describe('bringing the desktop window forward', () => {
  it('does nothing at all away from Windows', async () => {
    const { run, calls } = recorder(true, true)
    const { launch, urls } = launcher(true)
    expect(await activateDesktopWindow({ platform: 'darwin', env: {}, run, launch }))
      .toEqual({ ok: false, reason: 'unsupported-platform' })
    // 别的平台没有 explorer，也没有这份注册表：连试都不用试。
    expect(calls).toEqual([])
    expect(urls).toEqual([])
  })

  it('says it is not the desktop app when the main process did not stamp the version', async () => {
    const { run, calls } = recorder(true, true)
    const { launch, urls } = launcher(true)
    // `dsh web` 就是这样：宿主环境里没有 DSH_CLIENT_VERSION，也就没有窗口可唤。
    expect(await activateDesktopWindow({ platform: 'win32', env: {}, run, launch }))
      .toEqual({ ok: false, reason: 'not-desktop' })
    expect(calls).toEqual([])
    expect(urls).toEqual([])
  })

  it('checks the protocol registration before starting anything', async () => {
    const { run, calls } = recorder(false)
    const { launch, urls } = launcher(true)
    expect(await activateDesktopWindow({ platform: 'win32', env: { DSH_CLIENT_VERSION: '0.1.7' }, run, launch }))
      .toEqual({ ok: false, reason: 'unregistered' })
    // 只查了注册表：没注册就退出，绝不让系统弹「找不到应用」。
    expect(calls).toEqual([['reg', 'query', PROTOCOL_REGISTRY_KEY, '/ve']])
    expect(urls).toEqual([])
  })

  it('reopens the app through the protocol once it is registered', async () => {
    const { run } = recorder(true)
    const { launch, urls } = launcher(true)
    expect(await activateDesktopWindow({ platform: 'win32', env: { DSH_CLIENT_VERSION: '0.1.7' }, run, launch }))
      .toEqual({ ok: true })
    expect(urls).toEqual([PROTOCOL_URL])
  })

  it('reports a launch that failed instead of claiming success', async () => {
    const { run } = recorder(true)
    const { launch } = launcher(false)
    expect(await activateDesktopWindow({ platform: 'win32', env: { DSH_CLIENT_VERSION: '0.1.7' }, run, launch }))
      .toEqual({ ok: false, reason: 'spawn-failed' })
  })

  it('treats an empty version as no version at all', async () => {
    const { run } = recorder(true)
    const { launch } = launcher(true)
    expect(await activateDesktopWindow({ platform: 'win32', env: { DSH_CLIENT_VERSION: '' }, run, launch }))
      .toEqual({ ok: false, reason: 'not-desktop' })
  })
})
