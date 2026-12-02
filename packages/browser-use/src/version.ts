/**
 * `bsk` 的版本，以及它还能不能和本插件自带的扩展握手。
 *
 * 这个文件存在的原因是一次真实的失效模式：`bsk` 默认自动更新（`BSK_AUTO_UPDATE`
 * 不设为 `off` 就每 30 分钟检查一次），而扩展是随本包分发的固定构建。上游把
 * protocol 从 1.9 升到 2.0 时会删掉全部 1.x 兼容门，daemon 在握手阶段直接回
 * `VersionTooOld` 并断开连接 —— 用户看到的只是「浏览器工具全都不工作」，
 * 而真正的原因是两个部件的版本已经不在同一个协议世代。
 *
 * 所以这里只做两件事：读出 `bsk --version`，以及在主版本越过本 fork 的协议世代时
 * 给出一段能直接照着做的说明。判定只读，不修任何东西。
 *
 * @module @free-dsh-plugins/dsh-browser-use/version
 */

import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { bskCommand } from './bsk-command.ts'

const run = promisify(execFile)

/**
 * 本插件自带扩展的协议世代（fork 自上游 `dsh-plugin-v0.6.0`，protocol 2.0）。
 *
 * 只比较主版本，且**两个方向都要比**：上游在 2.0 里把 1.x 的兼容门删干净了
 * （`MIN_COMPATIBLE_PROTOCOL = "2.0"`），所以这条世代线两侧互斥——1.x 的 `bsk`
 * 会踢掉 2.0 的扩展，3.x 的 `bsk` 同样会，2.x 之内的小版本差异才由 daemon 协商。
 */
export const FORK_PROTOCOL_MAJOR = 2

/** 一个解析出来的 `bsk` 版本。 */
export interface BskVersion {
  /** 原样保留的输出，用于在提示里回报用户看到的那个版本号。 */
  readonly text: string
  readonly major: number
  readonly minor: number
  readonly patch: number
}

/**
 * 从 `bsk --version` 的输出里取版本号。
 *
 * 不锚定整行格式：这个命令在 0.5.x 里打的是 `bsk 0.5.0`，上游 main 里也可能带上
 * commit 或构建信息，而这里只关心第一个三段式版本号。
 * @param output - 命令的 stdout 与 stderr 拼起来的文本。
 * @returns 解析结果，读不出三段式版本号时为 undefined。
 */
export function parseBskVersion(output: string): BskVersion | undefined {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(output)
  if (match === null) return undefined
  return {
    text: match[0],
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  }
}

/**
 * 版本越世代时的说明，可以直接贴进工具回执。
 *
 * 两条修法都要给：只给「升级插件」会让人以为今天就能修好，而 rebase 到 2.0
 * 是另一件工作；只给「降级 bsk」又会和用户的自动更新对着干。
 * @param version - 探测到的版本；undefined（没装、读不出）时返回 undefined。
 * @returns 追加到失败回执的文本，或 undefined。
 */
export function incompatibilityNotice(version: BskVersion | undefined): string | undefined {
  if (version === undefined || version.major === FORK_PROTOCOL_MAJOR) return undefined
  const older = version.major < FORK_PROTOCOL_MAJOR
  return [
    `本机的 bsk 是 ${version.text}，而本插件自带的浏览器扩展是上游 protocol ${FORK_PROTOCOL_MAJOR}.0 世代（dsh-plugin-v0.6.0）的 fork。`,
    '两侧协议互斥：daemon 会在握手时以 VersionTooOld 断开扩展，所以浏览器工具不是「这个页面不能操作」，而是整套都不可用。',
    '',
    '两条修法选一条：',
    older
      ? `- 把 bsk 升到 ${FORK_PROTOCOL_MAJOR}.x（bsk update 或重装），扩展只认这一代协议。`
      : `- 用 DSH_BSK_PATH 指向本机 ${FORK_PROTOCOL_MAJOR}.x 的 bsk，并设 BSK_AUTO_UPDATE=off，别让自动更新再换一次。`,
    older
      ? '- 或者升级 @free-lzj/dsh-browser-use 到与新 bsk 对齐的版本（本仓库的 fork 目前只到 protocol 2.0）。'
      : '- 或者升级 @free-lzj/dsh-browser-use 到已 rebase 到更新 protocol 的版本（还没做，不要向用户承诺）。',
    '',
    '判断依据：bsk 主版本与本 fork 的协议世代不同，与具体页面操作无关。',
  ].join('\n')
}

/**
 * 跑一次 `bsk --version`。
 *
 * 探测失败一律当作「不知道」：没有 bsk 的人本来就会在别处拿到更准确的报错，
 * 这里再抛一个只会把原有诊断盖掉。
 * @param command - 可执行文件，默认走 {@link bskCommand}（尊重 `DSH_BSK_PATH`）。
 * @param timeoutMs - 上限，超时就当探测失败；失败回执不该被它拖住。
 * @returns 解析出的版本，或 undefined。
 */
