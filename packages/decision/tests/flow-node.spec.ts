/**
 * 增删节点必须落到**它所在的那个文件**，并且不要凭空造一座孤岛。
 *
 * 这一组是回归用例，两条都是实测撞到的：
 *
 * 1. 引擎早就改成「一图一文件」了（事件流在 `events/*.yml`，子工作流在
 *    `workflows/*.yml`），但增删节点读文件时虽然定位到了那张图，**写回却固定写
 *    `rules.yml`**。于是点「+ 新增节点」什么也不会发生——新节点写进了一份没人读的
 *    文件，`rules.yml` 反而被覆盖成那张图的内容。
 * 2. 不指定「接在谁后面」时，新节点被追加到末尾且**没有任何入边**，永远跑不到。
 *    界面上看着加成功了，流程里其实是一座孤岛。
 *
 * @module @free-dsh-plugins/dsh-decision/tests/flow-node
 */

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TaskEngine } from '../src/task/engine.ts'
import type { TaskConnector } from '../src/task/connector.ts'

const vocabulary = {
  normalizeCondition(input: unknown) {
    if (typeof input !== 'object' || input === null) return undefined
    const record = input as Record<string, unknown>
    return typeof record['kind'] === 'string' ? { ...record, kind: record['kind'] } as never : undefined
  },
  normalizeAction(input: unknown) {
    if (typeof input !== 'object' || input === null) return undefined
    const record = input as Record<string, unknown>
    return typeof record['kind'] === 'string' ? { kind: record['kind'] } : undefined
  },
}

/** 一个只会「标记」的假连接器。 */
function connector(): TaskConnector {
  return {
    id: 'fake',
    label: '假连接器',
    directions: ['in'],
    implemented: true,
    triggers: [{
      kind: 'trigger',
      id: 'fake:new',
      connector: 'fake',
      listensTo: ['fake.new'],
      async run() {
        return { status: 'continue', ok: true, detail: '收到', seed: { key: 'fake:one', title: '一件事' } }
      },
    }],
    actions: [],
    nodes: [{
      type: 'mark',
      label: '标记',
      group: 'action',
      sideEffect: false,
      async run() {
        return { ok: true, detail: 'mark' }
      },
    }],
    judge: {
      conditions: { get: () => undefined } as never,
      plan: () => ({ context: () => ({}), readBody: async () => '' }),
    } as never,
    vocabulary: vocabulary as never,
    defaultRules: '',
    decisionConfig: () => ({
      enabled: true,
      dryRun: false,
      undoWindowSeconds: 0,
      runHistoryLimit: 500,
      runRetentionDays: 30,
    }),
  }
}

/** 一条单链：trigger → route → end。末尾只有一个入口，加节点说得清接哪儿。 */
const CHAIN = [
  'id: demo',
  'trigger: fake:new',
  'connector: fake',
  'nodes:',
  '  - id: trigger',
  '    type: trigger',
  '    config: { event: fake.new }',
  '    out: [{ to: route }]',
  '  - id: route',
  '    type: mark',
  '    out: [{ to: end }]',
  '  - id: end',
  '    type: end',
  '',
].join('\n')

/** 一张分叉的图：route 的两条边都直接连到 end，末尾有两个入口。 */
const FORK = [
  'id: demo',
  'trigger: fake:new',
  'connector: fake',
  'nodes:',
  '  - id: trigger',
  '    type: trigger',
  '    config: { event: fake.new }',
  '    out: [{ to: route }]',
  '  - id: route',
  '    type: switch',
  '    out:',
  '      - to: call-a',
  '      - to: call-b',
  '  - id: call-a',
  '    type: mark',
  '    out: [{ to: end }]',
  '  - id: call-b',
  '    type: mark',
  '    out: [{ to: end }]',
  '  - id: end',
  '    type: end',
  '',
].join('\n')

/** `rules.yml` 的哨兵内容：只要它被动过，说明写错了文件。 */
const RULES_SENTINEL = '# 这份文件不该被增删节点碰到\nversion: 2\nconnector: fake\nflows: []\n'

/**
 * 起一个引擎：图在 `events/demo.yml`，`rules.yml` 另有一份内容。
 * @param other - 可选的第二张图，放进 `workflows/`（子工作流）。它是历史灾难的另一半：
 *   子工作流与事件流同样都有 `end` / `route` 这类 id。
 */
