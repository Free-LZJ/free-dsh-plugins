/**
 * 临时 / 持久 browser profile 的拉起与关闭。
 *
 * 为什么需要它：用户自己的浏览器里可能已经登着东西，也可能不想让 agent 往里塞
 * 标签页（`m01118`：要能「随时控制每一个打开的 tab、新开窗口、甚至临时 profile」）。
 * 这里开的是**另一个浏览器实例**——独立用户数据目录，daemon 会把它当成第二条
 * 实例（`bsk browsers` 多一行），所以它和用户正在用的实例互不干扰。
 *
 * 关键约束（都是实测出来的）：
 * - Chromium 只在**启动时**读 `--load-extension`，所以扩展目录必须已经解压好，
 *   并且每次改扩展都要用**全新**的用户数据目录，否则旧代码会粘住（v0.5.3→0.5.4
 *   时踩过：同一个 profile 换了代码，daemon 仍报旧版本、行为也是旧的）。
 * - 没有 `bsk browser launch` 这类命令，所以「扩展连上来了没」只能靠轮询
 *   `bsk browsers --json` 里新出现的 instance_id 来判断。
 * - 超时也要如实说清楚：进程已经起了、目录还在，扩展没连上通常是加载失败，不能
 *   假装成功。
 *
 * @module @free-lzj/dsh-browser-use/profiles/launch
 */

import { spawn as nodeSpawn, execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { homedir as osHomedir, tmpdir as osTmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { promisify } from 'node:util'
import { bskEnv } from '../bsk-command.ts'
import type { BrowserChannel, BrowserProfileInstance, BrowserProfileLaunchRequest } from './contract.ts'
import type { BrowserChannelRegistry } from './registry.ts'

const execFileAsync = promisify(execFile)

/** 启动子进程的最小接口，测试里可以塞假的。 */
export interface SpawnedBrowser {
  readonly pid?: number
  unref(): void
}

/** 启动子进程；`args` 已是完整参数表。 */
export type SpawnBrowser = (executable: string, args: readonly string[]) => SpawnedBrowser

/**
 * 结束一个实例（含它的子进程）。
 *
 * 第二个参数是它独占的用户数据目录：Windows 上的 Edge / Chrome 会重新 exec 自己，
 * 我们 spawn 出来的 pid 往往立刻退出，真正的浏览器是另一个进程（实测：spawn 得到
 * 58388，活跃的是 58688），所以 pid 杀不干净，只有 profile 目录是稳定句柄。
 */
export type KillBrowser = (pid: number, profileDir: string) => void | Promise<void>

/** 列出已连上 daemon 的浏览器实例 id。 */
export type ListBrowserInstances = () => Promise<readonly string[]>

/** 装配用依赖；除 `channels` / `extensionDir` 外都可替换，便于测试。 */
export interface BrowserProfileHostOptions {
  /** 通道注册表。 */
  readonly channels: BrowserChannelRegistry
  /** 扩展目录（`--load-extension` 用它）。 */
  readonly extensionDir: string
  /** `bsk` 可执行文件，缺省读 `DSH_BSK_PATH`。 */
  readonly bsk?: string
  readonly platform?: NodeJS.Platform
  readonly exists?: (path: string) => boolean
  readonly spawn?: SpawnBrowser
  readonly kill?: KillBrowser
  /** 建 profile 目录；注入点只为测试（默认 `mkdir -p`）。 */
  readonly ensureDir?: (dir: string) => Promise<void>
  /** 删除目录（临时 profile）；失败会重试，注入点只为测试。 */
  readonly remove?: (dir: string) => Promise<void>
  readonly listInstances?: ListBrowserInstances
  readonly tmpdir?: () => string
  readonly homedir?: () => string
  /** 等扩展连上 daemon 的时限，毫秒。 */
  readonly waitMs?: number
  readonly pollMs?: number
  readonly sleep?: (ms: number) => Promise<void>
  readonly now?: () => number
}

/** 已拉起、还没关掉的实例。 */
interface LaunchedBrowser {
  readonly instance: BrowserProfileInstance
  readonly temporary: boolean
  closing?: boolean
}

/** 默认：detached 启动，不接管 stdio（否则 dsh 进程退出会连累浏览器）。 */
const spawnDetached: SpawnBrowser = (executable, args) => {
  const child = nodeSpawn(executable, [...args], { detached: true, stdio: 'ignore' })
  child.unref()
  // `ChildProcess.pid` is optional in the Node types; narrow it once so the
  // rest of this module does not have to.
  return child.pid === undefined ? { unref: () => undefined } : { pid: child.pid, unref: () => undefined }
}

/** 只认完整的用户数据目录；重启后的旧 PID 与目录尾名都不能证明进程归属。 */
const killTree: KillBrowser = async (pid, profileDir) => {
  if (process.platform === 'win32') {
    const { stdout } = await execFileAsync('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-CimInstance Win32_Process -Filter "Name='msedge.exe' or Name='chrome.exe' or Name='chromium.exe'" | Select-Object ProcessId, CommandLine | ConvertTo-Json -Compress`,
    ], { windowsHide: true })
    const processes: unknown = stdout.trim() === '' ? [] : JSON.parse(stdout)
    for (const ownedPid of ownedBrowserProcessIds(processes, profileDir)) {
      await runQuietly('taskkill', ['/PID', String(ownedPid), '/T', '/F'])
    }
    return
  }
  if (pid <= 0) return
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    // 进程已经没了就是想要的结果。
  }
}

