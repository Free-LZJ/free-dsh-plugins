/**
 * 派单登记簿：一张单「派到第几轮了」。
 *
 * 为什么需要它，而不是直接按工单号去重：**同一张单会来好几封邮件，但性质不一样**。
 * 「已解决待测 → In progress」是退回，是新一轮活；「经办人从 A 改成 B」只是同一轮里
 * 换了个人，再派一次就是重复派单。两者的区别只有一个信号：Jira 通知正文里的
 * 「退回次数: 旧 新」。所以登记的是**轮次**，不是「来过没有」。
 *
 * 轮次缺失是常态而不是异常（改经办人那封就没有这一行），所以第一封必须能派出去：
 * 首次见到某张单时记 `round: null`——**显式的「未知」**，不是 0，也不是空串。之后
 * 来了带轮次的邮件（`5`）就比它新；再来的邮件若也不带轮次，沿用当前那一轮，判重。
 *
 * 文件落 `$DSH_HOME/dsh-workbench/dispatch-book.json`，与偏好、记录同一个目录、同一条
 * 写入路径（临时名 + rename，见 {@link writeJson}）。读坏了按空簿处理：一本读不出来的
 * 登记簿只该让下一封邮件多派一次，不该让整条流程停摆。
 *
 * @module @free-lzj/dsh-workbench/abilities/dedupe-book
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { STATE_DIR, writeJson } from '../store.ts'

/** 登记簿的文件名（在本包的状态目录下）。 */
export const BOOK_FILE = 'dispatch-book.json'

/**
 * 一张单派到哪了。
 *
 * `round` 为 `null` 表示**不知道**：Jira 没在通知里给退回次数（首次见，或者这封本来
 * 就不带那个字段）。它不等于「第 0 轮」——用 0 冒充的话，一封本该是第 5 轮的邮件会被
 * 判成「比 0 新」而重复派单。
 */
export interface DispatchMark {
  /** 这一轮是第几次退回；`null` 是「未知」。 */
  readonly round: number | null
  /** 登记时间（ISO）。只用于人看与排查，不参与判重。 */
  readonly at: string
  /** 触发这次登记的事件身份（邮件 uid 之类）。 */
  readonly ref?: string
}

/** 整本登记簿：键是业务身份（我们用的是 `jira:<单号>`）。 */
export type DispatchBook = Readonly<Record<string, DispatchMark>>

/**
 * 读登记簿。
 * @param home - 宿主家目录（`$DSH_HOME`）。
 * @returns 登记簿；文件不存在或读不出来时是空簿。
 */
export async function readBook(home: string): Promise<DispatchBook> {
  let text: string
  try {
    text = await readFile(join(home, STATE_DIR, BOOK_FILE), 'utf8')
  } catch {
    return {}
  }
  try {
    const parsed = JSON.parse(text) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const book: Record<string, DispatchMark> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value === null || typeof value !== 'object') continue
      const entry = value as Record<string, unknown>
      const round = entry['round']
      // 只认这条：`null`（未知）或非负整数。别的形状一律丢掉——手改坏的一行不该
      // 让这封邮件被判成「已经派过」而静默消失。
      if (round !== null && (typeof round !== 'number' || !Number.isInteger(round) || round < 0)) continue
      if (typeof entry['at'] !== 'string') continue
      book[key] = {
        round: round as number | null,
        at: entry['at'],
        ...(typeof entry['ref'] === 'string' ? { ref: entry['ref'] } : {}),
      }
    }
    return book
  } catch {
    return {}
  }
}

/**
 * 覆盖登记簿。
 * @param home - 宿主家目录（`$DSH_HOME`）。
 * @param book - 要落盘的登记簿。
 */
export async function writeBook(home: string, book: DispatchBook): Promise<void> {
  await writeJson(home, BOOK_FILE, book)
}

/**
 * 这封邮件算不算「新一轮」。
 *
 * 四句话：**没登记过的单永远是起点**，不管这一封有没有说轮次——第一封就派不出去，
 * 后面全都不用谈了。**簿里有记录、这封不说轮次**不算新一轮：它要么是同一轮里的伴随
 * 通知（改经办人），要么是模板没给这个字段，两种情况都不该重新派单。**之前不知道、
 * 现在知道了**算新的——上一封记的 `null` 只是猜不出，不是同一轮。其余按数值比大小：
 * 退回次数单调递增，`5` 比 `4` 新，重复的 `5` 不是新。
 * @param known - 登记簿里记着的轮次（`undefined` 表示这张单没登记过）。
 * @param incoming - 这封邮件给出的轮次（`null` 表示它没给）。
 * @returns 该不该重新派单。
 */
export function isNewRound(known: number | null | undefined, incoming: number | null): boolean {
  if (known === undefined) return true
  if (incoming === null) return false
  if (known === null) return true
  return incoming > known
}