async function boot(flow: string, other?: string) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-flow-node-'))
  mkdirSync(join(home, 'events'), { recursive: true })
  writeFileSync(join(home, 'events', 'demo.yml'), flow, 'utf8')
  if (other !== undefined) {
    mkdirSync(join(home, 'workflows'), { recursive: true })
    writeFileSync(join(home, 'workflows', 'other.yml'), other, 'utf8')
  }
  writeFileSync(join(home, 'rules.yml'), RULES_SENTINEL, 'utf8')
  const engine = new TaskEngine({ home })
  engine.register(connector())
  await engine.start()
  return { engine, home }
}

/** 事件流文件现在的内容。 */
function flowText(home: string): string {
  return readFileSync(join(home, 'events', 'demo.yml'), 'utf8')
}

/** 从入口出发能不能走到某个节点——「孤岛」的判据。 */
function reachable(engine: TaskEngine, nodeId: string): boolean {
  const flow = engine.flowView().flows.find(item => item.id === 'demo')!
  const seen = new Set<string>()
  const queue = flow.nodes.filter(node => node.type === 'trigger').map(node => node.id)
  while (queue.length > 0) {
    const current = queue.shift()!
    if (seen.has(current)) continue
    seen.add(current)
    if (current === nodeId) return true
    for (const edge of flow.nodes.find(node => node.id === current)?.out ?? []) queue.push(edge.to)
  }
  return false
}

describe('新增节点', () => {
  it('写回它所在的那个文件，不碰 rules.yml', async () => {
    const { engine, home } = await boot(CHAIN)
    const added = await engine.addFlowNode({ after: 'route', type: 'mark', flowId: 'demo' })
    expect(added.ok).toBe(true)
    expect(flowText(home)).toContain('mark__')
    expect(readFileSync(join(home, 'rules.yml'), 'utf8')).toBe(RULES_SENTINEL)
    engine.stop()
  })

  it('不指定前驱时接在唯一的末尾之前，新节点从入口走得到', async () => {
    const { engine } = await boot(CHAIN)
    const added = await engine.addFlowNode({ type: 'mark', flowId: 'demo' })
    expect(added.ok).toBe(true)
    const nodeId = added.ok ? added.nodeId : undefined
    expect(nodeId).toBeDefined()
    if (nodeId !== undefined) expect(reachable(engine, nodeId)).toBe(true)
    engine.stop()
  })

  it('末尾有多个入口时不猜，说清楚要先选一个', async () => {
    const { engine } = await boot(FORK)
    const added = await engine.addFlowNode({ type: 'mark', flowId: 'demo' })
    expect(added.ok).toBe(false)
    if (!added.ok) expect(added.message).toContain('选中')
    engine.stop()
  })

  it('指定的前驱不在图上时拒绝，并且说明是哪张图', async () => {
    const { engine } = await boot(CHAIN)
    const added = await engine.addFlowNode({ after: 'nope', type: 'mark', flowId: 'demo' })
    expect(added.ok).toBe(false)
    // 以前定位不到会静默退回 `rules.yml`，报一句「这份规则文件里没有流程图」——
    // 真因（名字写错了）被盖掉，而且 `rules.yml` 真有节点时改动会落进另一份文件。
    if (!added.ok) expect(added.message).toBe('「demo」里找不到节点「nope」')
    engine.stop()
  })
})

/** 一张带坐标的图：`mark` 在 (0,0)，`end` 在 (0,400)。 */
const PLACED = [
  'id: demo',
  'trigger: fake:new',
  'connector: fake',
  'nodes:',
  '  - id: trigger',
  '    type: trigger',
  '    pos: { x: 0, y: 0 }',
  '    config: { event: fake.new }',
  '    out: [{ to: route }]',
  '  - id: route',
  '    type: mark',
  '    pos: { x: 0, y: 200 }',
  '  - id: end',
  '    type: end',
  '    pos: { x: 0, y: 400 }',
  '',
].join('\n')

/** 同一张图，但下一层空着：`end` 退到 (0,900)。 */
const SPACED = PLACED.replace('pos: { x: 0, y: 400 }', 'pos: { x: 0, y: 900 }')

/** 某个节点现在的坐标。 */
function posOf(engine: TaskEngine, nodeId: string): { x: number; y: number } | undefined {
  const flow = engine.flowView().flows.find(item => item.id === 'demo')
  return flow?.nodes.find(node => node.id === nodeId)?.pos
}

