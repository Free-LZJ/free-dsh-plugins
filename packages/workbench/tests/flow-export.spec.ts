/**
 * 导出的两个纯计算：取景框与文件名。
 *
 * 光栅化本身在真实浏览器里才跑得通（jsdom 没有 canvas），所以这里钉住能在单测里
 * 判对的那部分——**框错一点，导出就会缺一块图；名字错一个字符，下载直接失败**。
 *
 * @module @free-dsh-plugins/dsh-workbench/tests/flow-export
 */

import { describe, expect, it } from 'vitest'
import { NODE_SIZE } from '@free-lzj/dsh-decision'
import { EXPORT_PADDING, exportBoxOf, exportFileName } from '../src/client/flow-export.ts'

describe('exportBoxOf', () => {
  it('圈住所有卡片，外加一圈留白', () => {
    const box = exportBoxOf([
      { x: 100, y: 50 },
      { x: 500, y: 300 },
    ], { width: 280, height: 104 })
    expect(box.x).toBe(100 - EXPORT_PADDING)
    expect(box.y).toBe(50 - EXPORT_PADDING)
    // 右沿是第二张卡的右边，下沿是它自己的下边。
    expect(box.width).toBe(500 + 280 - 100 + EXPORT_PADDING * 2)
    expect(box.height).toBe(300 + 104 - 50 + EXPORT_PADDING * 2)
  })

  it('留白可调：给 0 就贴着卡片出图', () => {
    const box = exportBoxOf([{ x: 10, y: 20 }], { width: 280, height: 104 }, 0)
    expect(box).toEqual({ x: 10, y: 20, width: 280, height: 104 })
  })

  it('负坐标也能圈住：反方向布局会把节点甩到原点左边', () => {
    const box = exportBoxOf([{ x: -200, y: -80 }], { width: 280, height: 104 })
    expect(box.x).toBe(-200 - EXPORT_PADDING)
    expect(box.y).toBe(-80 - EXPORT_PADDING)
  })

  it('没有卡片时是空框，不是无穷大', () => {
    expect(exportBoxOf([], { width: 280, height: 104 })).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })

  it('卡片尺寸用的就是画布那一份：换尺寸不用改这里', () => {
    const box = exportBoxOf([{ x: 0, y: 0 }], NODE_SIZE, 0)
    expect(box.width).toBe(NODE_SIZE.width)
    expect(box.height).toBe(NODE_SIZE.height)
  })
})

describe('exportFileName', () => {
  const at = new Date(2026, 10, 26, 18, 15, 3)

  it('图名接时间戳，后缀是 png', () => {
    expect(exportFileName('邮件分诊', at)).toBe('邮件分诊-20261126-181503.png')
  })

  it('同一张图导两次不互相覆盖', () => {
    const later = new Date(2026, 10, 26, 18, 15, 4)
    expect(exportFileName('邮件分诊', later)).not.toBe(exportFileName('邮件分诊', at))
  })

  it('路径分隔符与保留字符会被清掉——它们会让下载直接失败', () => {
    expect(exportFileName('a/b\\c:d*e?f"g<h>i|j', at)).toBe('abcdefghij-20261126-181503.png')
  })

  it('空白收成短横，别让文件名里有空格', () => {
    expect(exportFileName('邮件 分诊  夜间', at)).toBe('邮件-分诊-夜间-20261126-181503.png')
  })

  it('没给图名也有个像样的名字', () => {
    expect(exportFileName('', at)).toBe('workflow-20261126-181503.png')
    expect(exportFileName('   ', at)).toBe('workflow-20261126-181503.png')
  })
})
