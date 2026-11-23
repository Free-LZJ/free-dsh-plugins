/**
 * 「另开一个浏览器 profile」这件事的两层契约。
 *
 * 一个通道只回答一件事：这台机器上它的可执行文件可能在哪。查找、启动、把扩展
 * 带进去、等扩展连上 daemon、关闭，都与具体浏览器无关（见 `launch.ts`），所以
 * 新增一个通道只新增一个实现文件加一行注册，内核不变
 * （`rules/design-patterns.md`：契约 / 实现 / 注册表 / 配置）。
 *
 * @module @free-lzj/dsh-browser-use/profiles/contract
 */

/** 一个浏览器通道（Edge / Chrome / Chromium…）。 */
export interface BrowserChannel {
  /** 通道 id，工具入参与返回里用它选通道。 */
  readonly id: string
  /** 给人看的名字。 */
  readonly label: string
  /**
   * 可执行文件候选，按优先顺序。
   * @param platform - 用于挑平台默认安装路径（Windows / macOS / Linux 各不同）。
   * @returns 可能存在的绝对路径；不存在的由调用方跳过。
   */
  candidates(platform: NodeJS.Platform): readonly string[]
}

/** 启动一个浏览器 profile 的入参。 */
export interface BrowserProfileLaunchRequest {
  /** 通道 id；缺省按注册顺序挑第一个装得上的。 */
  readonly channel?: string
  /** 启动时打开的地址；缺省 about:blank。 */
  readonly url?: string
  /**
   * `temporary`：现造一个用户数据目录，关闭时删掉（不碰用户自己的登录态）；
   * `persistent`：`~/.bsk/profiles/<name>`，登录一次以后一直能用。
   */
  readonly profile?: 'temporary' | 'persistent'
  /** 持久 profile 的名字，缺省 `default`。 */
  readonly name?: string
  /** 无头启动（`--headless=new`）。无头下扩展能否连上 daemon 取决于浏览器版本。 */
  readonly headless?: boolean
}

/** 启动成功后返回的实例。 */
export interface BrowserProfileInstance {
  /** daemon 眼里的浏览器实例 id，`bsk session start --browser <id>` 用它。 */
  readonly instance_id: string
  readonly channel: string
  readonly executable: string
  readonly profile_dir: string
  readonly pid: number
  readonly url: string
}