describe('新增节点的落点', () => {
  it('摆在它上游的下一层，不是 (0,0)', async () => {
    const { engine } = await boot(SPACED)
    const added = await engine.addFlowNode({ after: 'route', type: 'mark', flowId: 'demo' })
    const pos = posOf(engine, added.ok ? added.nodeId! : '')
    // 不写坐标的话这里会是 (0,0)——正好压在 trigger 身上，看着像没加进去。
    expect(pos).not.toEqual({ x: 0, y: 0 })
    expect(pos?.x).toBe(0)
    expect(pos!.y).toBeGreaterThan(200)
    engine.stop()
  })

  it('落点被占了就往右让一列，不叠在别人身上', async () => {
    const { engine } = await boot(PLACED)
    const added = await engine.addFlowNode({ after: 'route', type: 'mark', flowId: 'demo' })
    const pos = posOf(engine, added.ok ? added.nodeId! : '')
    // route 在 (0,200)，下一层 (0,400) 是 end 的地盘。
    expect(pos!.x).toBeGreaterThan(0)
    engine.stop()
  })

  it('不指定前驱时摆到整张图的下方，不压住任何节点', async () => {
    const { engine } = await boot(SPACED)
    const added = await engine.addFlowNode({ type: 'mark', flowId: 'demo' })
    const pos = posOf(engine, added.ok ? added.nodeId! : '')
    expect(pos!.y).toBeGreaterThan(900)
    engine.stop()
  })
})

describe('删除节点', () => {
  it('写回它所在的那个文件，不碰 rules.yml', async () => {
    const { engine, home } = await boot(CHAIN)
    const removed = await engine.removeFlowNode('route')
    expect(removed.ok).toBe(true)
    expect(flowText(home)).not.toContain('id: route')
    expect(readFileSync(join(home, 'rules.yml'), 'utf8')).toBe(RULES_SENTINEL)
    engine.stop()
  })

  it('删完之后前一步接到后一步，流程不断', async () => {
    const { engine } = await boot(CHAIN)
    await engine.removeFlowNode('route')
    const flow = engine.flowView().flows.find(item => item.id === 'demo')!
    expect(flow.nodes.find(node => node.id === 'trigger')?.out?.map(edge => edge.to)).toEqual(['end'])
    engine.stop()
  })

  it('两张图都有同名节点时，只删指定的那张', async () => {
    // `start` / `end` / `route` 这类 id 每张图都有。只按 id 找会命中第一张，
    // 于是点 A 图上的删除，改掉的是 B 图的文件。
    const { engine, home } = await boot(CHAIN, CHAIN.replace('id: demo', 'id: other'))
    const removed = await engine.removeFlowNode('route', 'other')
    expect(removed.ok).toBe(true)
    expect(readFileSync(join(home, 'workflows', 'other.yml'), 'utf8')).not.toContain('id: route')
    expect(flowText(home)).toBe(CHAIN)
    engine.stop()
  })

  it('按 id 哪儿都找不到时，说清楚而不是去读 rules.yml', async () => {
    const { engine, home } = await boot(CHAIN)
    const removed = await engine.removeFlowNode('nope')
    expect(removed.ok).toBe(false)
    if (!removed.ok) expect(removed.message).toBe('找不到节点「nope」所属的图')
    expect(readFileSync(join(home, 'rules.yml'), 'utf8')).toBe(RULES_SENTINEL)
    engine.stop()
  })
})
/** 一份**给人读的**事件流：注释、空行、缩进都是内容。 */
const COMMENTED = [
  '# 这张图是手写的：下面每条注释都别丢。',
  'id: demo',
  'trigger: fake:new',
  'connector: fake',
  'nodes:',
  '  # 入口：邮件进来先到这儿',
  '  - id: trigger',
  '    type: trigger',
  '    config: { event: fake.new }',
  '    out: [{ to: route }]',
  '',
  '  - id: route',
  '    type: mark',
  '    # 兜底：谁都不匹配时走这儿',
  '    out: [{ to: end }]',
  '  - id: end',
  '    type: end',
  '',
].join('\n')

