#!/usr/bin/env node
/**
 * 六个包各自独立版本，发版时要同时改 package.json 与两份根 README 的包表。
 * 手改三处很容易漏，而且漏了只有到 npm 上才发现；这个脚本把这段收敛成一条命令，
 * 并让 CI 用同一套判断机械校验。
 *
 * 用法：
 *   node scripts/versions.mjs bump [--base <ref>] [--only workbench,mail] [--minor|--major] [--dry-run] [--force]
 *   node scripts/versions.mjs check
 *
 * bump 的基线是最近一条 `chore(release)` 提交：它之后动过的包就是这次要发版的包。
 * 首次发版（仓库里还没有这种提交）用 --only 或 --base 显式给。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const README_FILES = ['README.md', 'README.en.md']
const RELEASE_SUBJECT = /^chore\(release\):/

function git(args, { allowFailure = false } = {}) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  } catch (error) {
    if (allowFailure) return ''
    throw new Error(`git ${args.join(' ')} 失败：${error.stderr?.toString() || error.message}`)
  }
}

function commitExists(ref) {
  try {
    execFileSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: root, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function readPackages() {
  return readdirSync(join(root, 'packages'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .flatMap((dir) => {
      const file = join(root, 'packages', dir, 'package.json')
      if (!existsSync(file)) return []
      const manifest = JSON.parse(readFileSync(file, 'utf8'))
      if (typeof manifest.name !== 'string' || typeof manifest.version !== 'string') return []
      return [{ dir, name: manifest.name, file, version: manifest.version }]
    })
}

function parseArgs(argv) {
  const options = {
    command: argv[0] ?? '',
    level: 'patch',
    only: [],
    base: process.env.RELEASE_BASE ?? '',
    dryRun: false,
    force: false,
  }
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--force') options.force = true
    else if (arg === '--minor') options.level = 'minor'
    else if (arg === '--major') options.level = 'major'
    else if (arg === '--base') options.base = argv[(index += 1)] ?? ''
    else if (arg === '--only') {
      options.only = (argv[(index += 1)] ?? '').split(',').map((name) => name.trim()).filter(Boolean)
    } else throw new Error(`未知参数：${arg}`)
  }
  return options
}

function bumpVersion(version, level) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  if (!match) throw new Error(`无法递增的版本号：${version}`)
  const [major, minor, patch] = match.slice(1).map(Number)
  if (level === 'major') return `${major + 1}.0.0`
  if (level === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

/** 最近一条发版提交；skip=1 用来找「上一条」，check 里判断空发时用得上。 */
function lastReleaseCommit(skip = 0) {
  const args = ['log', '--grep=^chore(release):', '--format=%H']
  if (skip > 0) args.push(`--skip=${skip}`)
  args.push('-1')
  return git(args, { allowFailure: true })
}

function changedPaths(base) {
  if (!commitExists(base)) return null
  const output = git(['diff', '--name-only', base, 'HEAD'])
  return output ? output.split('\n').filter(Boolean) : []
}

function touchedDirs(paths) {
  const dirs = new Set()
  for (const path of paths) {
    const match = /^packages\/([^/]+)\//.exec(path)
    if (match) dirs.add(match[1])
  }
  return dirs
}

/** package.json 里直接替换 version 值，避免 JSON.stringify 重排格式、改掉别的字段。 */
function writeVersion(pkg, next) {
  const raw = readFileSync(pkg.file, 'utf8')
  const pattern = /("version"\s*:\s*")([^"]+)(")/
  if (!pattern.test(raw)) throw new Error(`${pkg.file} 里找不到 version 字段`)
  writeFileSync(pkg.file, raw.replace(pattern, `$1${next}$3`), 'utf8')
}

/** 根 README 的包表一行一个包，版本号是行内第一个反引号数字。 */
function syncReadme(readme, pkg, next, { dryRun }) {
  const file = join(root, readme)
  const raw = readFileSync(file, 'utf8')
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const lines = raw.split(/\r?\n/)
  const marker = `](packages/${pkg.dir}/README.md)`
  let changed = 0
  const updated = lines.map((line) => {
    if (!line.includes(marker) || !line.includes(pkg.name)) return line
    const current = /^(.*?`)(\d+\.\d+\.\d+)(`)/.exec(line)
    if (!current) throw new Error(`${readme} 里 ${pkg.name} 那一行找不到版本号`)
    if (current[2] === next) return line
    changed += 1
    return line.replace(/(`)(\d+\.\d+\.\d+)(`)/, `$1${next}$3`)
  })
  if (changed === 0) throw new Error(`${readme} 里没有 ${pkg.name} 的版本行，包表与 packages/ 对不上`)
  if (!dryRun) writeFileSync(file, updated.join(eol), 'utf8')
  return changed
}

