/**
 * 生成 `src/abilities/catalog/services.generated.ts`：把 DSH 源码里注册的宿主服务扫出来。
 *
 * 判据是服务基类的构造函数——`class XxxService extends Service` 里那句
 * `super(ctx, '<name>')`，第二个参数就是 `ctx.<name>`。额外参数（如
 * `{ namespace: 'session' }`）不影响识别。
 *
 * 生成物必须是确定性的：文件按相对路径字典序扫、服务按 name 字典序排，同一份
 * 源码跑两次得到同样字节。
 *
 * 用法：
 *   pnpm --filter @free-lzj/dsh-workbench gen
 *   DSH_SOURCE=/path/to/deepseek-harness pnpm --filter @free-lzj/dsh-workbench gen
 *
 * @module @free-lzj/dsh-workbench/abilities/scripts/scan-abilities
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { AbilityGroup } from '../src/abilities/protocol.ts'

/** DSH 源码仓库的缺省位置（本机 checkout；不是本插件仓库）。 */
const DEFAULT_SOURCE_ROOT = 'D:\\open\\deepseek-harness'

/** 这些目录里不会有宿主服务：依赖、构建产物、测试与夹具。 */
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'lib', 'dist', 'tests', 'test', 'fixtures'])

/** 声明文件、测试桩与 e2e 装配脚本不算宿主服务。 */
const SKIPPED_FILE = /\.d\.ts$|\.(?:spec|test|e2e)\.tsx?$/

