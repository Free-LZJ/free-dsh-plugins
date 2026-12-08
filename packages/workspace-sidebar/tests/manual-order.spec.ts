import { describe, expect, it } from 'vitest'
import { reconcileManualOrder } from '../src/client/workspace/tree.ts'

/**
 * 手动排序只认「保存过的手序」里成员的相对位置。保存顺序没见过的成员
 * （工作台 open_session、agent 建的、别的窗口建的）按最近更新排在最前，
 * 不再追加到末尾——这是用户可见的行为，改动必须让这些断言红。
 */
function summaries(entries: Record<string, number>): never {
  return Object.fromEntries(
    Object.entries(entries).map(([id, updatedAt]) => [id, { id, updatedAt }]),
  ) as never
}

/** Session ids travel branded; the fixtures only need the string identity. */
const ids = (...values: string[]): never[] => values as never

const noPins = { pinnedSessionIds: ids(), archivedSessionIds: ids() }

describe('手动排序：新会话排最前', () => {
  it('保存顺序没见过的新会话按最近更新排到已保存成员之前', () => {
    const order = reconcileManualOrder(ids('a', 'b', 'c'), ['a', 'b'], summaries({ a: 100, b: 200, c: 300 }))
    expect(order).toEqual(['c', 'a', 'b'])
  })

  it('多个新会话之间按最近更新降序，整体在已保存成员之前', () => {
    const order = reconcileManualOrder(
      ids('a', 'b', 'c', 'd'),
      ['a', 'b'],
      summaries({ a: 100, b: 200, c: 300, d: 400 }),
    )
    expect(order).toEqual(['d', 'c', 'a', 'b'])
  })

  it('已保存成员的相对顺序不因为新会话前插而改变', () => {
    const order = reconcileManualOrder(ids('a', 'b', 'c'), ['b', 'a'], summaries({ a: 100, b: 200, c: 50 }))
    expect(order).toEqual(['c', 'b', 'a'])
  })

  it('置顶的未保存会话仍在最前，新会话紧随其后', () => {
    const order = reconcileManualOrder(
      ids('a', 'b', 'c', 'p'),
      ['a', 'b'],
      summaries({ a: 100, b: 200, c: 300, p: 50 }),
      { pinnedSessionIds: ids('p'), archivedSessionIds: ids() },
    )
    expect(order).toEqual(['p', 'c', 'a', 'b'])
  })

  it('新会话本身是归档的时仍留在末尾', () => {
    const order = reconcileManualOrder(
      ids('a', 'b', 'd'),
      ['a', 'b'],
      summaries({ a: 100, b: 200, d: 300 }),
      { pinnedSessionIds: ids(), archivedSessionIds: ids('d') },
    )
    expect(order).toEqual(['a', 'b', 'd'])
  })

  it('从没保存过顺序时全部按最近更新', () => {
    expect(reconcileManualOrder(ids('a', 'b'), undefined, summaries({ a: 100, b: 300 }))).toEqual(['b', 'a'])
  })

  it('保存顺序里已消失的成员被丢弃，不留空洞', () => {
    const order = reconcileManualOrder(ids('a', 'b'), ['gone', 'a', 'b'], summaries({ a: 100, b: 200 }), noPins)
    expect(order).toEqual(['a', 'b'])
  })
})
