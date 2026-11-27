// @vitest-environment jsdom
/**
 * 画布什么时候必须重建、什么时候不该动。
 *
 * 这一组是回归用例：`canvasSignature` 早先只编了节点的文字，**没编坐标**。于是自动
 * 布局把 14 个节点的新坐标写进文件、页面也把图重新读了一遍，画布却判定「数据没变」
 * 直接返回——按钮点下去一个像素都不动，看着就像坏的。
 *
 * @module @free-dsh-plugins/dsh-workbench/tests/flow-canvas-client
 */

import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import './support/dom-stubs.ts'
import { NODE_SIZE } from '@free-lzj/dsh-decision'
import {
  FlowCanvas,
  NODE_HEIGHT,
  NODE_WIDTH,
  READABLE_ZOOM,
  canvasSignature,
  groupLabel,
  primaryPathOf,
  type CanvasBand,
  type CanvasEdge,
  type CanvasNode,
} from '../src/client/flow-canvas.tsx'

/** 每个用例一张干净的画布：卡片是按 id 复用的，残留的旧卡会让查询拿到上一张。 */
afterEach(() => { cleanup() })

/** 一个节点；只写用例关心的字段。 */
function node(over: Partial<CanvasNode> = {}): CanvasNode {
  return {
    id: 'a',
    type: 'trigger',
    label: '触发',
    group: 'trigger',
    sideEffect: false,
    x: 0,
    y: 0,
    enabled: true,
    ...over,
  }
}

/** 一条连线。 */
function edge(over: Partial<CanvasEdge> = {}): CanvasEdge {
  return { id: 'a->b#0', from: 'a', to: 'b', ...over }
}

/** 两张卡片的尺寸必须与布局算法认的尺寸一致，否则排得整齐也会压在一起。 */
describe('卡片尺寸', () => {
  it('与决策包 NODE_SIZE 一致', () => {
    expect({ width: NODE_WIDTH, height: NODE_HEIGHT }).toEqual({ ...NODE_SIZE })
  })
})

/**
 * 连线端点。
 *
 * 回归点：端点早先是 `opacity: 0` + `pointer-events: none` 的隐形小点，画布上**没有
 * 任何可以下手拉线的地方**——「拖一条线接上」这件事只能绕到右侧面板用下拉框改。
 */
describe('连线端点', () => {
  it('看得见、也摸得到', async () => {
    render(<FlowCanvas nodes={[node({ id: 'a' })]} edges={[]} />)
    // 卡片自己的样式表必须注进去：`pointer-events: all` 就在里面。
    const sheet = document.getElementById('dsh-flow-card-css')
    expect(sheet?.textContent).toContain('pointer-events: all')
    expect(sheet?.textContent).toContain('.react-flow__handle')

    const handles = [...document.querySelectorAll('.react-flow__handle')]
    expect(handles.length).toBeGreaterThan(0)
    for (const handle of handles) {
      // 不允许再用内联 opacity 把端点藏起来。
      expect((handle as HTMLElement).style.opacity).not.toBe('0')
    }
  })
})

/**
 * 框选的可读下限。
 *
 * 回归点：`fitView` 的下限早先是 `0.15`，于是 `mail-new`（11 条并列分支、模型宽
 * 3623）在 1440 宽的画布上被压到 `zoom=0.341`——卡片 96px、13px 的标题实际只有
 * 4.4px，打开编排页看到的是一张读不出字的缩略图。下限必须停在「文字还能读」处，
 * 不许为了「整张图都进视口」再退回去。
 */
describe('框选的可读下限', () => {
  it('不许低于卡片可读的缩放', () => {
    expect(READABLE_ZOOM).toBeGreaterThanOrEqual(0.6)
  })

  it('按下限缩放后，卡片和标题仍然读得出来', () => {
    // 卡片实宽：低于 180px 就只剩色块。
    expect(READABLE_ZOOM * NODE_WIDTH).toBeGreaterThanOrEqual(180)
    // 标题 13px：低于 9px 就认不出节点叫什么。
    expect(READABLE_ZOOM * 13).toBeGreaterThanOrEqual(9)
  })
})

