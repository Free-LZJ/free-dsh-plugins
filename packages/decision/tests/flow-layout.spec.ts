import { describe, expect, it } from 'vitest'
import { NODE_SIZE, layerOf, resolveLayout, resolvePositions } from '../src/flow/layout.ts'
import type { Flow, FlowNodeSpec } from '../src/flow/types.ts'

/** 造一张图；`out` 用 id 列表简写。 */
function flow(specs: Readonly<Record<string, readonly string[]>>, pos: Readonly<Record<string, { x: number; y: number }>> = {}): Flow {
  const nodes: FlowNodeSpec[] = Object.entries(specs).map(([id, outs]) => ({
    id,
    type: 'x',
    ...(outs.length === 0 ? {} : { out: outs.map(to => ({ to })) }),
    ...(pos[id] === undefined ? {} : { pos: pos[id] }),
  }))
  return { id: 'f', name: 'f', connector: 'test', nodes }
}

describe('layerOf', () => {
  it('触发器在第 0 层，动作依次往下', () => {
    const layers = layerOf(flow({ a: ['b'], b: ['c'], c: [] }))
    expect([layers.get('a'), layers.get('b'), layers.get('c')]).toEqual([0, 1, 2])
  })

  it('汇合点落在最长的前驱之后，不是最短', () => {
    // a → b → d 与 a → d：d 有两个前驱，最短是 1，最长是 2。
    const layers = layerOf(flow({ a: ['b', 'd'], b: ['d'], d: [] }))
    expect(layers.get('d')).toBe(2)
  })
})

describe('resolvePositions', () => {
  it('同一张图反复算坐标一致', () => {
    const f = flow({ a: ['b', 'c'], b: [], c: [] })
    const first = resolvePositions(f)
    const second = resolvePositions(f)
    expect([...first.entries()]).toEqual([...second.entries()])
  })

  it('有 pos 的节点一个像素都不动', () => {
    const pinned = { x: 999, y: 888 }
    const f = flow({ a: ['b'], b: [] }, { b: pinned })
    expect(resolvePositions(f).get('b')).toEqual(pinned)
  })

  it('新增节点不会打乱已有的人工位置', () => {
    const pinned = { x: 500, y: 300 }
    const before = flow({ a: ['b'], b: [] }, { a: pinned })
    const after = flow({ a: ['b', 'c'], b: [], c: [] }, { a: pinned })
    expect(resolvePositions(before).get('a')).toEqual(pinned)
    expect(resolvePositions(after).get('a')).toEqual(pinned)
    expect(resolvePositions(after).get('c')).toBeDefined()
  })

  it('同一层的节点横向排开、不重叠', () => {
    const f = flow({ a: ['b', 'c', 'd'], b: [], c: [], d: [] })
    const positions = resolvePositions(f)
    const b = positions.get('b')!
    const c = positions.get('c')!
    const d = positions.get('d')!
    // 同层：纵坐标相同，横坐标互不相同。
    expect(new Set([b.y, c.y, d.y]).size).toBe(1)
    expect(new Set([b.x, c.x, d.x]).size).toBe(3)
  })

  it('后一层的 y 比前一层大（自上而下）', () => {
    const positions = resolvePositions(flow({ a: ['b'], b: [] }))
    expect(positions.get('b')!.y).toBeGreaterThan(positions.get('a')!.y)
    // 单链不左右晃。
    expect(positions.get('b')!.x).toBe(positions.get('a')!.x)
  })

  it('居中时父节点落在子节点中间的上方', () => {
    const positions = resolvePositions(flow({ root: ['a', 'b', 'c'], a: [], b: [], c: [] }), { align: 'center' })
    const xs = ['a', 'b', 'c'].map(id => positions.get(id)!.x).sort((l, r) => l - r)
    const middle = (xs[0]! + xs[2]!) / 2
    // 父节点在中轴上，误差不超过半个间距。
    expect(Math.abs(positions.get('root')!.x - middle)).toBeLessThan(1)
  })

  it('左对齐时父节点在排头', () => {
    const positions = resolvePositions(flow({ root: ['a', 'b', 'c'], a: [], b: [], c: [] }), { align: 'start' })
    const xs = ['a', 'b', 'c'].map(id => positions.get(id)!.x).sort((l, r) => l - r)
    expect(Math.abs(positions.get('root')!.x - xs[0]!)).toBeLessThan(1)
  })
})

/**
 * 间距必须按**画布上那张卡的真实尺寸**算。
 *
 * 这一组是回归用例：间距早先是写死的 250 / 140，比卡片窄，于是排出来的图同层两张卡
 * 叠 30px、横向走向时相邻两层叠掉小半张卡。布局算得对不对，判据是「两张卡会不会碰到」，
 * 不是「数字好不好看」。
 */
