/**
 * 把桌面窗口叫到前台。
 *
 * 浏览器里点了一条系统通知，页面能做的只有 `window.focus()` —— 它管不到别的窗口，
 * 也唤不醒最小化到托盘的应用。真正能办到这件事的是操作系统那一步：「再打开一次
 * 这个应用」。桌面端把第二次启动当成「把主窗口拿到前面」（single-instance →
 * focusPrimaryWindow），所以这里走的是协议地址 `dsh://open`，而不是往页面里塞
 * 一个不可能生效的 focus。
 *
 * 三条约束决定了这个文件的形状：
 *
 * 1. **只在桌面端做。** `DSH_CLIENT_VERSION` 由桌面主进程注入宿主环境；命令行
 *    `dsh web` 里没有它，也就没有窗口可唤。缺它时如实回答「不是桌面端」，页面
 *    安静地退回到自己的 `focus()`。
 * 2. **先查协议再启动。** 协议没注册时启动会弹出系统「找不到应用」对话框 ——
 *    为了一次点击给用户一个报错框，比不唤前台更糟。查注册表很便宜，查不到就放弃。
 * 3. **经 shell 转发，不直接起处理器。** 见 `shellLauncher`：宿主是后台进程，
 *    它自己起的处理器拿不到前台权限。
 *
 * @module @free-lzj/dsh-workbench/activate-window
 */

import { execFile, spawn } from 'node:child_process'

/** 协议地址：桌面端只认这一个（见 `apps/desktop/src/main.ts` 的 `open-url`）。 */
export const PROTOCOL_URL = 'dsh://open'

/**
 * `setAsDefaultProtocolClient('dsh')` 写下的那条命令。
 *
 * 查的是 `/ve`（默认值）—— URL 协议处理器的命令行就在默认值里。
 */
export const PROTOCOL_REGISTRY_KEY = String.raw`HKCU\Software\Classes\dsh\shell\open\command`

/** 探针与启动都不该拖着页面等；两秒还没回来就当失败。 */
const RUN_TIMEOUT_MS = 2_000

/** 为什么没有叫到前台。页面除了「退回 focus」之外不需要更多信息。 */
export type ActivateReason = 'unsupported-platform' | 'not-desktop' | 'unregistered' | 'spawn-failed'

/** 一次激活尝试的结果。 */
export interface ActivateAnswer {
  readonly ok: boolean
  readonly reason?: ActivateReason
}

/** 跑一条外部命令，只关心成没成功。 */
export type CommandRunner = (file: string, args: readonly string[]) => Promise<boolean>

/**
 * 让系统打开一条 URL 协议，只关心有没有交出去。
 * @param url - 协议地址。
 * @returns 进程是否启动成功。
 */
export type WindowLauncher = (url: string) => Promise<boolean>

/** 让测试可以换掉平台、环境、执行器与启动器。 */
export interface ActivateDeps {
  /** 默认当前平台。 */
  readonly platform?: NodeJS.Platform
  /** 默认当前环境变量。 */
  readonly env?: NodeJS.ProcessEnv
  /** 默认真的起子进程。 */
  readonly run?: CommandRunner
  /** 默认交给 explorer 转发。 */
  readonly launch?: WindowLauncher
}

/**
 * 交给子进程的环境变量。
 *
 * 宿主自己是 Electron 以「node 模式」跑的（`ELECTRON_RUN_AS_NODE=1`，见桌面端
 * `desktopNodeEnvironment`），而这个变量会被协议处理器原样继承 —— 处理器于是也以
 * node 模式启动、跑一下就退出，窗口一次都不会被叫醒。实测过：不清掉它，前台窗口
 * 纹丝不动；清掉之后主窗口立刻到前面。
 * @param env - 宿主的环境变量。
 * @returns 摘掉 `ELECTRON_RUN_AS_NODE` 的副本（不改入参）。
 */
export function childEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const { ELECTRON_RUN_AS_NODE: _nodeMode, ...rest } = env
  return rest
}

/**
 * 执行一条命令并回答它是否成功退出。
 * @param file - 可执行文件。
 * @param args - 参数（不经过 shell，所以不需要转义）。
 * @returns 退出码为 0 时为 true。
 */
export const execRunner: CommandRunner = (file, args) => new Promise<boolean>((resolve) => {
  execFile(file, [...args], { windowsHide: true, timeout: RUN_TIMEOUT_MS, env: childEnvironment() }, (error) => resolve(error === null))
})

/**
 * 经 explorer 转发一条协议地址。
 *
 * 为什么不是 `cmd /c start`：宿主是后台进程，它派生的处理器继承不到前台权限，
 * 第二实例里的 `focusPrimaryWindow()` 会被 Windows 前台锁拒绝 —— 实测过两次，
 * 调用返回成功、前台窗口纹丝不动。explorer 走的是 shell 的 `ShellExecute`，
 * 前台权限由 shell 转交，同样的场景下窗口会到前面（最小化时也会被还原）。
 *
 * 代价要看清楚：explorer **恒以 1 退出**（它把 URL 交出去就返回），所以这里
 * 不能看退出码，只能看进程有没有起来 —— 用 `spawn` 事件而不是 `close`。
 * @param url - 协议地址。
 * @returns 进程是否启动成功。
 */
export const shellLauncher: WindowLauncher = (url) => new Promise<boolean>((resolve) => {
  const child = spawn('explorer.exe', [url], {
    windowsHide: true, detached: true, stdio: 'ignore', env: childEnvironment(),
  })
  child.once('spawn', () => {
    child.unref()
    resolve(true)
  })
  child.once('error', () => resolve(false))
})

/**
 * 把桌面窗口叫到前台。
 *
 * 任何「做不到」都只是一句原因，不抛错：调用方是一次点击，没有地方展示异常，而
 * 页面本来就有降级路径（自己 `focus()`）。
 * @param deps - 平台、环境、执行器与启动器，测试用。
 * @returns 是否叫到，以及没叫到时为什么。
 */
export async function activateDesktopWindow(deps: ActivateDeps = {}): Promise<ActivateAnswer> {
  const platform = deps.platform ?? process.platform
  const env = deps.env ?? process.env
  const run = deps.run ?? execRunner
  const launch = deps.launch ?? shellLauncher
  // 这条协议只注册在 Windows 上；别的平台没有 explorer 也没有这份注册表。
  if (platform !== 'win32') return { ok: false, reason: 'unsupported-platform' }
  // 宿主跑在桌面客户端里时主进程会注入版本号；命令行里没有它。
  if (typeof env.DSH_CLIENT_VERSION !== 'string' || env.DSH_CLIENT_VERSION === '') {
    return { ok: false, reason: 'not-desktop' }
  }
  const registered = await run('reg', ['query', PROTOCOL_REGISTRY_KEY, '/ve'])
  if (!registered) return { ok: false, reason: 'unregistered' }
  const launched = await launch(PROTOCOL_URL)
  return launched ? { ok: true } : { ok: false, reason: 'spawn-failed' }
}