function bump(options, packages) {
  const byDir = new Map(packages.map((pkg) => [pkg.dir, pkg]))
  let targets

  if (options.only.length > 0) {
    targets = options.only.map((dir) => {
      const pkg = byDir.get(dir)
      if (!pkg) throw new Error(`packages/ 下没有 ${dir}；现有：${packages.map((item) => item.dir).join(', ')}`)
      return pkg
    })
  } else {
    const base = options.base || lastReleaseCommit()
    if (!base) {
      throw new Error(
        '找不到上次发版提交（chore(release)），也没有 --base；首次发版请显式列包，例如 --only workbench,mail',
      )
    }
    const paths = changedPaths(base)
    if (paths === null) throw new Error(`--base ${base} 不是这个仓库里能解析的提交`)
    if (paths.length === 0) throw new Error(`${base} 之后没有提交；没有需要发版的包`)
    const dirs = touchedDirs(paths)
    targets = packages.filter((pkg) => dirs.has(pkg.dir))
    if (targets.length === 0) {
      throw new Error(`${base} 之后没有 packages/ 下的改动；用 --only 显式指定要发版的包`)
    }
  }

  // 连跑两次会双重 +1：package.json 已有未提交改动时停下来，除非 --force。
  if (!options.force) {
    const dirty = git(['status', '--porcelain', '--', ...targets.map((pkg) => `packages/${pkg.dir}/package.json`)])
    if (dirty) {
      throw new Error(
        `这些包的 package.json 已有未提交改动，疑似已经 bump 过：\n${dirty}\n确认要再来一次就加 --force`,
      )
    }
  }

  console.log(options.dryRun ? '试运行（不写文件）：' : '版本递增：')
  for (const pkg of targets) {
    const next = bumpVersion(pkg.version, options.level)
    if (!options.dryRun) writeVersion(pkg, next)
    console.log(`  ${pkg.name.padEnd(30)} ${pkg.version} → ${next}`)
    for (const readme of README_FILES) {
      const changed = syncReadme(readme, pkg, next, options)
      console.log(`    ${readme}：${changed} 行已同步`)
    }
  }

  if (options.dryRun) return
  console.log('')
  console.log('下一步（逐个包一次提交，按规则写消息）：')
  for (const pkg of targets) {
    console.log(`  git add packages/${pkg.dir}/package.json README.md README.en.md`)
    console.log(`  git commit -m "chore(release): ${pkg.name} ${bumpVersion(pkg.version, options.level)}"`)
  }
  console.log('')
  console.log('发布前确认 npm 上还没有这些版本：')
  for (const pkg of targets) {
    console.log(`  npm view ${pkg.name} version`)
  }
}

function check(packages) {
  const problems = []

  for (const pkg of packages) {
    for (const readme of README_FILES) {
      const file = join(root, readme)
      if (!existsSync(file)) {
        problems.push(`${readme} 不存在`)
        continue
      }
      const rows = readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .filter((line) => line.includes(`](packages/${pkg.dir}/README.md)`))
      if (rows.length === 0) {
        problems.push(`${readme} 的包表里没有 ${pkg.name}`)
        continue
      }
      for (const row of rows) {
        const version = /^.*?`(\d+\.\d+\.\d+)`/.exec(row)
        if (!version) problems.push(`${readme} 的 ${pkg.name} 行没有版本号`)
        else if (version[1] !== pkg.version) {
          problems.push(`${readme} 写 ${pkg.name} ${version[1]}，package.json 是 ${pkg.version}`)
        }
      }
    }
  }

  // 发版提交自己也要对得上：消息里写的版本必须真的落进 package.json。
  const subject = git(['log', '-1', '--format=%s'], { allowFailure: true })
  if (RELEASE_SUBJECT.test(subject)) {
    const release = /^chore\(release\):\s+(\S+)\s+(\d+\.\d+\.\d+)/.exec(subject)
    if (release) {
      const [, nameOrDir, written] = release
      const pkg = packages.find(
        (item) => item.name === nameOrDir || item.dir === nameOrDir || item.name.endsWith(`/${nameOrDir}`),
      )
      if (!pkg) problems.push(`发版提交里的 ${nameOrDir} 不在 packages/ 下`)
      else if (pkg.version !== written) {
        problems.push(`发版提交写 ${pkg.name} ${written}，package.json 是 ${pkg.version}`)
      }
    }
  }

  if (problems.length > 0) {
    console.error('版本检查没通过：')
    for (const problem of problems) console.error(`  - ${problem}`)
    process.exitCode = 1
    return
  }
  console.log(`版本检查通过：${packages.length} 个包的 package.json 与根 README 包表一致。`)
}

const options = parseArgs(process.argv.slice(2))
const packages = readPackages()

if (options.command === 'bump') bump(options, packages)
else if (options.command === 'check') check(packages)
else {
  console.error('用法：node scripts/versions.mjs bump|check [--base <ref>] [--only a,b] [--minor|--major] [--dry-run] [--force]')
  process.exitCode = 2
}