describe('resolvePositions 不许把卡片排到彼此身上', () => {
  it('同层相邻两张卡横向至少隔开一张卡的宽度', () => {
    const positions = resolvePositions(flow({ root: ['a', 'b'], a: [], b: [] }))
    const gap = Math.abs(positions.get('a')!.x - positions.get('b')!.x)
    expect(gap).toBeGreaterThanOrEqual(NODE_SIZE.width)
  })

  it('相邻两层在层轴上至少隔开一张卡的厚度（纵向）', () => {
    const positions = resolvePositions(flow({ a: ['b'], b: [] }))
    const gap = Math.abs(positions.get('b')!.y - positions.get('a')!.y)
    expect(gap).toBeGreaterThanOrEqual(NODE_SIZE.height)
  })

  it('相邻两层在层轴上至少隔开一张卡的宽度（横向）', () => {
    // 横向排列时层轴是 x，卡片占的是宽度——这一步过去只走了 140，直接把两层叠穿。
    const positions = resolvePositions(flow({ a: ['b'], b: [] }), { direction: 'LR' })
    const gap = Math.abs(positions.get('b')!.x - positions.get('a')!.x)
    expect(gap).toBeGreaterThanOrEqual(NODE_SIZE.width)
  })

  it('反方向布局不会把节点甩到负坐标去', () => {
    for (const direction of ['BT', 'RL'] as const) {
      const positions = resolvePositions(flow({ a: ['b', 'c'], b: [], c: [] }), { direction })
      for (const [id, point] of positions) {
        expect(point.x, `${direction} ${id}.x`).toBeGreaterThanOrEqual(0)
        expect(point.y, `${direction} ${id}.y`).toBeGreaterThanOrEqual(0)
      }
    }
  })

  it('紧凑模式只是收紧空隙，不会收到叠起来', () => {
    const positions = resolvePositions(flow({ root: ['a', 'b'], a: [], b: [] }), { strategy: 'compact' })
    const gap = Math.abs(positions.get('a')!.x - positions.get('b')!.x)
    expect(gap).toBeGreaterThanOrEqual(NODE_SIZE.width)
  })
})

/** 造一张带类型的图：分区带要靠 type 反查分组。 */
interface TypedSpec {
  readonly id: string
  readonly type: string
  readonly out?: readonly string[]
}

function typedFlow(specs: readonly TypedSpec[]): Flow {
  return {
    id: 'f',
    name: 'f',
    connector: 'test',
    nodes: specs.map((spec) => {
      const outs = spec.out ?? []
      return {
        id: spec.id,
        type: spec.type,
        ...(outs.length === 0 ? {} : { out: outs.map((to) => ({ to })) }),
      }
    }),
  }
}

/** 类型 → 分组，和引擎注册节点时那份表一个意思。 */
const GROUPS: Readonly<Record<string, string>> = { start: 'trigger', branch: 'control', mail: 'action' }
const groupOf = (type: string): string | undefined => GROUPS[type]

describe('resolveLayout 的分区带', () => {
  it('不传 groupOf 就不出带：老调用方拿到的东西一个字节都不变', () => {
    const plain = flow({ a: ['b'], b: [] })
    const result = resolveLayout(plain)
    expect(result.bands).toEqual([])
    expect([...result.positions.entries()]).toEqual([...resolvePositions(plain).entries()])
  })

  it('一个组出一条带，按 触发 → 控制 → 动作 排', () => {
    const result = resolveLayout(
      typedFlow([
        { id: 'a', type: 'start', out: ['b'] },
        { id: 'b', type: 'branch', out: ['c'] },
        { id: 'c', type: 'mail' },
      ]),
      { groupOf },
    )
    expect(result.bands.map((band) => band.group)).toEqual(['trigger', 'control', 'action'])
  })

  it('带圈住自己那组的所有节点，还往外留一点', () => {
    const result = resolveLayout(
      typedFlow([
        { id: 'a', type: 'start', out: ['b', 'c'] },
        { id: 'b', type: 'branch' },
        { id: 'c', type: 'branch' },
      ]),
      { groupOf },
    )
    const control = result.bands.find((band) => band.group === 'control')
    expect(control).toBeDefined()
    const box = control ?? { x: 0, y: 0, width: 0, height: 0, group: 'control' }
    for (const id of ['b', 'c']) {
      const at = result.positions.get(id)
      expect(at).toBeDefined()
      if (at === undefined) continue
      expect(at.x).toBeGreaterThan(box.x)
      expect(at.y).toBeGreaterThan(box.y)
      expect(at.x + NODE_SIZE.width).toBeLessThan(box.x + box.width)
      expect(at.y + NODE_SIZE.height).toBeLessThan(box.y + box.height)
    }
  })

  it('组和组之间不叠：上一组的带够不着下一组的节点', () => {
    const result = resolveLayout(
      typedFlow([
        { id: 'a', type: 'start', out: ['b'] },
        { id: 'b', type: 'mail' },
      ]),
      { groupOf },
    )
    const first = result.bands[0]
    const second = result.bands[1]
    if (first === undefined || second === undefined) throw new Error('带没出来')
    expect(first.y + first.height).toBeLessThanOrEqual(second.y)
  })

  it('同层里同组连成一片：带才画得成矩形，而不是把别人圈进来', () => {
    const result = resolveLayout(
      typedFlow([
        { id: 'root', type: 'start', out: ['a1', 'b1', 'a2'] },
        { id: 'a1', type: 'mail' },
        { id: 'b1', type: 'branch' },
        { id: 'a2', type: 'mail' },
      ]),
      { groupOf },
    )
    const xs = ['a1', 'a2'].map((id) => result.positions.get(id)?.x ?? 0).sort((left, right) => left - right)
    const middle = result.positions.get('b1')?.x ?? 0
    const first = xs[0] ?? 0
    const last = xs[1] ?? 0
    // 两个动作节点挨在一起，控制节点在它们外侧，不是夹在中间。
    expect(middle <= first || middle >= last).toBe(true)
  })
})

