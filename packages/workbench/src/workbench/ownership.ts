/**
 * 工作台专属工作区的判定：只有它名下的工作区才允许整块从侧边栏隐藏。
 *
 * 工作台给会话记 `workspace` 是为了隐藏（派单、邮件路由的会话不进侧边栏）。
 * 但 `open_session` 现在把会话归到调用方指定的目录，那个目录往往是用户自己的
 * 项目工作区——照旧隐藏就会把用户的整个工作区连同几百个会话一起藏掉。
 *
 * @module @free-lzj/dsh-workbench/workbench/ownership
 */

import { isAbsolute, relative, resolve } from 'node:path'

/**
 * 目录是否落在工作台专属工作区根下（Windows 下大小写不敏感）。
 * @param path - 候选目录；通常是工作区的规范路径。
 * @param root - 专属工作区根；空字符串表示没配置。
 * @returns 落在根下（含根本身）时为 true。
 */
export function isWorkbenchWorkspace(path: string | undefined, root: string | undefined): boolean {
  if (path === undefined || path === '' || root === undefined || root.trim() === '') return false
  const target = resolve(path).toLowerCase()
  const base = resolve(root.trim()).toLowerCase()
  if (target === base) return true
  const down = relative(base, target)
  return down !== '' && !down.startsWith('..') && !isAbsolute(down)
}