describe('新建规则', () => {
  it('接在 from 上、条件照写，而且文件里的注释一条不少', async () => {
    const { engine, home } = await boot(COMMENTED)
    const added = await engine.addRule({
      flowId: 'demo',
      from: 'route',
      name: 'E2E 规则',
      when: [{ kind: 'from', any: ['a@example.com'] }],
    })
    expect(added.ok).toBe(true)
    // 插在第一条无条件边（兜底）之前：追加到兜底后面就永远命中不了。
    if (added.ok) expect(added.edgeIndex).toBe(0)

    const text = flowText(home)
    // 以前的写法是 `doc.toJS()` 改完再 `setIn(['nodes'], ...)` 整段替换，
    // 结果是「界面上点一下新建规则，手写文件里的注释全没了」。
    expect(text).toContain('# 这张图是手写的：下面每条注释都别丢。')
    expect(text).toContain('  # 入口：邮件进来先到这儿')
    expect(text).toContain('    # 兜底：谁都不匹配时走这儿')

    const flow = engine.flowView().flows.find(item => item.id === 'demo')!
    const route = flow.nodes.find(node => node.id === 'route')!
    expect(route.out?.map(edge => edge.to)).toEqual([added.ok ? added.nodeId : '', 'end'])
    expect(route.out?.[0]?.when).toEqual([{ kind: 'from', any: ['a@example.com'] }])
    const newNode = flow.nodes.find(node => node.id === (added.ok ? added.nodeId : ''))!
    expect(newNode.type).toBe('workflow')
    engine.stop()
  })

  it('from 写错时指名道姓，不动文件', async () => {
    const { engine, home } = await boot(COMMENTED)
    const added = await engine.addRule({ flowId: 'demo', from: 'nope', name: '没人接的规则' })
    expect(added.ok).toBe(false)
    expect(flowText(home)).toBe(COMMENTED)
    engine.stop()
  })
})

/** 出边带着注释的图：搬走出路时这些注释得跟着走。 */
const COMMENTED_EDGES = [
  'id: demo',
  'trigger: fake:new',
  'connector: fake',
  'nodes:',
  '  - id: trigger',
  '    type: trigger',
  '    config: { event: fake.new }',
  '    out: [{ to: route }]',
  '  - id: route',
  '    type: mark',
  '    out:',
  '      # 第一条：给甲方看',
  '      - to: call-a',
  '      # 第二条：剩下的人',
  '      - to: call-b',
  '  - id: call-a',
  '    type: mark',
  '    out: [{ to: end }]',
  '  - id: call-b',
  '    type: mark',
  '    out: [{ to: end }]',
  '  - id: end',
  '    type: end',
  '',
].join('\n')

describe('新增节点时的出边', () => {
  it('把原来的出边整条搬到新节点上，边上的注释跟着走', async () => {
    const { engine, home } = await boot(COMMENTED_EDGES)
    const added = await engine.addFlowNode({ after: 'route', type: 'mark', flowId: 'demo' })
    expect(added.ok).toBe(true)
    const text = flowText(home)
    // 以前的写法是 `setIn(['nodes', i, 'out'], [{ to: nodeId }])`：整段出路换成普通
    // 对象，挂在边上的注释就没了——注释是写给人看的，不能因为加了个节点被吃掉。
    expect(text).toContain('# 第一条：给甲方看')
    expect(text).toContain('# 第二条：剩下的人')
    const flow = engine.flowView().flows.find(item => item.id === 'demo')!
    const route = flow.nodes.find(node => node.id === 'route')!
    expect(route.out?.map(edge => edge.to)).toEqual([added.ok ? added.nodeId : ''])
    engine.stop()
  })
})

describe('保存节点', () => {
  it('节点不在图上时直接说，不退回 rules.yml 去改别人的图', async () => {
    const { engine, home } = await boot(CHAIN)
    const saved = await engine.saveFlowNode({ nodeId: 'nope', config: { title: '不该落盘' } })
    expect(saved.ok).toBe(false)
    if (!saved.ok) expect(saved.message).toBe('找不到节点「nope」所属的图')
    expect(readFileSync(join(home, 'rules.yml'), 'utf8')).toBe(RULES_SENTINEL)
    engine.stop()
  })

  it('给了 flowId 就点名那张图', async () => {
    const { engine } = await boot(CHAIN)
    const saved = await engine.saveFlowNode({ nodeId: 'nope', flowId: 'demo', config: {} })
    expect(saved.ok).toBe(false)
    if (!saved.ok) expect(saved.message).toBe('「demo」里找不到节点「nope」')
    engine.stop()
  })
})


