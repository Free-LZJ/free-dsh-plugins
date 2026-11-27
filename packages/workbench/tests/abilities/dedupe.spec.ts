/**
 * 判重：同一张工单只派一次，除非它真的退回了下一轮。
 *
 * 这些用例里最重要的不是 `isNewRound` 的几条真值表，而是**走哪条边**：判重说「跳过」
 * 而执行器仍然扇出到两个分支，是最坏的失败（既跳过又派单，还都记成功）。所以后半段
 * 用真的 `executeFlow` 跑一张小图，看记录里到底点亮了哪一格。
 *
 * @module @free-dsh-plugins/dsh-workbench/tests/abilities/dedupe
 */

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createControlNodes, executeFlow, FlowNodeRegistry,
  type Flow, type FlowDeps, type FlowNode, type NodeRecordInput, type NodeResult,
} from '@free-lzj/dsh-decision'
import { isNewRound, readBook } from '../../src/abilities/dedupe-book.ts'
import { createDshFlowNodes } from '../../src/abilities/nodes.ts'

/** 一个只记「我被调用了」的节点。 */
function marker(type: string): FlowNode {
  return { type, label: type, group: 'action', async run(): Promise<NodeResult> { return { ok: true, detail: type } } }
}

/** 建一套跑得起来的依赖。 */
function harness(nodes: readonly FlowNode[]) {
  const registry = new FlowNodeRegistry()
  registry.registerAll('core', createControlNodes())
  registry.registerAll('dsh', nodes)
  const records: NodeRecordInput[] = []
  const deps: FlowDeps = {
    registry,
    record: entry => { records.push(entry) },
    log: () => {},
    saveProgress: () => {},
  }
  return { deps, records }
}

/**
 * 一张 `start → dedupe → (dispatch | skip)` 的图。
 * @param config - 判重节点的配置；默认可用的那套。
 */
function dedupeFlow(config: Record<string, unknown> = {
  key: 'jira:{issueKey}',
  round: '{round}',
  whenNew: 'dispatch',
  whenDuplicate: 'skip',
}): Flow {
  return {
    id: 'jira-bugfix',
    name: 'jira-bugfix',
    connector: 'mail',
    nodes: [
      { id: 'start', type: 'start', out: [{ to: 'dedupe' }] },
      { id: 'dedupe', type: 'dedupe', config, out: [{ to: 'dispatch' }, { to: 'skip' }] },
      { id: 'dispatch', type: 'dispatch', out: [] },
      { id: 'skip', type: 'skip', out: [] },
    ],
  }
}

/** 一个空的家目录。 */
function home(): string {
  return mkdtempSync(join(tmpdir(), 'dsh-dedupe-'))
}

/** 跑一次图，返回点亮过的节点 id。 */
async function run(
  flow: Flow, root: string, vars: Readonly<Record<string, string>>, uid = '1',
): Promise<readonly string[]> {
  const { deps, records } = harness([...createDshFlowNodes({ home: root }), marker('dispatch'), marker('skip')])
  await executeFlow(flow, {
    taskId: 't', runId: 'r', event: { uid, subject: 'Jira-System (EXEPD-229782) dev，钉钉内嵌' }, vars,
  }, deps)
  return records.filter(record => record.ok).map(record => record.nodeId)
}

describe('isNewRound：一封邮件算不算新的一轮', () => {
  it('第一次见这个键，算', () => {
    expect(isNewRound(undefined, null)).toBe(true)
    expect(isNewRound(undefined, 3)).toBe(true)
  })

  it('簿里记的是「不知道轮次」，等来一封说了轮次的，算', () => {
    expect(isNewRound(null, 5)).toBe(true)
  })

  it('这封没说轮次，不算——它只是同一轮里的伴随通知', () => {
    // 退回之后又改经办人，正文里没有「退回次数」，不能因此再派一次。
    expect(isNewRound(5, null)).toBe(false)
    expect(isNewRound(null, null)).toBe(false)
  })

  it('轮次更大才算新一轮；相等或回退都不算', () => {
    expect(isNewRound(4, 5)).toBe(true)
    expect(isNewRound(5, 5)).toBe(false)
    expect(isNewRound(5, 4)).toBe(false)
  })
})