/** `super(ctx, 'name')` / `super(ctx, "name")`；名字之后允许再接参数。 */
const SERVICE_REGISTRATION = /super\(\s*ctx\s*,\s*(['"])([^'"]+)\1/g

/** 类声明：用来把 `super(...)` 之前最近的那段 JSDoc 找出来。 */
const CLASS_DECLARATION = /\bclass\s+[A-Za-z_$][\w$]*/g

/**
 * domain → group。domain 是 `packages/<domain>/<pkg>/...` 的第一段。
 *
 * 只放「这整片域天然就是某类能力」的 domain；`api`、`core`、`client`、
 * `host`、`experimental` 这类容器域下一段包名才带领域词，交给包名兜底。
 */
const DOMAIN_GROUPS: Readonly<Record<string, AbilityGroup>> = {
  // 会话
  session: 'session',
  'session-query': 'session',
  // 工作区
  workspace: 'workspace',
  // 文件
  fs: 'file',
  // 跑东西：shell / 终端 / 进程 / 后台任务 / 沙箱 / ssh
  shell: 'exec',
  terminal: 'exec',
  subprocess: 'exec',
  jobs: 'exec',
  sandbox: 'exec',
  ssh: 'exec',
  // 调度
  schedule: 'schedule',
  // 模型
  llm: 'model',
  // MCP
  mcp: 'mcp',
  // 技能
  skill: 'skill',
  // 代理 / 子代理 / 团队
  subagent: 'agent',
  team: 'agent',
  // 目标 / 待办 / 计划
  goal: 'goal',
  todo: 'goal',
  plan: 'goal',
  // 网络
  web: 'net',
}

/**
 * 包名兜底：domain 没命中时，再看 `<pkg>` 的前缀。
 *
 * 为什么需要它：`packages/core/session`（`sessions`）、
 * `packages/api/session-controller`（`sessionController`）都挂在容器域下，
 * 只看 domain 会让「会话」整组掉进 other，页面就看不见了。
 * 顺序有意义：先命中的赢（`session-controller` 归 session，不会被别的规则抢走）。
 */
const PACKAGE_GROUP_PATTERNS: readonly (readonly [RegExp, AbilityGroup])[] = [
  [/^session/, 'session'],
  [/^(?:workspace|worktree)/, 'workspace'],
  [/^(?:fs|file|attachment)/, 'file'],
  [/^(?:shell|terminal|subprocess|job)/, 'exec'],
  [/^schedule/, 'schedule'],
  [/^(?:llm|model)/, 'model'],
  [/^mcp/, 'mcp'],
  [/^skill/, 'skill'],
  [/^(?:agent|subagent|team)/, 'agent'],
  [/^(?:goal|todo|plan)/, 'goal'],
  [/^(?:web|fetch|folder)/, 'net'],
]

/** 生成物里的一行。 */
interface ScannedService {
  readonly name: string
  readonly group: AbilityGroup
  readonly summary: string
}

/** 缺省排序：按 UTF-16 码元比较，与 locale 无关，保证跨机器一致。 */
function compareStrings(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

/**
 * 递归收集要读的源文件，返回相对 `packages/` 的 POSIX 风格路径（已排序）。
 * @param packagesRoot - DSH 源码的 `packages` 目录。
 * @returns 相对路径列表。
 */
function collectSourceFiles(packagesRoot: string): readonly string[] {
  const files: string[] = []
  const visit = (directory: string, prefix: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) continue
        visit(join(directory, entry.name), relativePath)
      } else if (entry.isFile()) {
        if (!/\.tsx?$/.test(entry.name)) continue
        if (SKIPPED_FILE.test(entry.name)) continue
        files.push(relativePath)
      }
    }
  }
  visit(packagesRoot, '')
  return files.sort(compareStrings)
}

/**
 * 从相对路径推断分组。
 * @param relativePath - `<domain>/<pkg>/...`。
 * @returns 分组。
 */
function groupFor(relativePath: string): AbilityGroup {
  const [domain = '', pkg = ''] = relativePath.split('/')
  const byDomain = DOMAIN_GROUPS[domain]
  if (byDomain !== undefined) return byDomain
  for (const [pattern, group] of PACKAGE_GROUP_PATTERNS) {
    if (pattern.test(pkg)) return group
  }
  return 'other'
}

/**
 * 把一段 JSDoc 拆成正文行：去掉注释起止标记与行首 `*`，丢掉空行和纯 `@tag` 行。
 * @param comment - 整段 JSDoc 原文。
 * @returns 正文行。
 */
function docLines(comment: string): readonly string[] {
  return comment
    .replace(/^\/\*\*/, '')
    .replace(/\*\/$/, '')
    .split(/\r?\n/)
    .map(line => line.replace(/^\s*\*(?!\/)\s?/, '').trim())
    .filter(line => line.length > 0 && !line.startsWith('@'))
}

/**
 * JSDoc 的第一句：第一个非空行，按 `。` / `. ` / 换行切开。
 * @param comment - 整段 JSDoc 原文。
 * @returns 第一句（可能为空串）。
 */
function firstSentence(comment: string): string {
  const [line = ''] = docLines(comment)
  let end = line.length
  const period = line.indexOf('。')
  if (period >= 0) end = Math.min(end, period)
  const englishPeriod = line.search(/\.\s/)
  if (englishPeriod >= 0) end = Math.min(end, englishPeriod)
  return line.slice(0, end).trim()
}

/**
 * 截断到 60 个字符（按码点算，不切开代理对），超出时以省略号收尾。
 * @param text - 原文。
 * @returns 至多 60 个字符。
 */
function truncate(text: string): string {
  const characters = [...text]
  if (characters.length <= 60) return text
  return `${characters.slice(0, 59).join('')}…`
}

/**
 * 找类声明之前最近的一段 JSDoc，取它的第一句。
 * @param source - 整个文件的文本。
 * @param declarationIndex - 该类声明的位置。
 * @param name - 服务名（没有文档时拼兜底说明）。
 * @returns 一句话简介，至多 60 字。
 */
function summaryFor(source: string, declarationIndex: number, name: string): string {
  const fallback = `${name} 服务`
  let searchFrom = declarationIndex
  while (searchFrom >= 0) {
    const docStart = source.lastIndexOf('/**', searchFrom)
    if (docStart < 0) return fallback
    const docEnd = source.indexOf('*/', docStart)
    if (docEnd >= 0 && docEnd < declarationIndex) {
      const sentence = firstSentence(source.slice(docStart, docEnd + 2))
      return sentence === '' ? fallback : truncate(sentence)
    }
    searchFrom = docStart - 1
  }
  return fallback
}

/**
 * 扫一份文件里的服务注册。
 * @param relativePath - 相对 `packages/` 的路径（用来推断分组）。
 * @param source - 文件文本。
 * @returns 该文件里的服务（同一文件内按出现顺序）。
 */
function scanFile(relativePath: string, source: string): readonly ScannedService[] {
  const group = groupFor(relativePath)
  const found: ScannedService[] = []
  SERVICE_REGISTRATION.lastIndex = 0
  for (let match = SERVICE_REGISTRATION.exec(source); match !== null; match = SERVICE_REGISTRATION.exec(source)) {
    const name = match[2] ?? ''
    if (name === '') continue
    // 最近的类声明：super(...) 所在的类。
    let declarationIndex = match.index
    CLASS_DECLARATION.lastIndex = 0
    for (let declaration = CLASS_DECLARATION.exec(source); declaration !== null; declaration = CLASS_DECLARATION.exec(source)) {
      if (declaration.index >= match.index) break
      declarationIndex = declaration.index
    }
    found.push({ name, group, summary: summaryFor(source, declarationIndex, name) })
  }
  return found
}

/**
 * 把散装字段转义成单引号字符串字面量的内容。
 * @param value - 原文。
 * @returns 转义后的文本。
 */
function escapeSingleQuoted(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
}

/**
 * 渲染生成文件的全部内容。
 * @param services - 已按 name 排序的服务。
 * @returns 文件文本（以换行结尾）。
 */
function render(services: readonly ScannedService[]): string {
  const rows = services
    .map(service => `  { name: '${escapeSingleQuoted(service.name)}', group: '${service.group}', summary: '${escapeSingleQuoted(service.summary)}' },`)
    .join('\n')
  return `/**
 * 宿主服务清单（**生成文件，勿手改**）。
 *
 * 由 \`pnpm --filter @free-lzj/dsh-workbench gen\` 从 DSH 源码里的
 * \`super(ctx, '<name>')\` 扫出来；CI 会校验它与源码一致，避免源码更新后清单
 * 悄悄过期。
 *
 * @module @free-lzj/dsh-workbench/abilities/catalog/services.generated
 */

import type { AbilityGroup } from '../protocol.ts'

/** 一条宿主服务。 */
export interface GeneratedService {
  /** \`ctx.<name>\` 的服务名。 */
  readonly name: string
  readonly group: AbilityGroup
  /** 一句话：这个服务负责什么。 */
  readonly summary: string
}

/** 全部宿主服务。 */
export const GENERATED_SERVICES: readonly GeneratedService[] = [
${rows}
]
`
}

/** 从环境变量或缺省位置解析 DSH 源码仓库根。 */
function sourceRoot(): string {
  return process.env.DSH_SOURCE ?? DEFAULT_SOURCE_ROOT
}

/** 入口：扫描、生成、打印统计。 */
function main(): void {
  const root = sourceRoot()
  const packagesRoot = join(root, 'packages')
  if (!existsSync(packagesRoot) || !statSync(packagesRoot).isDirectory()) {
    console.error(`找不到 DSH 源码的 packages 目录：${packagesRoot}`)
    console.error('DSH_SOURCE 应指向 deepseek-harness 仓库根（其下有 packages/<domain>/<pkg>/）：')
    console.error('  DSH_SOURCE=D:\\open\\deepseek-harness pnpm --filter @free-lzj/dsh-workbench gen')
    process.exitCode = 1
    return
  }

  const files = collectSourceFiles(packagesRoot)
  /** name → 第一条（路径字典序最靠前的那条）注册。 */
  const byName = new Map<string, ScannedService>()
  for (const relativePath of files) {
    let source: string
    try {
      source = readFileSync(join(packagesRoot, ...relativePath.split('/')), 'utf8')
    } catch (error) {
      console.error(`读不了 ${relativePath}：${error instanceof Error ? error.message : String(error)}`)
      process.exitCode = 1
      return
    }
    for (const service of scanFile(relativePath, source)) {
      if (!byName.has(service.name)) byName.set(service.name, service)
    }
  }

  const services = [...byName.values()].sort((left, right) => compareStrings(left.name, right.name))
  const groups = new Set(services.map(service => service.group))

  const here = dirname(fileURLToPath(import.meta.url))
  const outputPath = resolve(here, '..', 'src', 'abilities', 'catalog', 'services.generated.ts')
  mkdirSync(dirname(outputPath), { recursive: true })
  writeFileSync(outputPath, render(services), 'utf8')

  console.log(`扫到 ${services.length} 个服务（${groups.size} 个分组）`)
}

main()
