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
