/**
 * The Host half: one in-memory document, one write at a time.
 *
 * The two cases worth a spec are the ones a route cannot show: a second process
 * writing while the first is mid-commit, and a page reading back what it just
 * wrote (the in-memory snapshot must only move after the file landed).
 *
 * @module @free-lzj/dsh-backlog/tests/host
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BacklogHost } from '../src/host.ts'
import { MAX_ITEMS, STATE_DIR, STATE_FILE, type BacklogDocument } from '../src/protocol.ts'
import { addItem, emptyDocument, writeDocument } from '../src/store.ts'

let home = ''

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'dsh-backlog-host-'))
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

/** Read the file the host wrote. */
async function onDisk(): Promise<BacklogDocument> {
  const text = await readFile(join(home, STATE_DIR, STATE_FILE), 'utf8')
  return JSON.parse(text) as BacklogDocument
}

describe('BacklogHost', () => {
  it('keeps every open item beyond the history limit in the reply, memory and disk', async () => {
    let seed = emptyDocument()
    for (let index = 0; index < MAX_ITEMS; index += 1) seed = addItem(seed, { title: `open ${index}` }).document
    await writeDocument(home, seed)
    const host = new BacklogHost(home)
    const answer = await host.add({ title: 'one more open item' })
    expect(answer.document.items).toHaveLength(MAX_ITEMS + 1)
    expect(await host.state()).toEqual(answer.document)
    expect(await onDisk()).toEqual(answer.document)
    expect((await new BacklogHost(home).state()).items).toHaveLength(MAX_ITEMS + 1)
  })

  it('starts empty when nothing was ever recorded', async () => {
    const host = new BacklogHost(home)
    await host.loaded()
    expect((await host.state()).items).toEqual([])
  })

  it('adds an item and persists it before answering', async () => {
    const host = new BacklogHost(home)
    const { item, duplicate } = await host.add({ title: '删除临时脚本', kind: 'cleanup' })
    expect(duplicate).toBe(false)
    expect((await onDisk()).items.map((entry) => entry.id)).toEqual([item.id])
  })

  it('reads back what the previous process wrote', async () => {
    const first = new BacklogHost(home)
    const { item } = await first.add({ title: '跨进程' })
    const second = new BacklogHost(home)
    expect((await second.state()).items.map((entry) => entry.id)).toEqual([item.id])
  })

  it('serializes overlapping writes instead of letting the older one win', async () => {
    const host = new BacklogHost(home)
    await host.loaded()
    const titles = ['甲', '乙', '丙', '丁', '戊']
    await Promise.all(titles.map((title) => host.add({ title })))
    const stored = await onDisk()
    expect(stored.items).toHaveLength(titles.length)
    expect(stored.items.map((entry) => entry.title).sort()).toEqual([...titles].sort())
  })

  it('answers a duplicate without writing again', async () => {
    const host = new BacklogHost(home)
    const first = await host.add({ title: '只记一次', dedupeKey: 'once' })
    const second = await host.add({ title: '只记一次', dedupeKey: 'once' })
    expect(second.duplicate).toBe(true)
    expect(second.item.id).toBe(first.item.id)
    expect((await onDisk()).items).toHaveLength(1)
  })

  it('closes, reopens and edits through the same document', async () => {
    const host = new BacklogHost(home)
    const { item } = await host.add({ title: '验收后删除' })
    const closed = await host.close(item.id, { outcome: 'done', by: 'agent', note: '已删' })
    expect(closed?.item.status).toBe('done')
    expect((await host.state()).items[0]?.status).toBe('done')
    expect((await onDisk()).items[0]?.closedBy).toBe('agent')

    const reopened = await host.reopen(item.id)
    expect(reopened?.item.status).toBe('open')
    expect((await onDisk()).items[0]?.status).toBe('open')

    const updated = await host.update(item.id, { title: '改个标题' })
    expect(updated?.item.title).toBe('改个标题')
    expect((await host.state()).items[0]?.title).toBe('改个标题')
  })

  it('answers undefined for an unknown reference and writes nothing', async () => {
    const host = new BacklogHost(home)
    await host.add({ title: '有东西' })
    const before = await onDisk()
    expect(await host.close('missing', { outcome: 'done' })).toBeUndefined()
    expect(await host.reopen('missing')).toBeUndefined()
    expect(await host.update('missing', { title: 'x' })).toBeUndefined()
    expect(await onDisk()).toEqual(before)
  })

  it('sorts on read without changing the stored order', async () => {
    const host = new BacklogHost(home)
    const first = await host.add({ title: '先记的' })
    await host.close(first.item.id, { outcome: 'done' })
    const second = await host.add({ title: '后记的' })
    expect((await host.sorted()).items.map((item) => item.id)).toEqual([second.item.id, first.item.id])
    // 存储顺序是「新记的在前」，与读出来给页面的顺序不同。
    expect((await host.state()).items.map((item) => item.id)).toEqual([second.item.id, first.item.id])
  })
})
