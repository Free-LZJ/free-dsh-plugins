/**
 * `dsh-console` 时代留在盘上的状态 → 现在的名字。
 *
 * 这个包从 `dsh-console` 改叫 `dsh-workbench`，两样东西必须跟着搬，否则升级等于清空：
 *
 * 1. **状态目录**：`$DSH_HOME/dsh-console/` 下的偏好、条目、执行体台账与规则文件
 *    （含 `tasks.json`）都在旧名字下面。只复制、不删旧目录，目标已存在的文件不覆盖——
 *    用户可能已经在两个版本之间来回装过，后来写的那份更新。
 * 2. **规则文件里的事件名**：`events/*.yml` 的 `trigger: console:tool` 要改成
 *    `trigger: workbench:tool`。执行体按 `triggerId` 查事件流，不改的话每条事件都落成
 *    「没有接…的事件流」的跳过——功能直接坏掉，而且坏得很安静。
 *
 * 两件事一起做、只做一次：标记文件写在**新**目录里。判据是标记而不是「旧目录还在不在」，
 * 因为搬完之后旧目录我们故意留着，用目录存在性判断会每次启动都重搬一遍。
 *
 * 同步实现：`apply()` 里规则引擎、执行体台账与宿主一构造就去读自己的文件，晚一步就会
 * 先读到空状态再回填。异步迁移会把这次序的正确性变成「Promise 调度恰好没插队」，不值得。
 *
 * @module @free-lzj/dsh-workbench/state-migrate
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { STATE_DIR } from './store.ts'

/** 改名前的状态目录名。 */
export const LEGACY_STATE_DIR = 'dsh-console'

/** 升级标记；写在**新**目录里，存在即表示这套升级做过了。 */
export const STATE_MIGRATION_MARKER = '.migrated-from-console.json'

/** 报告的版本号；将来若还要再动一次盘，靠它分辨是哪一轮写的。 */
export const STATE_MIGRATION_VERSION = 1

/** 一次升级做了什么。 */
export interface StateMigrationReport {
  /** 旧目录；`undefined` 表示盘上根本没有它（用户是从新版本装起的）。 */
  readonly from?: string
  /** 新目录。 */
  readonly to: string
  /** 复制过去的文件（相对新目录的路径）。 */
  readonly copied: readonly string[]
  /** 新目录里已经有、因而没覆盖的文件（相对新目录的路径）。 */
  readonly skipped: readonly string[]
  /** 改写过事件名的规则文件（相对新目录的路径）。 */
  readonly retriggered: readonly string[]
}

/**
 * 把旧状态目录搬过来，并把规则文件里的事件名改到现在的前缀。
 * @param home - `$DSH_HOME`。
 * @returns 这次做了什么；`undefined` 表示已经升级过、或盘上根本没有历史状态。
 */
export function migrateStateDir(home: string): StateMigrationReport | undefined {
  const to = join(home, STATE_DIR)
  const from = join(home, LEGACY_STATE_DIR)
  const marker = join(to, STATE_MIGRATION_MARKER)
  if (existsSync(marker)) return undefined
  const legacy = isDirectory(from)
  // 干净新装：旧目录、新目录都没有，没什么可搬的，也不留标记文件。
  if (!legacy && !isDirectory(to)) return undefined

  const copied: string[] = []
  const skipped: string[] = []
  if (legacy) copyTree(from, to, '', copied, skipped)
  const retriggered = retriggerRules(to)

  mkdirSync(to, { recursive: true })
  writeFileSync(marker, `${JSON.stringify({
    version: STATE_MIGRATION_VERSION,
    from: legacy ? from : null,
    migratedAt: new Date().toISOString(),
    copied,
    skipped,
    retriggered,
  }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })

  return { ...(legacy ? { from } : {}), to, copied, skipped, retriggered }
}

/** 是不是一个目录；不存在或不是目录都算 `false`。 */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * 递归复制一棵目录树。
 *
 * 符号链接不搬（搬过去指向的还是原来的位置，等于断的），`.tmp` 不搬（`writeJson` 写到
 * 一半崩掉留下的残渣，不是状态）。
 * @param from - 源目录。
 * @param to - 目标目录。
 * @param relative - 当前递归到的相对路径（首层为空串）。
 * @param copied - 复制成功的文件，追加。
 * @param skipped - 目标已存在、因而跳过的文件，追加。
 */
function copyTree(from: string, to: string, relative: string, copied: string[], skipped: string[]): void {
  for (const entry of readdirSync(join(from, relative), { withFileTypes: true })) {
    const child = relative === '' ? entry.name : join(relative, entry.name)
    if (entry.isDirectory()) {
      mkdirSync(join(to, child), { recursive: true })
      copyTree(from, to, child, copied, skipped)
      continue
    }
    if (!entry.isFile() || entry.name.endsWith('.tmp')) continue
    const target = join(to, child)
    if (existsSync(target)) {
      skipped.push(child)
      continue
    }
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(join(from, child), target)
    copied.push(child)
  }
}

/**
 * 规则文件里顶格的 `trigger:` 行。
 *
 * 只认旧前缀，并且把引号、行尾注释与缩进原样带上——用户手写过的文件不该因为一次升级
 * 被重排；认不出来的行一律不动。
 */
const LEGACY_TRIGGER = /^(\s*)trigger:(\s*)(['"]?)console:([^'"\s#]+)\3(\s*(?:#.*)?)$/

/**
 * 把新目录里所有规则文件的旧事件名改成新前缀。
 * @param to - 新状态目录。
 * @returns 改过的文件（相对新目录的路径）。
 */
function retriggerRules(to: string): string[] {
  const rules = join(to, 'rules')
  if (!isDirectory(rules)) return []
  const rewritten: string[] = []
  for (const relative of yamlFiles(rules, '')) {
    if (retriggerFile(join(rules, relative))) rewritten.push(join('rules', relative))
  }
  return rewritten
}

/** 递归列出 `.yml` / `.yaml` 文件。 */
function yamlFiles(directory: string, relative: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(join(directory, relative), { withFileTypes: true })) {
    const child = relative === '' ? entry.name : join(relative, entry.name)
    if (entry.isDirectory()) {
      found.push(...yamlFiles(directory, child))
      continue
    }
    if (entry.isFile() && /\.ya?ml$/.test(entry.name)) found.push(child)
  }
  return found
}

/**
 * 改写一个规则文件里的事件名。
 * @param file - 文件路径。
 * @returns 真的改了才返回 `true`。
 */
function retriggerFile(file: string): boolean {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return false
  }
  let changed = false
  const next = text.split('\n').map((line) => {
    // 保留行尾的 \r：混合行尾的文件不该因为改一行而整体变成另一种。
    const eol = line.endsWith('\r') ? '\r' : ''
    const body = eol === '' ? line : line.slice(0, -1)
    const match = LEGACY_TRIGGER.exec(body)
    if (match === null) return line
    changed = true
    const [, indent = '', space = ' ', quote = '', name = '', comment = ''] = match
    return `${indent}trigger:${space}${quote}workbench:${name}${quote}${comment}${eol}`
  }).join('\n')
  if (!changed) return false
  try {
    writeFileSync(file, next, 'utf8')
    return true
  } catch {
    return false
  }
}
