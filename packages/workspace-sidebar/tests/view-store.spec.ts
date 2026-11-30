import { beforeEach, describe, expect, it } from 'vitest'
import { createWorkspaceViewStore } from '../src/client/official/stores.ts'

/**
 * The view store is a fork of the official one with two deliberate changes:
 * a manual order survives a round trip through 'updated', and dragging while
 * 'updated' is selected seeds — but never overwrites — saved manual accounts.
 * These specs pin both behaviours so a future sync with the official store
 * cannot silently restore the overwrite.
 */
let serial = 0
/** Backing map of the localStorage stub; scoped store keys land here too. */
let storage: Map<string, string>

beforeEach(() => {
  const map = new Map<string, string>()
  storage = map
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value) },
      removeItem: (key: string) => { map.delete(key) },
      clear: () => { map.clear() },
      key: () => null,
      length: 0,
    },
  })
})

function open(): ReturnType<ReturnType<typeof createWorkspaceViewStore>['create']> {
  serial += 1
  return createWorkspaceViewStore().create(`spec-${serial}`)
}

const recency = { 'ws-a': ['s1', 's2', 's3'], 'ws-b': ['y', 'x'] }

describe('视图排序账本', () => {
  it('切到最近更新再切回手动，拖过的手序保留', () => {
    const store = open()
    store.actions.setSessionOrder('ws-a', ['s2', 's1', 's3'], recency)
    store.actions.setOrderBy('updated', recency)
    expect(store.getSnapshot().orderBy).toBe('updated')
    expect(store.getSnapshot().sessionOrderByAccount['ws-a']).toEqual(['s2', 's1', 's3'])
    store.actions.setOrderBy('manual', recency)
    expect(store.getSnapshot().sessionOrderByAccount['ws-a']).toEqual(['s2', 's1', 's3'])
  })

  it('从没拖过时，切到手动用当前屏幕顺序播种', () => {
    const store = open()
    store.actions.setOrderBy('updated', recency)
    store.actions.setOrderBy('manual', { 'ws-a': ['s3', 's2', 's1'] })
    expect(store.getSnapshot().sessionOrderByAccount['ws-a']).toEqual(['s3', 's2', 's1'])
  })

  it('最近更新下拖动会切回手动，且不覆盖别组已保存的手序', () => {
    const store = open()
    store.actions.setSessionOrder('ws-a', ['s3', 's2', 's1'], recency)
    store.actions.setOrderBy('updated', recency)
    store.actions.setSessionOrder('ws-b', ['x', 'y'], recency)
    const state = store.getSnapshot()
    expect(state.orderBy).toBe('manual')
    expect(state.sessionOrderByAccount['ws-a']).toEqual(['s3', 's2', 's1'])
    expect(state.sessionOrderByAccount['ws-b']).toEqual(['x', 'y'])
  })
})

describe('侧边对话开关账本', () => {
  it('默认不显示侧边对话，切换后写进持久化快照', () => {
    const store = open()
    expect(store.getSnapshot().sideChat).toBe('hide')
    store.actions.setSideChat('only')
    expect(store.getSnapshot().sideChat).toBe('only')
    // The spec-scoped store keeps its own key ('<persist>.<scope>'), so find it
    // rather than assuming the bare key.
    const key = [...storage.keys()].find(name => name.startsWith('dsh.workspace-sidebar.view.v2'))
    expect(key).toBeDefined()
    const stored = JSON.parse(storage.get(key as string) ?? '{}')
    expect(stored.sideChat).toBe('only')
  })
})