export async function probeBskVersion(
  command: string = bskCommand(),
  timeoutMs = 2000,
): Promise<BskVersion | undefined> {
  try {
    const { stdout, stderr } = await run(command, ['--version'], { timeout: timeoutMs, encoding: 'utf8' })
    return parseBskVersion(`${stdout}\n${stderr}`)
  } catch {
    return undefined
  }
}

/**
 * `bsk` 的本地目录（`~/.bsk`，`BSK_HOME` 可覆盖）。
 * @param env - 基准环境，默认当前进程。
 * @returns 目录路径。
 */
export function bskHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env['BSK_HOME']
  if (override !== undefined && override !== '') return override
  return join(homedir(), '.bsk')
}

/** 正在跑的 daemon 报告的协议版本。 */
export interface DaemonProtocol {
  /** 原样保留，例如 `"1.9"`。 */
  readonly text: string
  readonly major: number
}

/**
 * 从协议版本号里取主版本。
 *
 * 协议号是两段的（`1.9`、`2.0`），而 `bsk --version` 是三段的，所以不能复用
 * {@link parseBskVersion}。
 * @param text - 例如 `"1.9"`。
 * @returns 主版本，读不出时为 undefined。
 */
export function parseProtocolMajor(text: string): number | undefined {
  const match = /^\s*(\d+)\./.exec(text)
  return match === null ? undefined : Number(match[1])
}

/**
 * 判断一个 pid 是否还活着。
 *
 * `EPERM` 也算活着：进程存在，只是我们没有权限给它发信号。把这种情况当成
 * 「daemon 已退出」会让预检在受限环境里静默失效。
 * @param pid - 进程号。
 * @returns 活着为 true。
 */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * 读 `~/.bsk/daemon.json`，拿到**正在跑的那个 daemon** 的协议版本。
 *
 * 比 `bsk --version` 更接近真相：二进制可以被替换，但旧 daemon 会带着旧协议继续
 * 服务到空闲退出。只有 pid 还活着、且文件里带 `protocol_version` 时才有结论；
 * 其余情况一律返回 undefined（没装、没起、旧版本没写这个字段）。
 * @param home - bsk 的本地目录，默认 {@link bskHome}。
 * @returns 协议版本，或 undefined。
 */
export async function probeDaemonProtocol(home: string = bskHome()): Promise<DaemonProtocol | undefined> {
  try {
    const raw = await readFile(join(home, 'daemon.json'), 'utf8')
    const info = JSON.parse(raw) as { pid?: unknown; protocol_version?: unknown }
    if (typeof info.pid !== 'number' || !isProcessAlive(info.pid)) return undefined
    if (typeof info.protocol_version !== 'string') return undefined
    const major = parseProtocolMajor(info.protocol_version)
    return major === undefined ? undefined : { text: info.protocol_version, major }
  } catch {
    return undefined
  }
}

/**
 * 运行中的 daemon 越了协议世代时的说明。
 *
 * 与 {@link incompatibilityNotice} 分开，是因为两者的证据不同：这条有正在跑的
 * daemon 作证，可以直接说「现在就连不上」，不必让用户再去猜是不是页面问题。
 * @param daemon - 探测到的 daemon 协议；undefined 时返回 undefined。
 * @returns 追加到工具回执（或日志）的文本，或 undefined。
 */
export function daemonMismatchNotice(daemon: DaemonProtocol | undefined): string | undefined {
  if (daemon === undefined || daemon.major === FORK_PROTOCOL_MAJOR) return undefined
  const older = daemon.major < FORK_PROTOCOL_MAJOR
  return [
    `正在运行的 bsk daemon 报告的协议版本是 ${daemon.text}，而本插件自带的浏览器扩展是上游 protocol ${FORK_PROTOCOL_MAJOR}.0 世代（dsh-plugin-v0.6.0）的 fork。`,
    '这不是页面层面的问题：daemon 会在握手时以 VersionTooOld 断开扩展，浏览器工具整套都用不了。',
    '',
    '两条修法选一条：',
    older
      ? `- 停掉这个旧 daemon 并升级 bsk 到 ${FORK_PROTOCOL_MAJOR}.x；daemon 由第一次 bsk 调用按需拉起，换过二进制后停掉它就会用新的。`
      : `- 停掉这个 daemon，用 DSH_BSK_PATH 指向本机 ${FORK_PROTOCOL_MAJOR}.x 的 bsk，并设 BSK_AUTO_UPDATE=off（bsk daemon stop 之后第一次调用会重新拉起）。`,
    older
      ? '- 或者升级 @free-lzj/dsh-browser-use 到与新 bsk 对齐的版本（本仓库的 fork 目前只到 protocol 2.0）。'
      : '- 或者升级 @free-lzj/dsh-browser-use 到已 rebase 到更新 protocol 的版本（还没做，不要向用户承诺）。',
    '',
    '判断依据：~/.bsk/daemon.json 里记录的协议版本与本 fork 的协议世代不同。',
  ].join('\n')
}
