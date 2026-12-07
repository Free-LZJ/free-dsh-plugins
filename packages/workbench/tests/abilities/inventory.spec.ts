/**
 * 归属清单本身：套件成员和 `packages/*` 必须一一对上，每条工具事实都得有介绍。
 *
 * 为什么值得一个测试：清单是**手写的**，而它同时决定页面上的来源标签、套件成员的
 * 定义和孪生动作的合并。写歪不会报错，只会让页面安静地标错——所以把它钉在真实目录上。
 *
 * @module @free-lzj/dsh-workbench/tests/abilities/inventory
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  SUITE_PLUGINS,
  TOOL_FACTS,
  actionOfTool,
  introOfTool,
  originOfTool,
  pluginOrigin,
  toolOfAction,
} from '../../src/abilities/inventory.ts'

/** `packages/` 的绝对路径：从 `tests/abilities/` 往上三级。 */
const PACKAGES = fileURLToPath(new URL('../../../', import.meta.url))

/** 这个目录是不是一个插件包（有 Loader 行补丁就是）。 */
function isPlugin(dir: string): boolean {
  return existsSync(join(PACKAGES, dir, 'cordis.patch.yml'))
}

/** 读一个包的 package.json（只取本测试要用的字段）。 */
function manifestOf(dir: string): { name: string } {
  return JSON.parse(readFileSync(join(PACKAGES, dir, 'package.json'), 'utf8')) as { name: string }
}

/** 实际存在的包目录。 */
const DIRS = SUITE_PLUGINS.map(plugin => plugin.dir)

/** 仓库里真正的插件包：有 Loader 行补丁的那些（从磁盘读，不抄清单）。 */
const PLUGIN_DIRS = readdirSync(PACKAGES, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && isPlugin(entry.name))
  .map(entry => entry.name)

describe('归属清单', () => {
  it('套件成员就是仓库里的全部插件包，库包不在里面', () => {
    const listed = new Set(DIRS)
    for (const plugin of SUITE_PLUGINS) {
      expect(manifestOf(plugin.dir).name).toBe(plugin.package)
      expect(plugin.label.length).toBeGreaterThan(0)
      // 套件成员必须是真插件：没有 Loader 行就装不上，「必须」也就无从谈起。
      expect(isPlugin(plugin.dir), plugin.dir + ' 没有 cordis.patch.yml').toBe(true)
    }

    // 反向：磁盘上每个插件包都要在清单里，少一个就是「一套里缺件」没人发现。
    for (const dir of PLUGIN_DIRS) {
      expect(listed.has(dir), dir + ' 是插件包却不在套件清单里').toBe(true)
    }
    // 清单里也不许多出磁盘上没有的目录。
    expect(DIRS.every(dir => PLUGIN_DIRS.includes(dir))).toBe(true)

    // 库包（没有 Loader 行）不得混进套件：它们随消费方自动装，没有「有没有装」。
    for (const dir of ['decision', 'host-http', 'workbench-contract']) {
      expect(listed.has(dir), dir + ' 是库包，不该出现在套件清单里').toBe(false)
      expect(isPlugin(dir)).toBe(false)
    }
  })

  it('每条工具事实都说得清：介绍、来源、孪生动作', () => {
    for (const [name, fact] of Object.entries(TOOL_FACTS)) {
      expect(fact.intro.trim().length, name + ' 没有介绍').toBeGreaterThan(0)
      // 来源要么是套件里的插件，要么明确不是（宿主 / 其他插件），不允许含糊成空。
      const origin = originOfTool(name)
      expect(origin.label.length, name + ' 没有来源').toBeGreaterThan(0)

      if (pluginOrigin(fact.owner) !== undefined) {
        expect(origin.kind, name + ' 是套件插件提供的').toBe('plugin')
        expect(origin.label).toBe(pluginOrigin(fact.owner)?.label)
      }

      if (fact.action !== undefined) {
        // 孪生动作必须能反查回工具，否则目录合并会并错行。
        expect(toolOfAction(fact.action), fact.action + ' 反查不到工具').toBe(name)
      }
    }
  })

  it('把动作 kind 与工具名分得开', () => {
    expect(actionOfTool('session_interject')).toBe('session.interject')
    expect(actionOfTool('session_list')).toBeUndefined()
    expect(toolOfAction('session.interject')).toBe('session_interject')
    expect(introOfTool('backlog_add')).toContain('遗留项')
    expect(introOfTool('不存在的工具')).toBeUndefined()
  })
})
