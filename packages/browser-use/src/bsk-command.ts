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
 * 拉起 `bsk` 时交给它的进程环境。
 *
 * `bsk` 自己会升级自己：`BSK_AUTO_UPDATE` 不设、或设成任何非 `off` 的值，daemon 就
 * 每 30 分钟查一次并把自己换成新版本。而这份扩展是随包分发的固定构建——上游一旦
 * 把 protocol 升到 2.0，换上去的 daemon 会在握手阶段以 `VersionTooOld` 断开，
 * 浏览器工具整套失效，现象却和「这个页面操作不了」长得一样。
 *
 * 所以这里只在用户没表态时替这个进程树关掉自动更新。显式设过的原样传下去，
 * 选择权留给用户；要恢复自动更新就设 `BSK_AUTO_UPDATE=on`。
 * @param env - 基准环境，默认当前进程的环境。
 * @returns 传给 `spawn` / `execFile` 的环境。
 */
export function bskEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  if (env['BSK_AUTO_UPDATE'] !== undefined) return env
  return { ...env, BSK_AUTO_UPDATE: 'off' }
}
