/**
 * 从 `dsh-console` 改名过来时，盘上的状态怎么搬、规则里的事件名怎么改。
 *
 * 这一组钉住四件事：搬过去的文件一个不少、旧目录留着、第二次启动什么都不做、
 * 以及用户手写的 yml 只改 `trigger` 那一行（缩进、引号、行尾注释、CRLF 都不能动）。
 * 最后一条最容易写错：正则贪一点就会顺手把 `when:` 下的条件行也改了。
 *
 * @module @free-lzj/dsh-workbench/tests/state-migrate
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  LEGACY_STATE_DIR, migrateStateDir, STATE_MIGRATION_MARKER, STATE_MIGRATION_VERSION,
} from '../src/state-migrate.ts'
import { STATE_DIR } from '../src/store.ts'

/** 测试创建的 `$DSH_HOME`，用完删掉。 */
const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

/**
 * 一个临时 `$DSH_HOME`。
 * @returns 目录路径。
 */
function scratch(): string {
  const home = mkdtempSync(join(tmpdir(), 'dsh-workbench-migrate-'))
  homes.push(home)
  return home
}

/**
 * 写一个文件，父目录顺带建好。
 * @param path - 文件路径。
 * @param text - 内容。
 */
function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
}

describe('dsh-console → dsh-workbench', () => {
  it('把旧目录整棵搬过来，旧目录保留，规则里的事件名跟着改', () => {
    const home = scratch()
    const legacy = join(home, LEGACY_STATE_DIR)
    write(join(legacy, 'prefs.json'), '{"pinned":["mail"]}')
    write(join(legacy, 'records.json'), '{"notices":[],"log":[]}')
    write(join(legacy, 'rules', 'tasks.json'), '{"version":3,"tasks":[]}')
    write(join(legacy, 'rules', 'events', 'tool.yml'), 'trigger: console:tool\nflow: dsh-tool\n')

    const report = migrateStateDir(home)
    const target = join(home, STATE_DIR)
    expect(report?.from).toBe(legacy)
    expect(report?.to).toBe(target)

    // 文件与内容都在，子目录也搬了。
    expect(readFileSync(join(target, 'prefs.json'), 'utf8')).toBe('{"pinned":["mail"]}')
    expect(readFileSync(join(target, 'rules', 'tasks.json'), 'utf8')).toBe('{"version":3,"tasks":[]}')
    // 事件名改到现在的前缀，其余行不动。
    expect(readFileSync(join(target, 'rules', 'events', 'tool.yml'), 'utf8')).toBe(
      'trigger: workbench:tool\nflow: dsh-tool\n',
    )
    // 旧目录没删：升级出问题时用户还能拿回原文件。
    expect(existsSync(join(legacy, 'prefs.json'))).toBe(true)
    expect(existsSync(join(legacy, 'rules', 'events', 'tool.yml'))).toBe(true)

    const marker = JSON.parse(readFileSync(join(target, STATE_MIGRATION_MARKER), 'utf8')) as {
      version: number
      from: string
      copied: string[]
      retriggered: string[]
    }
    expect(marker.version).toBe(STATE_MIGRATION_VERSION)
    expect(marker.from).toBe(legacy)
    expect(marker.copied).toContain('prefs.json')
    expect(marker.retriggered).toContain(join('rules', 'events', 'tool.yml'))
  })

  it('第二次调用什么都不做：判据是标记，不是旧目录还在不在', () => {
    const home = scratch()
    write(join(home, LEGACY_STATE_DIR, 'prefs.json'), '{"pinned":[]}')

    expect(migrateStateDir(home)).toBeDefined()
    // 旧目录仍然在——用目录存在性当判据会每次启动重搬一遍。
    expect(existsSync(join(home, LEGACY_STATE_DIR))).toBe(true)
    expect(migrateStateDir(home)).toBeUndefined()
  })

  it('目标里已有的文件不覆盖：那可能是用户后来又装过的版本写的', () => {
    const home = scratch()
    write(join(home, LEGACY_STATE_DIR, 'prefs.json'), '{"pinned":["old"]}')
    write(join(home, STATE_DIR, 'prefs.json'), '{"pinned":["new"]}')

    const report = migrateStateDir(home)
    expect(report?.copied).toEqual([])
    expect(report?.skipped).toEqual(['prefs.json'])
    expect(readFileSync(join(home, STATE_DIR, 'prefs.json'), 'utf8')).toBe('{"pinned":["new"]}')
  })

  it('干净安装什么都不做，也不留标记文件', () => {
    const home = scratch()
    expect(migrateStateDir(home)).toBeUndefined()
    expect(existsSync(join(home, STATE_DIR))).toBe(false)
  })

  it('只改 trigger 那一行：缩进、引号、行尾注释与 CRLF 原样保留', () => {
    const home = scratch()
    const file = join(home, STATE_DIR, 'rules', 'events', 'tool.yml')
    write(file, "# 会话工具\r\nname: tool\r\ntrigger:   'console:tool'   # 工具调用\r\nflow: dsh\r\n")

    const report = migrateStateDir(home)
    expect(report?.retriggered).toEqual([join('rules', 'events', 'tool.yml')])
    expect(readFileSync(file, 'utf8')).toBe(
      "# 会话工具\r\nname: tool\r\ntrigger:   'workbench:tool'   # 工具调用\r\nflow: dsh\r\n",
    )
  })

  it('条件行里的同名文本不动：只认 trigger 字段本身', () => {
    const home = scratch()
    const file = join(home, STATE_DIR, 'rules', 'flows', 'tool.yml')
    write(file, 'when:\n  - event.type == "console:tool"\ntrigger: "console:tool"\n')

    const report = migrateStateDir(home)
    expect(report?.retriggered).toEqual([join('rules', 'flows', 'tool.yml')])
    expect(readFileSync(file, 'utf8')).toBe(
      'when:\n  - event.type == "console:tool"\ntrigger: "workbench:tool"\n',
    )
  })

  it('写到一半的临时文件不搬', () => {
    const home = scratch()
    write(join(home, LEGACY_STATE_DIR, 'prefs.json.1234.abcd.tmp'), '{"partial":')
    write(join(home, LEGACY_STATE_DIR, 'prefs.json'), '{"pinned":[]}')

    migrateStateDir(home)
    expect(existsSync(join(home, STATE_DIR, 'prefs.json.1234.abcd.tmp'))).toBe(false)
    expect(existsSync(join(home, STATE_DIR, 'prefs.json'))).toBe(true)
  })
})
