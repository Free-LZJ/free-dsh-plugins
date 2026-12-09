#!/usr/bin/env node
/**
 * 已跟踪文件里有没有内部标识。
 *
 * 规则见 rules/secrets.md：真实业务数据脱敏后才能进仓库。这里把它变成一条命令，
 * 让 CI 和本地都能机械判断，而不是靠人记得。
 *
 * 用法：
 *   pnpm run check:leaks
 *
 * 退出码 1 表示命中。输出是 `路径:行号: 模式名`——**不打印命中值本身**，
 * 那正是要藏起来的东西；要定位就打开那一行看。
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * 这些文件必须写出模式才能工作，豁免自身检查。
 * 加新豁免前先问：这个文件真的**必须**出现这些字面量吗？
 */
const EXEMPT = new Set(['rules/secrets.md', 'rules/personal-data.md', 'scripts/check-leaks.mjs'])

/**
 * 一条内部标识；命中即泄露。
 *
 * **注意**：这里的字面量是故意写出来的——它们就是要被搜的东西。
 * `git filter-repo --replace-text` 会连这个文件一起改（它没有按路径豁免），
 * 重写历史之后要把这段恢复回去，否则检查会对着替换后的占位去搜，变成误报。
 */
const PATTERNS = [
  ['EXEPD 工单号', /\bEXEPD-\d+/i],
  ['内网仓库名', /exe-cloud-apps-/i],
  ['内网主机名', /msime-windows|clawd-on-desk/i],
  ['企业邮箱域', /exexm\.com/i],
  ['邮箱账号标识', /qybglogicsvrgz/i],
  ['内部参考仓库', /luanyujia-workbench/i],
  ['第三方组织名', /metasequoiaime/i],
  ['真实姓名', /\blizejian\b|\bzejian[.-]?li\b/i],
  ['QQ/企业邮箱', /[A-Za-z0-9._%+-]+@(?:qq|exexm)\.com/i],
  ['URL 令牌', /(?:stoken|sparams|emailAddress|ndid|account_id|creationid)=[A-Za-z0-9_%.\-]{16,}/i],
  ['mailin 编码值', /ODU2Mzg0NC0xNzYzNTA2LTA/i],
]

const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  .split('\0')
  .filter(Boolean)

const hits = []
for (const file of files) {
  if (EXEMPT.has(file)) continue
  // vendor 是第三方 fork，上游的测试数据不归本规则管。
  if (file.startsWith('vendor/')) continue
  let buffer
  try {
    buffer = readFileSync(join(root, file))
  } catch {
    continue
  }
  if (buffer.includes(0)) continue
  if (buffer.length > 8 * 1024 * 1024) continue
  const text = buffer.toString('utf8')
  for (const [name, pattern] of PATTERNS) {
    const match = pattern.exec(text)
    if (match === null) continue
    const line = text.slice(0, match.index).split('\n').length
    hits.push(file + ':' + line + ': ' + name)
  }
}

if (hits.length === 0) {
  console.log('check:leaks 通过：已跟踪文件里没有内部标识')
  process.exit(0)
}

console.error('check:leaks 失败：以下位置含内部标识，脱敏后才能提交')
for (const hit of hits) console.error('  ' + hit)
console.error('规则见 rules/secrets.md')
process.exit(1)
