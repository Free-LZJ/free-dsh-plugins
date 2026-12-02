/**
 * 隐藏集合：侧边栏要不要略过某个会话、某个工作区。
 *
 * 它单独落盘，而不是每次从 runs.json 的行里推出来。行是历史，会被淘汰（只留最近
 * 几百条）；隐藏是现在的选择，一条会话被藏起来这件事不能因为台账写满就失效——以前
 * 直接筛行，淘汰一次就有会话从侧边栏冒出来，看起来像侧边栏在乱跳。
 *
 * 行上的 `hidden` / `hideWorkspace` 仍然写，但它们是这份集合的快照（读盘时按集合
 * 校正），权威只有这里。
 *
 * @module @free-lzj/dsh-workbench/runs/hidden
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { STATE_DIR, writeJson } from '../store.ts'
import { backupBroken } from './store.ts'
import type { RunRecord } from './types.ts'

/** 隐藏集合文件名。 */
export const HIDDEN_FILE = 'runs-hidden.json'

/** 落盘形状；版本号让下一次结构变化有迁移入口。 */
export interface HiddenFile {
  readonly version: 1
  /** 要略过的会话。 */
  readonly sessions: readonly string[]
  /** 要整块略过的工作区（只有工作台专属根下的会进来）。 */
  readonly workspaces: readonly string[]
}

/** 一份空集合。 */
export function emptyHidden(): HiddenFile {
  return { version: 1, sessions: [], workspaces: [] }
}

/** 读盘结果：文件不存在与文件坏掉要分开——前者是「还没迁到这个形状」，后者要留证据。 */
export type HiddenRead =
  | { readonly kind: 'ok'; readonly file: HiddenFile }
  | { readonly kind: 'missing' }
  | { readonly kind: 'broken'; readonly backup?: string }

/**
 * 读回隐藏集合。
 *
 * 文件不存在**不算**出错：旧版本根本没有这个文件，调用方会从台账行里回填。
 * 解析失败才是出错，那时先把坏文件改名留档，再让调用方按行回填——不做这一步，
 * 下一次写盘就会把坏文件覆盖掉，事后再想查为什么丢了隐藏状态就无从下手。
 * @param home - DSH 数据目录。
 * @returns 读取结果。
 */
export async function readHidden(home: string): Promise<HiddenRead> {
  let text: string
  try {
    text = await readFile(join(home, STATE_DIR, HIDDEN_FILE), 'utf8')
  } catch (error: unknown) {
    const code = (error as { readonly code?: string } | undefined)?.code
    return code === 'ENOENT' ? { kind: 'missing' } : { kind: 'broken' }
  }
  try {
    return { kind: 'ok', file: migrateHidden(JSON.parse(text) as unknown) }
  } catch {
    const backup = await backupBroken(home, HIDDEN_FILE)
    return backup === undefined ? { kind: 'broken' } : { kind: 'broken', backup }
  }
}

/**
 * 写回隐藏集合。
 * @param home - DSH 数据目录。
 * @param file - 要落的集合。
 */
export async function writeHidden(home: string, file: HiddenFile): Promise<void> {
  await writeJson(home, HIDDEN_FILE, file)
}

/**
 * 把任意形状迁成当前形状。
 *
 * 只认字符串、去重保序：隐藏集合是「一组 id」，重复或空串没有任何意义，留着只会
 * 让下面的判定多做一次无谓的集合运算。
 * @param value - 读盘出来的任意结构。
 * @returns 可用的隐藏集合。
 */
export function migrateHidden(value: unknown): HiddenFile {
  if (typeof value !== 'object' || value === null) return emptyHidden()
  const document = value as Record<string, unknown>
  return { version: 1, sessions: stringIds(document['sessions']), workspaces: stringIds(document['workspaces']) }
}

/**
 * 从台账行里回填隐藏集合。
 *
 * 只在隐藏集合文件缺失或损坏时用：旧版本没有独立文件，那时「藏起来」这个事实只
 * 存在于行上。回填完立刻落盘，之后就以集合为准。
 * @param rows - 台账行。
 * @returns 回填出来的集合。
 */
export function hiddenFromRows(rows: readonly RunRecord[]): HiddenFile {
  const sessions: string[] = []
  const workspaces: string[] = []
  for (const row of rows) {
    if (row.hidden !== true) continue
    if (row.sessionId !== undefined) sessions.push(row.sessionId)
    if (row.hideWorkspace === true && row.workspace !== undefined) workspaces.push(row.workspace)
  }
  return migrateHidden({ sessions, workspaces })
}

/**
 * 合并两份集合（先左后右，去重保序）。
 * @param left - 先来的集合。
 * @param right - 后来的集合。
 * @returns 合并结果。
 */
export function mergeHidden(left: HiddenFile, right: HiddenFile): HiddenFile {
  return migrateHidden({ sessions: [...left.sessions, ...right.sessions], workspaces: [...left.workspaces, ...right.workspaces] })
}

/**
 * 记下「这个会话被藏起来了」，必要时连带整个工作区。
 * @param file - 当前集合。
 * @param sessionId - 会话 id。
 * @param workspace - 会话所在工作区；归属还没落定时缺省。
 * @param hideWorkspace - 是否整块隐藏该工作区。
 * @returns 新的集合。
 */
export function hiddenWith(file: HiddenFile, sessionId: string, workspace: string | undefined, hideWorkspace: boolean): HiddenFile {
  return migrateHidden({
    sessions: [...file.sessions, sessionId],
    workspaces: hideWorkspace && workspace !== undefined ? [...file.workspaces, workspace] : file.workspaces,
  })
}

/**
 * 取消「这个会话被藏起来了」。
 * @param file - 当前集合。
 * @param sessionId - 要放回的会话。
 * @param workspace - 会话所在工作区；未知时缺省。
 * @param keepWorkspaceHidden - 同一工作区里还有别的行要求整块隐藏时传 true。
 * @returns 新的集合。
 */
export function hiddenWithout(file: HiddenFile, sessionId: string, workspace: string | undefined, keepWorkspaceHidden: boolean): HiddenFile {
  return migrateHidden({
    sessions: file.sessions.filter((id) => id !== sessionId),
    workspaces: workspace === undefined || keepWorkspaceHidden ? file.workspaces : file.workspaces.filter((id) => id !== workspace),
  })
}

/** 从任意值里取一组非空字符串（去重保序）。 */
function stringIds(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  for (const item of value) if (typeof item === 'string' && item !== '') seen.add(item)
  return [...seen]
}
