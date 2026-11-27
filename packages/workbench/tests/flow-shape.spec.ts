/**
 * 形状是「远处看结构」的那层信息：缩到 0.2 倍看全貌时颜色只剩色块，轮廓还认得出。
 *
 * 这一组钉两件事：**类型到形状的映射**（内置控制节点各归各位，动作节点不许被冒认），
 * 以及**所有形状共用一个包围盒**（换形状不换盒子，布局和连线走廊才不用跟着改）。
 *
 * @module @free-dsh-plugins/dsh-workbench/tests/flow-shape
 */

import { describe, expect, it } from 'vitest'
import { NODE_SIZE } from '@free-lzj/dsh-decision'
import { SHAPE_LEGEND, insetOf, outlinePaths, shapeOf, type NodeShape } from '../src/client/flow-shape.tsx'

const SHAPES: readonly NodeShape[] = ['rect', 'capsule', 'diamond', 'hexagon', 'double']

describe('shapeOf', () => {
  it('内置控制节点各有各的轮廓', () => {
    expect(shapeOf('control', 'start')).toBe('capsule')
    expect(shapeOf('control', 'end')).toBe('capsule')
    expect(shapeOf('control', 'if')).toBe('diamond')
    expect(shapeOf('control', 'switch')).toBe('diamond')
    expect(shapeOf('control', 'loop')).toBe('hexagon')
    expect(shapeOf('control', 'workflow')).toBe('double')
  })

  it('连接器注册的动作节点一律方块——它们的类型名这里不认识，也不该猜', () => {
    expect(shapeOf('action', 'mail')).toBe('rect')
    expect(shapeOf('action', 'http')).toBe('rect')
    // 名字撞上形状表才轮到表说话。
    expect(shapeOf('action', 'if')).toBe('diamond')
  })

  it('触发器是胶囊：事件从这里进来，和开始/结束同一个语义', () => {
    expect(shapeOf('trigger', 'connector-thing')).toBe('capsule')
  })
})

describe('outlinePaths', () => {
  it('每种形状都画得出来，且都是闭合路径', () => {
    for (const shape of SHAPES) {
      const paths = outlinePaths(shape, NODE_SIZE.width, NODE_SIZE.height)
      expect(paths.length, shape).toBeGreaterThan(0)
      for (const d of paths) {
        expect(d.startsWith('M'), shape).toBe(true)
        expect(d.endsWith('Z'), shape).toBe(true)
        expect(d.length, shape).toBeGreaterThan(20)
      }
    }
  })

  it('双框是两条轮廓，其余是一条', () => {
    expect(outlinePaths('double', NODE_SIZE.width, NODE_SIZE.height)).toHaveLength(2)
    for (const shape of SHAPES.filter((item) => item !== 'double')) {
      expect(outlinePaths(shape, NODE_SIZE.width, NODE_SIZE.height), shape).toHaveLength(1)
    }
  })

  it('包围盒一样大：换形状不换盒子', () => {
    // 椭圆弧的半径参数也是数字，只看每段命令后的第一对坐标太脆；这里换一种判据——
    // 路径里的数字一个都不许超过包围盒（菱形顶点内缩 1px，所以是上限而不是等号）。
    for (const shape of SHAPES) {
      for (const d of outlinePaths(shape, NODE_SIZE.width, NODE_SIZE.height)) {
        const numbers = (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number)
        expect(Math.max(...numbers), shape).toBeLessThanOrEqual(Math.max(NODE_SIZE.width, NODE_SIZE.height))
        expect(Math.min(...numbers), shape).toBeGreaterThanOrEqual(0)
      }
    }
  })
})

describe('insetOf', () => {
  it('每种形状都留出文字安全区，但不会窄到放不下字', () => {
    for (const shape of SHAPES) {
      const inset = insetOf(shape)
      expect(inset, shape).toBeGreaterThan(0)
      // 两边加起来不能吃掉半张卡：剩下的宽度还得能写下一个短标题。
      expect(inset * 2, shape).toBeLessThan(NODE_SIZE.width / 2)
    }
  })

  it('菱形最吃亏：它在上下收窄，安全区必须是最大的那几个之一', () => {
    expect(insetOf('diamond')).toBeGreaterThanOrEqual(insetOf('rect'))
    expect(insetOf('diamond')).toBeGreaterThanOrEqual(insetOf('hexagon'))
  })
})

describe('SHAPE_LEGEND', () => {
  it('五种形状一个不落，每种都有中文说明', () => {
    expect(SHAPE_LEGEND.map((item) => item.shape).sort()).toEqual([...SHAPES].sort())
    for (const item of SHAPE_LEGEND) expect(item.label.length, item.shape).toBeGreaterThan(0)
  })
})
