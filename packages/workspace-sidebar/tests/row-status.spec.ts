/**
 * 会话行四态投影与单列状态筛选。
 *
 * 这里钉住三件事：
 *
 * 1. 优先级：running → pending → blank → unread → completed → idle。
 * 2. 「未读」有两个来源：宿主说跑完了没人看，或本地水位落后于 updatedAt。
 * 3. 归档行不被状态标签筛掉（它在原位灰显，「全部」以外也应留着）。
 *
 * @module @free-lzj/dsh-workspace-sidebar/tests/row-status
 */

import { describe, expect, it } from 'vitest'
import { EMPTY_READ, markSeen, type ReadState } from '../src/client/read-state.ts'
import {
  STATUS_TABS, filterByStatus, rowStateOf, type RowStatusFacts,
} from '../src/client/row-status.ts'

function facts(overrides: Partial<RowStatusFacts> = {}): RowStatusFacts {
  return {
    id: 's1',
    blank: false,
    running: false,
    completed: false,
    updatedAt: 100,
    ...overrides,
  }
}

function seen(id: string, updatedAt: number): ReadState {
  return markSeen(EMPTY_READ, id, updatedAt)
}

describe('会话行四态', () => {
  it('从没读过的会话是 idle，不是未读', () => {
    expect(rowStateOf(facts(), EMPTY_READ)).toBe('idle')
  })

  it('宿主报「跑完没人看」时是未读', () => {
    expect(rowStateOf(facts({ completed: true }), EMPTY_READ)).toBe('unread')
  })

  it('本地水位落后于 updatedAt 时是未读', () => {
    expect(rowStateOf(facts({ updatedAt: 200 }), seen('s1', 100))).toBe('unread')
  })

  it('水位追平后转为已完成', () => {
    expect(rowStateOf(facts({ updatedAt: 100 }), seen('s1', 100))).toBe('completed')
  })

  it('正在跑优先于未读', () => {
    expect(rowStateOf(facts({ running: true, completed: true }), EMPTY_READ)).toBe('running')
  })

  it('待处理交互优先于未读', () => {
    expect(rowStateOf(facts({ pendingInteraction: 'question', completed: true }), EMPTY_READ)).toBe('pending')
  })

  it('空白行不显示未读点', () => {
    expect(rowStateOf(facts({ blank: true, completed: true }), EMPTY_READ)).toBe('blank')
  })

  it('水位只看本行自己的 id', () => {
    expect(rowStateOf(facts({ id: 's2', updatedAt: 200 }), seen('s1', 100))).toBe('idle')
  })
})

describe('单列状态筛选', () => {
  const read = seen('read', 100)
  const rows = [
    { archived: false, ...facts({ id: 'run', running: true }) },
    { archived: false, ...facts({ id: 'unread', completed: true }) },
    { archived: false, ...facts({ id: 'read', updatedAt: 100 }) },
    { archived: false, ...facts({ id: 'idle' }) },
    { archived: true, ...facts({ id: 'archived-idle' }) },
  ]

  it('「全部」原样返回同一引用', () => {
    expect(filterByStatus(rows, read, 'all')).toBe(rows)
  })

  it('按进行中筛选', () => {
    expect(filterByStatus(rows, read, 'running').map(row => row.id)).toEqual(['run', 'archived-idle'])
  })

  it('按未读筛选', () => {
    expect(filterByStatus(rows, read, 'unread').map(row => row.id)).toEqual(['unread', 'archived-idle'])
  })

  it('按已完成筛选，idle 行不混进来', () => {
    expect(filterByStatus(rows, read, 'completed').map(row => row.id)).toEqual(['read', 'archived-idle'])
  })

  it('归档行在任何标签下都保留', () => {
    for (const tab of STATUS_TABS) {
      expect(filterByStatus(rows, read, tab).some(row => row.id === 'archived-idle')).toBe(true)
    }
  })
})