describe('canvasSignature', () => {
  it('只有坐标变了，签名也得变——否则自动布局等于点了没反应', () => {
    const before = canvasSignature([node({ x: 60, y: 40 })], [])
    const after = canvasSignature([node({ x: 344, y: 208 })], [])
    expect(after).not.toBe(before)
  })

  it('只有分组/副作用变了也要变——卡片的配色和竖条都靠它', () => {
    const trigger = canvasSignature([node({ group: 'trigger' })], [])
    const action = canvasSignature([node({ group: 'action' })], [])
    expect(action).not.toBe(trigger)
    const plain = canvasSignature([node({ sideEffect: false })], [])
    const risky = canvasSignature([node({ sideEffect: true })], [])
    expect(risky).not.toBe(plain)
  })

  it('连线的分叉样式变了要变', () => {
    expect(canvasSignature([], [edge({ mode: 'fork' })])).not.toBe(canvasSignature([], [edge()]))
  })

  it('内容一模一样时签名一样——否则每次轮询都会把用户正在拖的节点重建掉', () => {
    const first = canvasSignature([node({ x: 60, y: 40 })], [edge()])
    const second = canvasSignature([node({ x: 60, y: 40 })], [edge()])
    expect(second).toBe(first)
  })
})

describe('试跑的点亮', () => {
  it('点亮哪条边也要进签名，否则改了结论高亮不会重画', () => {
    const nodes = [node({ id: 'a' }), node({ id: 'b', x: 400 })]
    const edges: CanvasEdge[] = [{ id: 'a->b#0', from: 'a', to: 'b' }]
    const plain = canvasSignature(nodes, edges)
    const lit = canvasSignature(nodes, edges, 'a->b#0')
    expect(lit).not.toBe(plain)
    // 同一条边再算一次还是同一个签名：不能每轮都逼画布重建。
    expect(canvasSignature(nodes, edges, 'a->b#0')).toBe(lit)
  })
})

/**
 * 形状：缩到全貌时颜色只剩色块，轮廓还认得出「这是入口、分支还是循环」。
 *
 * 回归点：卡片早先只有矩形一种形状，全貌视图下 14 个方块只有颜色深浅之差，
 * 分支和动作在缩略图里长得一模一样。
 */
describe('节点形状', () => {
  it('分支画成菱形，主轮廓单独有一条', () => {
    render(<FlowCanvas nodes={[node({ id: 'a', type: 'if', group: 'control' })]} edges={[]} />)
    const card = document.querySelector('.dsh-flow-card')
    expect(card?.getAttribute('data-shape')).toBe('diamond')
    expect(card?.querySelector('svg.dsh-flow-outline')).not.toBeNull()
    // 底色画在 plate 上，描边画在 stroke 上：两笔分开，选中/发光才能只改描边。
    expect(card?.querySelector('.dsh-flow-plate')).not.toBeNull()
    expect(card?.querySelector('.dsh-flow-stroke')).not.toBeNull()
  })

  it('子流程是双框：内外两条轮廓', () => {
    render(<FlowCanvas nodes={[node({ id: 'a', type: 'workflow', group: 'control' })]} edges={[]} />)
    const card = document.querySelector('.dsh-flow-card')
    expect(card?.getAttribute('data-shape')).toBe('double')
    expect(card?.querySelectorAll('.dsh-flow-stroke').length).toBe(2)
  })

  it('内容压在轮廓之上——轮廓是绝对定位的 SVG，静态内容会被它整个盖掉', () => {
    render(<FlowCanvas nodes={[node({ id: 'a', type: 'workflow', group: 'control' })]} edges={[]} />)
    const body = document.querySelector('.dsh-flow-body')
    // 回归点：内容层早先是 static，深色 plate 一填就把标题和 detail 遮死，
    // 画布上只剩一个空形状——而且 textContent 还在，查 DOM 看不出问题。
    expect((body as HTMLElement | null)?.style.position).toBe('relative')
  })

  it('动作节点还是方块', () => {
    render(<FlowCanvas nodes={[node({ id: 'a', type: 'mail', group: 'action' })]} edges={[]} />)
    expect(document.querySelector('.dsh-flow-card')?.getAttribute('data-shape')).toBe('rect')
  })

  it('有副作用的节点在标题前竖一根线——不再是贴边那条，贴边的会被形状裁掉', () => {
    const { unmount } = render(<FlowCanvas nodes={[node({ id: 'a', sideEffect: true })]} edges={[]} />)
    expect(document.querySelector('.dsh-flow-mark')).not.toBeNull()
    unmount()
    render(<FlowCanvas nodes={[node({ id: 'b', sideEffect: false })]} edges={[]} />)
    expect(document.querySelector('.dsh-flow-mark')).toBeNull()
  })
})

