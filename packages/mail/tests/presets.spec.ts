/**
 * 发货预设的守门测试。
 *
 * 为什么需要它：`@deepseek-ai/dsh-agent-preset` 的 `plugins` 是**完整子插件列表**，
 * 不是「在标准集上追加」。漏写工具插件不会报错、不会告警，只会让会话安静地没有工具——
 * 线上表现是 agent 反复 `working_directory` 探测目录、读不了文件、跑不了命令，
 * 几十秒后无声结束，留个「什么都没查出来」的结果。E2E 实测踩过这个坑。
 *
 * 所以这里不看 YAML 语义，只看「有没有列出来」：预设文件是随包发货的静态资源，
 * 结构简单且稳定，按缩进抠 `- id: <插件 id>` 就够，也不必为一个断言引入 YAML 依赖。
 *
 * @module @free-lzj/dsh-mail/tests/presets
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const PRESETS = join(dirname(fileURLToPath(import.meta.url)), '..', 'presets')

/** 顶层子插件行（`plugins:` 下缩进 10 格）。 */
const PLUGIN_ROW = /^ {10}- id: (\S+)$/gm

/** 预设文件 → 它的 `config.id`。 */
const FILES = {
  'github.patch.yml': 'digest-worker',
  'jira.patch.yml': 'ticket-worker',
} as const

/**
 * 两个 worker 预设都必须有的插件。
 *
 * 依据是它们 persona 里承诺的能力：读文件、搜索、跑命令、看仓库里的 skill 与 AGENTS.md。
 * 特意**不**包含 `tool-web`／git 类工具——那是 persona 明确排除的。
 */
const REQUIRED = [
  'persona',
  'agent-instructions',
  'time-context',
  'tool-fs',
  'tool-fs-search',
  'tool-jobs',
  'skill-filesystem',
  'tool-skill',
  'compaction',
] as const

function pluginRows(file: string): string[] {
  const text = readFileSync(join(PRESETS, file), 'utf8')
  return [...text.matchAll(PLUGIN_ROW)].map(match => match[1] as string)
}

describe('发货预设', () => {
  for (const [file, id] of Object.entries(FILES)) {
    describe(file, () => {
      it('声明了预期的 preset id', () => {
        const text = readFileSync(join(PRESETS, file), 'utf8')
        expect(text).toContain(`id: ${id}`)
        expect(text).toContain(`'${'@deepseek-ai/dsh-agent-preset'}'`)
      })

      it('列全了 persona 承诺的工具插件', () => {
        const rows = pluginRows(file)
        expect(rows.length).toBeGreaterThan(REQUIRED.length - 1)
        for (const plugin of REQUIRED) expect(rows, `${file} 缺插件 ${plugin}`).toContain(plugin)
      })

      it('至少有一条可执行的 shell（两个平台各一条，靠 disabled 二选一）', () => {
        const rows = pluginRows(file)
        expect(rows).toContain('tool-pwsh')
        expect(rows).toContain('tool-bash')
        const text = readFileSync(join(PRESETS, file), 'utf8')
        // 平台分支必须靠 !!js 表达式互斥，否则 Windows 上会同时挂两个 shell。
        expect(text).toContain("tool-bash'\n            disabled: !!js process.platform === 'win32'")
        expect(text).toContain("tool-pwsh'\n            disabled: !!js process.platform !== 'win32'")
      })

      it('没有挂 web 工具（persona 明确排除）', () => {
        expect(pluginRows(file)).not.toContain('tool-web')
      })
    })
  }

  it('github 预设把 CI 失败日志写死成 gh 只读命令', () => {
    const text = readFileSync(join(PRESETS, 'github.patch.yml'), 'utf8')
    expect(text).toContain('gh run view <run-id> --repo <owner>/<repo> --log-failed')
  })
})