/** Match the actual Chromium switch, never a URL, executable name or path prefix. */
export function ownedBrowserProcessIds(processes: unknown, profileDir: string): readonly number[] {
  const target = win32.resolve(profileDir).toLowerCase()
  return (Array.isArray(processes) ? processes : [processes]).flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return []
    const { ProcessId: pid, CommandLine: commandLine } = entry as { ProcessId?: unknown; CommandLine?: unknown }
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0 || typeof commandLine !== 'string') return []
    const args = (commandLine.match(/(?:[^\s"]+|"[^"]*")+/g) ?? []).map(arg => arg.replace(/"/g, ''))
    const index = args.findIndex(arg => arg === '--user-data-dir' || arg.startsWith('--user-data-dir='))
    if (index < 0) return []
    const arg = args[index] as string
    const path = arg === '--user-data-dir' ? args[index + 1] : arg.slice('--user-data-dir='.length)
    return path !== undefined && win32.isAbsolute(path) && win32.resolve(path).toLowerCase() === target ? [pid] : []
  })
}

/** 跑一个辅助命令，忽略任何失败（收尸是尽力而为，且没有别的可退路）。 */
function runQuietly(command: string, args: readonly string[]): Promise<void> {
  return new Promise(resolve => {
    try {
      const child = nodeSpawn(command, [...args], { stdio: 'ignore', windowsHide: true })
      child.on('error', () => resolve())
      child.on('exit', () => resolve())
    } catch {
      resolve()
    }
  })
}

/**
 * 临时 profile 的浏览器生命周期。
 *
 * 一个宿主对应一条 daemon 连接：所有实例共享 daemon，所以这里只管进程与目录。
 */
export class BrowserProfileHost {
  private readonly channels: BrowserChannelRegistry
  private readonly extensionDir: string
  private readonly bsk: string
  private readonly platform: NodeJS.Platform
  private readonly exists: (path: string) => boolean
  private readonly spawnBrowser: SpawnBrowser
  private readonly killBrowser: KillBrowser
  private readonly ensureDir: (dir: string) => Promise<void>
  private readonly removeDir: (dir: string) => Promise<void>
  private readonly listInstances: ListBrowserInstances
  private readonly tmpdir: () => string
  private readonly homedir: () => string
  private readonly waitMs: number
  private readonly pollMs: number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number
  private readonly launched = new Map<string, LaunchedBrowser>()
  private launchQueue: Promise<void> = Promise.resolve()
  private disposed = false

  constructor(options: BrowserProfileHostOptions) {
    this.channels = options.channels
    this.extensionDir = options.extensionDir
    this.bsk = options.bsk ?? process.env['DSH_BSK_PATH'] ?? 'bsk'
    this.platform = options.platform ?? process.platform
    this.exists = options.exists ?? existsSync
    this.spawnBrowser = options.spawn ?? spawnDetached
    this.killBrowser = options.kill ?? killTree
    this.ensureDir = options.ensureDir ?? (async dir => { await mkdir(dir, { recursive: true }) })
    this.removeDir = options.remove ?? (async dir => { await rm(dir, { recursive: true, force: true }) })
    this.listInstances = options.listInstances ?? (() => defaultListInstances(this.bsk))
    this.tmpdir = options.tmpdir ?? osTmpdir
    this.homedir = options.homedir ?? osHomedir
    this.waitMs = options.waitMs ?? 30_000
    this.pollMs = options.pollMs ?? 500
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
    this.now = options.now ?? Date.now
  }

  /**
   * 拉起一个浏览器实例并等它的扩展连上 daemon。
   * @param request - 通道、地址、临时还是持久等。
   * @returns 连上了的实例（带 daemon 的 instance_id）。
   * @throws 没有可用通道、启动失败、扩展在时限内没连上时抛出带现场信息的错误。
   */
  async launch(request: BrowserProfileLaunchRequest = {}): Promise<BrowserProfileInstance> {
    // bsk 只报告 instance_id，不带 PID/profile；一次只启动一个，才能认领新增实例。
    const result = this.launchQueue.then(() => this.launchOne(request))
    this.launchQueue = result.then(() => undefined, () => undefined)
    return result
  }

  private async launchOne(request: BrowserProfileLaunchRequest): Promise<BrowserProfileInstance> {
    if (this.disposed) throw new Error('浏览器 profile 宿主已经关闭')
    const unresolved = [...this.launched.values()].find(entry => entry.instance.instance_id === '')
    if (unresolved !== undefined) {
      throw new Error(`先用 browser_profile_close 关闭上次未连接的浏览器（pid ${unresolved.instance.pid}），再启动新实例`)
    }
    const channel = this.pickChannel(request.channel)
    const executable = this.pickExecutable(channel)
    const temporary = (request.profile ?? 'temporary') === 'temporary'
    const url = request.url ?? 'about:blank'
    const name = request.name ?? 'default'
    if (!temporary && (!/^[^<>:"/\\|?*\u0000-\u001f]+$/u.test(name) || /[. ]$/.test(name))) {
      throw new Error('持久 profile 的名字必须是一个文件夹名，不能包含路径分隔符或以点、空格结尾')
    }
    const profileDir = temporary
      ? join(this.tmpdir(), `dsh-bsk-profile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`)
      : join(this.homedir(), '.bsk', 'profiles', name)
    const before = new Set(await this.listInstances())
    if (this.disposed) throw new Error('浏览器 profile 宿主已经关闭')
    await this.ensureDir(profileDir)
    if (this.disposed) {
      if (temporary) await this.removeDir(profileDir)
      throw new Error('浏览器 profile 宿主已经关闭')
    }
    const args = [
      `--user-data-dir=${profileDir}`,
      `--load-extension=${this.extensionDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      ...(request.headless ? ['--headless=new'] : []),
      url,
    ]
    let spawned: SpawnedBrowser
    try {
      spawned = this.spawnBrowser(executable, args)
    } catch (error) {
      if (temporary) await this.removeDir(profileDir).catch(() => undefined)
      throw new Error(`启动 ${channel.label} 失败：${describe(error)}`)
    }
    const pid = spawned.pid ?? 0
    const pendingId = `pid:${pid}`
    const pending: LaunchedBrowser = {
      instance: { instance_id: '', channel: channel.id, executable, profile_dir: profileDir, pid, url },
      temporary,
    }
    this.launched.set(pendingId, pending)

    const deadline = this.now() + this.waitMs
    for (;;) {
      const instances = await this.listInstances().catch(() => [] as string[])
      if (this.disposed || pending.closing || this.launched.get(pendingId) !== pending) {
        throw new Error(`浏览器启动已取消（pid ${pid}）`)
      }
      const candidates = [...new Set(instances)].filter(id => !before.has(id) && !this.launched.has(id))
      if (candidates.length > 1) {
        throw new Error(`同时出现多个新浏览器，无法确认实例归属（pid ${pid}）；用 browser_profile_close 传 pid 关闭后重试`)
      }
      const fresh = candidates[0]
      if (fresh) {
        const instance: BrowserProfileInstance = {
          instance_id: fresh,
          channel: channel.id,
          executable,
          profile_dir: profileDir,
          pid,
          url,
        }
        this.launched.delete(pendingId)
        this.launched.set(fresh, { instance, temporary })
        return instance
      }
      if (this.now() >= deadline) break
      await this.sleep(this.pollMs)
    }
    // 待连接实例已登记，超时后仍可按 PID 关闭。
    throw new Error(
      `浏览器已启动（pid ${pid}，profile ${profileDir}），但扩展在 ${Math.round(this.waitMs / 1000)}s 内没连上 daemon。` +
        `常见原因：扩展目录 ${this.extensionDir} 不是可加载的解压扩展，或被浏览器策略禁止加载。` +
        `可以用 browser_profile_close 传 pid 关掉它。` +
        // Chrome 137 起 `--load-extension` 被移除，品牌版 Chrome 会直接忽略它：
        // 用户照着「重新装一遍扩展目录」折腾也没用，得先把这条通道换掉。
        (channel.id === 'chrome'
          ? `另外：Chrome 137 起不再支持 --load-extension 加载解压扩展，这条路径在新版 Chrome 上必然连不上；` +
            `请改用 Edge 通道（默认首选），或换用仍支持该开关的 Chrome for Testing。`
          : ''),
    )
  }

  /**
   * 关掉一个被拉起的实例。
   *
   * 先杀进程再删目录：Windows 上浏览器退出时文件还锁着，删早了只会静默失败。
   * 删不掉也不假装干净——`profile_removed: false` 会原样报给调用方，让人知道
   * 磁盘上还剩一个目录。
   * @param target - `instance_id` 或 `pid`，二者其一。
   * @returns 实际关掉的描述；找不到时 undefined。
   */
  async close(target: {
    instance_id?: string
    pid?: number
  }): Promise<{ instance_id?: string; pid: number; profile_dir?: string; profile_removed?: boolean } | undefined> {
    let found: [string, LaunchedBrowser] | undefined
    if (target.instance_id !== undefined) {
      const entry = this.launched.get(target.instance_id)
      if (entry) found = [target.instance_id, entry]
    } else if (target.pid !== undefined) {
      found = [...this.launched.entries()].find(([, entry]) => entry.instance.pid === target.pid)
    }
    if (!found) return undefined
    const [id, entry] = found
    entry.closing = true
    try {
      await this.killBrowser(entry.instance.pid, entry.instance.profile_dir)
    } catch (error) {
      entry.closing = false
      throw error
    }
    this.launched.delete(id)
    if (!entry.temporary) {
      return {
        ...(entry.instance.instance_id === '' ? {} : { instance_id: entry.instance.instance_id }),
        pid: entry.instance.pid,
      }
    }
    const removed = await this.removeWithRetry(entry.instance.profile_dir)
    return {
      ...(entry.instance.instance_id === '' ? {} : { instance_id: entry.instance.instance_id }),
      pid: entry.instance.pid,
      profile_dir: entry.instance.profile_dir,
      profile_removed: removed,
    }
  }

  /** 关掉本宿主拉起过的全部实例（插件卸载 / dsh 退出时用）。 */
  disposeAll(): void {
    this.disposed = true
    const entries = [...this.launched.values()]
    this.launched.clear()
    for (const entry of entries) {
      void Promise.resolve(this.killBrowser(entry.instance.pid, entry.instance.profile_dir))
        .then(() => (entry.temporary ? this.removeWithRetry(entry.instance.profile_dir) : true))
        .catch(() => undefined)
    }
  }

  /**
   * 删临时目录，失败重试。
   *
   * 浏览器刚被杀的瞬间，profile 里的文件还可能被系统锁着（Windows 上尤其明显），
   * 一次 `rm` 经常失败；等一会儿再删就好了。
   * @param dir - 要删的目录。
   * @returns 最终是否删掉。
   */
  private async removeWithRetry(dir: string): Promise<boolean> {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        await this.removeDir(dir)
        return true
      } catch {
        await this.sleep(this.pollMs)
      }
    }
    return false
  }

  /** 当前被本宿主拉起、还没关掉的实例。 */
  list(): readonly BrowserProfileInstance[] {
    return [...this.launched.values()].map(entry => entry.instance)
  }

  /** 指定了通道就验它，没指定就按注册顺序挑第一个装得上的。 */
  private pickChannel(id: string | undefined): BrowserChannel {
    if (id !== undefined) {
      const channel = this.channels.get(id)
      if (!channel) {
        const known = this.channels.list().map(c => c.id).join(' / ')
        throw new Error(`没有这个浏览器通道：${id}（可选：${known}）`)
      }
      return channel
    }
    const tried: string[] = []
    for (const channel of this.channels.list()) {
      for (const candidate of channel.candidates(this.platform)) {
        tried.push(candidate)
        if (this.exists(candidate)) return channel
      }
    }
    throw new Error(`这台机器上没找到可用的浏览器（找过：${tried.join('、') || '无候选路径'}）。`)
  }

  /** 通道内第一个真实存在的可执行文件。 */
  private pickExecutable(channel: BrowserChannel): string {
    const candidates = channel.candidates(this.platform)
    const found = candidates.find(candidate => this.exists(candidate))
    if (!found) {
      // 空候选不是「找过但没找到」，而是这个平台本来就没有已知位置（如 Windows 上的 Chromium）：
      // 拼成「找过 （该平台无候选路径）」会读成一句病句。
      throw new Error(candidates.length === 0
        ? `${channel.label} 没装：这个平台没有已知的安装位置`
        : `${channel.label} 没装：找过 ${candidates.join('、')}`)
    }
    return found
  }
}

/** 默认的实例枚举：`bsk browsers --json` 的 `instance_id` 列表。 */
async function defaultListInstances(bsk: string): Promise<readonly string[]> {
  // Same auto-update pin as the MCP channel: this call can start the daemon, and
  // the daemon it starts inherits whatever environment we hand it.
  const { stdout } = await execFileAsync(bsk, ['browsers', '--json'], { timeout: 10_000, env: bskEnv() })
  const parsed = JSON.parse(stdout) as unknown
  if (!Array.isArray(parsed)) return []
  return parsed.flatMap(entry => {
    if (typeof entry !== 'object' || entry === null) return []
    const id = (entry as { instance_id?: unknown }).instance_id
    return typeof id === 'string' ? [id] : []
  })
}

/** 把任意抛出来的东西变成一段能读的文字。 */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