/** 分区带：一伙人站在一起，比逐格读标题更快看懂一张图。 */
describe('分区带', () => {
  it('图上给了带就画出来，并标上分组名', () => {
    const bands: readonly CanvasBand[] = [{ group: 'trigger', x: 0, y: 0, width: 400, height: 200 }]
    render(<FlowCanvas nodes={[node({ id: 'a' })]} edges={[]} bands={bands} />)
    const band = document.querySelector('.dsh-flow-band')
    expect(band).not.toBeNull()
    expect(band?.textContent).toBe('触发')
    expect((band as HTMLElement).style.width).toBe('400px')
  })

  it('没给带就一条都不画——没有分组的图不该凭空多出灰框', () => {
    render(<FlowCanvas nodes={[node({ id: 'a' })]} edges={[]} />)
    expect(document.querySelector('.dsh-flow-band')).toBeNull()
  })

  it('分组名认得三种，其它原样写出来', () => {
    expect([groupLabel('trigger'), groupLabel('control'), groupLabel('action')]).toEqual(['触发', '控制', '动作'])
    expect(groupLabel('custom')).toBe('custom')
  })
})

describe('形状图例', () => {
  it('五种形状都在图例里，且都带轮廓示例', () => {
    render(<FlowCanvas nodes={[node({ id: 'a' })]} edges={[]} />)
    const items = [...document.querySelectorAll('.dsh-flow-legend-item')]
    expect(items).toHaveLength(5)
    for (const item of items) expect(item.querySelector('svg path')?.getAttribute('d') ?? '').toContain('M')
    expect(items.map((item) => item.textContent)).toEqual(['入口', '分支', '循环', '子流程', '动作'])
  })
})

/** 导出：把看到的这张图带走，贴进周报或发给同事时不用再截图。 */
describe('导出图片', () => {
  it('画布上有导出按钮，静置时写着「导出图片」', () => {
    render(<FlowCanvas nodes={[node({ id: 'a' })]} edges={[]} />)
    expect(screen.getByRole('button', { name: '导出图片' })).toBeTruthy()
  })
})

/** 主路径：一条图里读者最该顺着看的那条线。 */
describe('primaryPathOf', () => {
  const chain = (specs: readonly (readonly [string, string])[]): CanvasEdge[] =>
    specs.map(([from, to], index) => ({ id: `${from}->${to}#${String(index)}`, from, to }))

  it('从触发器沿第一条出边走到底', () => {
    const nodes = [node({ id: 'a' }), node({ id: 'b', x: 320 }), node({ id: 'c', x: 640 })]
    const edges = chain([['a', 'b'], ['b', 'c']])
    expect([...primaryPathOf(nodes, edges)].sort()).toEqual(edges.map((edge) => edge.id).sort())
  })

  it('分叉只跟第一条出边：主路径是一条线，不是一张网', () => {
    const nodes = [node({ id: 'a' }), node({ id: 'b', x: 320 }), node({ id: 'c', x: 320, y: 200 })]
    const edges = chain([['a', 'b'], ['a', 'c']])
    expect([...primaryPathOf(nodes, edges)]).toEqual([edges[0]?.id])
  })

  it('没有触发器时从入度为 0 的节点起步', () => {
    const nodes = [node({ id: 'a', group: 'action' }), node({ id: 'b', group: 'action', x: 320 })]
    const edges = chain([['a', 'b']])
    expect([...primaryPathOf(nodes, edges)]).toEqual([edges[0]?.id])
  })

  it('环里不会转不停', () => {
    const nodes = [node({ id: 'a' }), node({ id: 'b', x: 320 })]
    const edges = chain([['a', 'b'], ['b', 'a']])
    expect(primaryPathOf(nodes, edges).size).toBeLessThanOrEqual(2)
  })
})