describe('判重节点：说跳过就只走跳过那条边', () => {
  it('首次见这张单，走派单', async () => {
    const root = home()
    const flow = dedupeFlow()
    expect(await run(flow, root, { issueKey: 'EXEPD-229782' }, '1632')).toEqual(['start', 'dedupe', 'dispatch'])
    // 记下的是「轮次未知」而不是 0：这一封本来就没说第几轮。
    expect((await readBook(root))['jira:EXEPD-229782']).toMatchObject({ round: null, ref: '1632' })
  })

  it('同一张单、没说轮次的第二封，走跳过', async () => {
    const root = home()
    const flow = dedupeFlow()
    await run(flow, root, { issueKey: 'EXEPD-229782' }, '1632')
    // 1637 那种改经办人的通知：主题一样，正文里没有退回次数。
    expect(await run(flow, root, { issueKey: 'EXEPD-229782' }, '1637')).toEqual(['start', 'dedupe', 'skip'])
  })

  it('退回次数变大，走派单，并记下新轮次', async () => {
    const root = home()
    const flow = dedupeFlow()
    await run(flow, root, { issueKey: 'EXEPD-229782' }, '1632')
    expect(await run(flow, root, { issueKey: 'EXEPD-229782', round: '5' }, '1636'))
      .toEqual(['start', 'dedupe', 'dispatch'])
    expect((await readBook(root))['jira:EXEPD-229782']).toMatchObject({ round: 5, ref: '1636' })
  })

  it('同一轮里的第三封，走跳过', async () => {
    const root = home()
    const flow = dedupeFlow()
    await run(flow, root, { issueKey: 'EXEPD-229782' }, '1632')
    await run(flow, root, { issueKey: 'EXEPD-229782', round: '5' }, '1636')
    expect(await run(flow, root, { issueKey: 'EXEPD-229782', round: '5' }, '1637'))
      .toEqual(['start', 'dedupe', 'skip'])
  })

  it('两张不同的单互不干扰', async () => {
    const root = home()
    const flow = dedupeFlow()
    await run(flow, root, { issueKey: 'EXEPD-229782' }, '1')
    expect(await run(flow, root, { issueKey: 'EXEPD-229783' }, '2'))
      .toEqual(['start', 'dedupe', 'dispatch'])
  })
})

describe('判重节点：配置写错就当场失败，不猜', () => {
  it('轮次不是整数', async () => {
    const root = home()
    const { deps, records } = harness([...createDshFlowNodes({ home: root }), marker('dispatch'), marker('skip')])
    await executeFlow(dedupeFlow(), {
      taskId: 't', runId: 'r', event: { uid: '1' }, vars: { issueKey: 'EXEPD-229782', round: '第5轮' },
    }, deps)
    const node = records.find(record => record.nodeId === 'dedupe')
    expect(node?.ok).toBe(false)
    expect(node?.failure).toBe('config')
    expect(node?.detail).toContain('第5轮')
  })

  it('出边里没有配置写的那个节点', async () => {
    const root = home()
    const flow = dedupeFlow({ key: 'jira:{issueKey}', whenNew: 'dispatch', whenDuplicate: '不存在' })
    const { deps, records } = harness([...createDshFlowNodes({ home: root }), marker('dispatch'), marker('skip')])
    await executeFlow(flow, { taskId: 't', runId: 'r', event: { uid: '1' }, vars: { issueKey: 'EXEPD-229782' } }, deps)
    const node = records.find(record => record.nodeId === 'dedupe')
    expect(node?.ok).toBe(false)
    expect(node?.failure).toBe('config')
    expect(node?.detail).toContain('不存在')
  })

  it('登记键算出来是空的', async () => {
    const root = home()
    const flow = dedupeFlow({ key: '{missing}', whenNew: 'dispatch', whenDuplicate: 'skip' })
    const { deps, records } = harness([...createDshFlowNodes({ home: root }), marker('dispatch'), marker('skip')])
    await executeFlow(flow, { taskId: 't', runId: 'r', event: { uid: '1' }, vars: {} }, deps)
    const node = records.find(record => record.nodeId === 'dedupe')
    expect(node?.ok).toBe(false)
    expect(node?.failure).toBe('config')
  })
})
