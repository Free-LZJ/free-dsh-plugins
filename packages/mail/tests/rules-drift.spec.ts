/**
 * 生产规则与测试 fixture 的漂移。
 *
 * 门禁（rules-golden）证明的是「fixture 里的每条出边都被走到」；但如果生产
 * `~/.dsh/dsh-workbench/rules/` 改了规则、fixture 没跟着改，门禁会继续绿着，而线上已经
 * 在走一条没人测过的分支——这正是「规则分支有问题却没人发现」的那条缝。
 *
 * 这里用**同一台引擎**把生产目录与 fixture 各加载一遍，比「骨架」：图 id、节点 id、
 * 节点类型、启用状态、出边目标与条件种类。只比骨架、不比取值——fixture 是脱敏过的
 * （地址、提示词都换过），比取值会永远红。
 *
 * 生产目录不存在（CI、新机器）时整组 skip：这是本地防线，不是 CI 门禁。
 *
 * @module @free-lzj/dsh-mail/tests/rules-drift
 */

import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Flow, TaskEngine } from '@free-lzj/dsh-decision'

import { bootFrom, FIXTURES } from './rules-harness.ts'

/** 生产规则目录：工作台把规则写在这里。 */
const PRODUCTION = join(homedir(), '.dsh', 'dsh-workbench', 'rules')

/** 有生产规则才跑。 */
const hasProduction = existsSync(join(PRODUCTION, 'events', 'mail-new.yml'))

/** 引擎里所有已加载的图。 */
function flowsOf(engine: TaskEngine): readonly Flow[] {
  return [...engine.eventFlowList(), ...engine.workflowList()]
}

/**
 * 一组图的骨架：只留结构，不留取值。
 * @param flows - 已加载的图。
 * @returns 排序后的骨架行，可直接深比较。
 */
function skeletonOf(flows: readonly Flow[]): readonly string[] {
  const rows: string[] = []
  for (const flow of flows) {
    rows.push('flow|' + flow.id)
    for (const node of flow.nodes) {
      const outs = (node.out ?? []).map(edge => {
        const kinds = (edge.when ?? []).map(condition => condition.kind).join('+')
        return edge.to + (kinds === '' ? '' : '(' + kinds + ')')
      })
      rows.push(['node', flow.id, node.id, node.type, node.enabled === false ? 'off' : 'on', outs.join(' ')].join('|'))
    }
  }
  return [...rows].sort()
}

/**
 * 规则目录里有哪些文件。
 * @param source - 规则目录。
 * @returns 相对路径，排好序。
 */
function ruleFilesOf(source: string): readonly string[] {
  const files: string[] = []
  for (const area of ['events', 'workflows', 'flows']) {
    const dir = join(source, area)
    if (!existsSync(dir)) continue
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.yml')) files.push(area + '/' + entry.name)
    }
  }
  return files.sort()
}

describe.skipIf(!hasProduction)('生产规则与 fixture 没有漂移', () => {
  it('两边加载出的图骨架一致', async () => {
    const production = await bootFrom(PRODUCTION)
    const fixture = await bootFrom(FIXTURES)
    try {
      // 生产图先要能加载：节点类型没了、条件不认识了，这里会先炸，比骨架差异好定位。
      expect(production.engine.flowView().error).toBeUndefined()
      expect(skeletonOf(flowsOf(production.engine))).toEqual(skeletonOf(flowsOf(fixture.engine)))
    } finally {
      production.engine.stop()
      fixture.engine.stop()
    }
  })

  it('生产目录里的规则文件都在 fixture 里', () => {
    expect(ruleFilesOf(PRODUCTION)).toEqual(ruleFilesOf(FIXTURES))
  })
})
