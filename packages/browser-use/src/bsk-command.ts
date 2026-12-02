/**
 * `bsk` 可执行文件的位置。
 *
 * 存在覆盖入口，是因为一台机器上可能同时装着旧的全局版本和扩展真正配对的那个：
 * 挑错了不会报「二进制不对」，只会变成一个看不懂的传输错误。
 *
 * 单独成模块是为了让启动临时 profile 的那条路径（`profiles/launch.ts`）和 MCP
 * 通道用同一个判定，不必各自读一遍环境变量。
 *
 * @module @free-lzj/dsh-browser-use/bsk-command
 */

/** `bsk` 可执行文件（`DSH_BSK_PATH` 可覆盖）。 */
export function bskCommand(): string {
  return process.env['DSH_BSK_PATH'] ?? 'bsk'
}

/**
 * 默认交给 daemon 的空闲窗口。
 *
 * daemon 只在「没有浏览器、也没有会话」时计空闲，默认 10 分钟就自己退场
 * （`BSK_DAEMON_IDLE` 不设时）。对交互式使用太短：关掉浏览器去开个会，回来时
 * daemon 已经不在了，下一次工具调用要么静默等一次冷启动，要么在拉不起子进程的宿主里
 * 直接失败（Windows 的 Job Object 不允许 breakaway，报 `os error 5`）。
 * 常驻的代价只是一个本机进程，所以把窗口拉到 12 小时：够一个工作日，跨天不用管。
 */
const DEFAULT_DAEMON_IDLE = '12h'

/**
 * 这个 Host 的 `bsk mcp` 子进程共用的 caller scope 名。
 *
 * 插件里有两个 `bsk mcp` 子进程：一个由 MCP 客户端拉起，服务模型手里的工具；一个由
 * `mcp-tabs` 拉起，只为 `@` 菜单列一次标签页。daemon 默认给每个 MCP 连接分配
 * `mcp:<pid>:<nonce>` 这种一次性 scope，于是两半被当成两个互不相干的 agent，各自
 * `bsk_session start` 出一个会话——菜单那个还常驻不退。会话一多，扩展里的跨会话
 * 借用校验还会把「借用户窗口里的页」判成抢别人的窗口。
 *
 * 给同一个 Host 一个稳定名字，两半就落在同一个 scope、同一个会话上。用 Host 的 pid
 * 而不是 DSH 的会话 id：pid 天然区分同一台机器上的多个 Host，也不用跟 DSH 的语义绑定。
 * @param env - 基准环境，`BSK_SCOPE` 由用户显式指定时以用户的为准。
 * @returns 传给 `bsk` 的 scope 名。
 */
export function bskScopeName(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env['BSK_SCOPE']?.trim()
  if (explicit !== undefined && explicit !== '') return explicit
  return `dsh-host-${process.pid}`
}

/**
 * 只含 scope 的环境增量。
 *
 * MCP 客户端会把这个对象合到它自己清洗过的环境上，所以能传的只有这一个键：整个
 * `process.env` 会把运行环境里的凭证一起带出去。
 * @param env - 基准环境。
 * @returns 合并给 `bsk mcp` 子进程的环境增量。
 */
export function bskScopeEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return { BSK_SCOPE: bskScopeName(env) }
}

/**
 * 拉起 `bsk` 时交给它的进程环境。
 *
 * `bsk` 自己会升级自己：`BSK_AUTO_UPDATE` 不设、或设成任何非 `off` 的值，daemon 就
 * 每 30 分钟查一次并把自己换成新版本。而这份扩展是随包分发的固定构建——上游一旦
 * 把 protocol 升到 3.0，换上去的 daemon 会在握手阶段以 `VersionTooOld` 断开，
 * 浏览器工具整套失效，现象却和「这个页面操作不了」长得一样。
 *
 * 第三个默认值把两个 `bsk mcp` 子进程接到同一个 caller scope 上（见
 * {@link bskScopeName}），否则同一份 Host 里会多出常驻会话，借用校验也会误判。
 *
 * 三个默认值都只在用户没表态时补，显式设过的原样传下去：要恢复自动更新就设
 * `BSK_AUTO_UPDATE=on`，要让 daemon 按默认的短窗口退场就设 `BSK_DAEMON_IDLE`
 * （例：`10m`），要自己隔离 scope 就设 `BSK_SCOPE`；三个都设了就一个字节都不动。
 * @param env - 基准环境，默认当前进程的环境。
 * @returns 传给 `spawn` / `execFile` 的环境。
 */
export function bskEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const defaults: Record<string, string> = {}
  if (env['BSK_AUTO_UPDATE'] === undefined) defaults['BSK_AUTO_UPDATE'] = 'off'
  if (env['BSK_DAEMON_IDLE'] === undefined) defaults['BSK_DAEMON_IDLE'] = DEFAULT_DAEMON_IDLE
  const scope = env['BSK_SCOPE']?.trim()
  if (scope === undefined || scope === '') defaults['BSK_SCOPE'] = bskScopeName(env)
  if (Object.keys(defaults).length === 0) return env
  return { ...env, ...defaults }
}
