/**
 * The backlog document's rules, exercised as pure functions.
 *
 * Every case here is one a hand-edited file, a second tool call, or a panel
 * click can produce, and each one has a "wrong" answer the page would show
 * without it: a row that cannot be drawn, a finished item that comes back to
 * life, a duplicate recorded twice because the agent retried.
 *
 * @module @free-lzj/dsh-backlog/tests/store
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BacklogInputError, MAX_ITEMS, MAX_LINES, MAX_LINE_LENGTH, STATE_DIR, STATE_FILE } from '../src/protocol.ts'
import {
  addItem,
  cleanLines,
  closeItem,
  emptyDocument,
  findItem,
  normalizeDocument,
  readDocument,
  reopenItem,
  shortId,
  sortItems,
  updateItem,
  writeDocument,
} from '../src/store.ts'

let home = ''

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'dsh-backlog-store-'))
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

/** Add one item and return the resulting document plus item. */
function addOne(document = emptyDocument(), input: { title: string } & Record<string, unknown> = { title: '删除临时脚本' }) {
  return addItem(document, input)
}

describe('addItem', () => {
  it('records an open item with both timestamps and the default kind', () => {
    const { document, item, duplicate } = addOne()
    expect(duplicate).toBe(false)
    expect(document.items).toEqual([item])
    expect(item.status).toBe('open')
    expect(item.kind).toBe('followup')
    expect(item.createdAt).toBe(item.updatedAt)
    expect(Number.isNaN(Date.parse(item.createdAt))).toBe(false)
  })

  it('keeps the fields a reader needs and drops empty ones', () => {
    const { item } = addOne(emptyDocument(), {
      title: '  验收迁移脚本  ',
      kind: 'verify',
      detail: ' 旧目录里还有 3 个临时文件 ',
      acceptance: '列目录为空',
      paths: 'C:\\tmp\\a\n\nC:\\tmp\\b\n',
      commands: 'dir C:\\tmp',
      origin: { source: 'tool', sessionId: 'session-1' },
    })
    expect(item.title).toBe('验收迁移脚本')
    expect(item.kind).toBe('verify')
    expect(item.detail).toBe('旧目录里还有 3 个临时文件')
    expect(item.paths).toEqual(['C:\\tmp\\a', 'C:\\tmp\\b'])
    expect(item.commands).toEqual(['dir C:\\tmp'])
    expect(item.origin).toEqual({ source: 'tool', sessionId: 'session-1' })
  })

  it('refuses an empty title', () => {
    expect(() => addItem(emptyDocument(), { title: '   ' })).toThrow(BacklogInputError)
  })

  it('returns the still-open item with the same dedupe key instead of a second copy', () => {
    const first = addItem(emptyDocument(), { title: '删除临时文件', dedupeKey: 'cleanup-tmp' })
    const second = addItem(first.document, { title: '删除临时文件（重试）', dedupeKey: 'cleanup-tmp' })
    expect(second.duplicate).toBe(true)
    expect(second.item.id).toBe(first.item.id)
    expect(second.document.items).toHaveLength(1)
  })

  it('records again once that dedupe key has been closed', () => {
    const first = addItem(emptyDocument(), { title: '删除临时文件', dedupeKey: 'cleanup-tmp' })
    const closed = closeItem(first.document, first.item.id, { outcome: 'done' })
    const second = addItem(closed?.document ?? emptyDocument(), { title: '删除临时文件', dedupeKey: 'cleanup-tmp' })
    expect(second.duplicate).toBe(false)
    expect(second.document.items).toHaveLength(2)
  })
})

describe('findItem', () => {
  it('matches an exact id and a unique prefix', () => {
    const { document, item } = addOne()
    expect(findItem(document, item.id)).toBe(item)
    expect(findItem(document, shortId(item.id))).toBe(item)
    expect(findItem(document, '')).toBeUndefined()
    expect(findItem(document, 'nope')).toBeUndefined()
  })

  it('refuses a prefix two items share', () => {
    const document = {
      version: 1 as const,
      items: [
        { id: 'aaaa1111-1', title: '甲', kind: 'followup' as const, status: 'open' as const, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
        { id: 'aaaa1111-2', title: '乙', kind: 'followup' as const, status: 'open' as const, createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' },
      ],
    }
    expect(findItem(document, 'aaaa1111')).toBeUndefined()
    expect(findItem(document, 'aaaa1111-2')?.title).toBe('乙')
  })
})

describe('closeItem / reopenItem', () => {
  it('records the outcome, the time and who closed it', () => {
    const { document, item } = addOne()
    const closed = closeItem(document, item.id, { outcome: 'done', by: 'agent', note: '已核对' })
    expect(closed?.item.status).toBe('done')
    expect(closed?.item.closedBy).toBe('agent')
    expect(closed?.item.note).toBe('已核对')
    expect(Number.isNaN(Date.parse(closed?.item.closedAt ?? ''))).toBe(false)
  })

  it('answers undefined for an unknown reference and leaves the document alone', () => {
    const { document } = addOne()
    expect(closeItem(document, 'missing', { outcome: 'done' })).toBeUndefined()
    expect(reopenItem(document, 'missing')).toBeUndefined()
  })

  it('puts a closed item back without its closing fields', () => {
    const { document, item } = addOne()
    const closed = closeItem(document, item.id, { outcome: 'dropped', by: 'user', note: '不做' })
    const reopened = reopenItem(closed?.document ?? document, item.id)
    expect(reopened?.item.status).toBe('open')
    expect(reopened?.item.closedAt).toBeUndefined()
    expect(reopened?.item.closedBy).toBeUndefined()
    // 备注是内容，不是关闭状态：重开不该把它抹掉。
    expect(reopened?.item.note).toBe('不做')
  })
})

describe('updateItem', () => {
  it('replaces the fields given and keeps the rest', () => {
    const { document, item } = addOne(emptyDocument(), { title: '旧标题', detail: '旧说明', acceptance: '旧验收' })
    const updated = updateItem(document, item.id, { title: '新标题', kind: 'fix' })
    expect(updated?.item.title).toBe('新标题')
    expect(updated?.item.kind).toBe('fix')
    expect(updated?.item.detail).toBe('旧说明')
    expect(updated?.item.acceptance).toBe('旧验收')
    expect(updated?.item.status).toBe('open')
  })

  it('drops a field when the replacement is blank', () => {
    const { document, item } = addOne(emptyDocument(), { title: '标题', detail: '说明' })
    const updated = updateItem(document, item.id, { detail: '   ' })
    expect(updated?.item.detail).toBeUndefined()
  })

  it('refuses to blank the title', () => {
    const { document, item } = addOne()
    expect(() => updateItem(document, item.id, { title: ' ' })).toThrow(BacklogInputError)
  })
})

describe('sortItems', () => {
  it('puts open items first, oldest first, then finished ones newest first', () => {
    const base = { kind: 'followup' as const, updatedAt: '2026-01-01T00:00:00.000Z' }
    const items = [
      { ...base, id: 'done-new', title: '已完成新', status: 'done' as const, createdAt: '2026-01-03T00:00:00.000Z', closedAt: '2026-03-03T00:00:00.000Z' },
      { ...base, id: 'open-late', title: '稍后', status: 'open' as const, createdAt: '2026-02-02T00:00:00.000Z' },
      { ...base, id: 'done-old', title: '已完成旧', status: 'dropped' as const, createdAt: '2026-01-02T00:00:00.000Z', closedAt: '2026-02-02T00:00:00.000Z' },
      { ...base, id: 'open-early', title: '最早', status: 'open' as const, createdAt: '2026-01-01T00:00:00.000Z' },
    ]
    expect(sortItems(items).map((item) => item.id)).toEqual(['open-early', 'open-late', 'done-new', 'done-old'])
  })
})

describe('cleanLines', () => {
  it('splits a newline-delimited string and drops blank lines', () => {
    expect(cleanLines('a\r\n\nb\n')).toEqual(['a', 'b'])
  })

  it('keeps at most MAX_LINES lines, each at most MAX_LINE_LENGTH characters', () => {
    const lines = Array.from({ length: MAX_LINES + 3 }, (_unused, index) => `${index}-${'x'.repeat(MAX_LINE_LENGTH + 10)}`)
    const cleaned = cleanLines(lines)
    expect(cleaned).toHaveLength(MAX_LINES)
    expect(cleaned?.[0]).toHaveLength(MAX_LINE_LENGTH)
  })

  it('answers undefined when nothing usable is left', () => {
    expect(cleanLines('')).toBeUndefined()
    expect(cleanLines(undefined)).toBeUndefined()
    expect(cleanLines(['  ', ''])).toBeUndefined()
  })
})

describe('normalizeDocument', () => {
  it('keeps only drawable items and repairs unknown values', () => {
    const document = normalizeDocument({
      version: 99,
      items: [
        { id: 'good', title: '可以画', kind: 'unknown', status: 'weird', createdAt: '2026-01-01T00:00:00.000Z', extra: 'drop me' },
        { id: 'no-title', createdAt: '2026-01-01T00:00:00.000Z' },
        { title: '没有 id', createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'no-time', title: '没有时间' },
        'not an object',
      ],
    })
    expect(document.version).toBe(1)
    expect(document.items).toHaveLength(1)
    expect(document.items[0]?.kind).toBe('followup')
    expect(document.items[0]?.status).toBe('open')
    expect(document.items[0]?.updatedAt).toBe('2026-01-01T00:00:00.000Z')
    expect(document.items[0]).not.toHaveProperty('extra')
  })

  it('answers an empty document for anything that is not one', () => {
    expect(normalizeDocument(undefined)).toEqual(emptyDocument())
    expect(normalizeDocument({ items: 'nope' })).toEqual(emptyDocument())
  })

  it('drops the oldest finished rows once the document is over the cap', () => {
    const base = { kind: 'done' as const, updatedAt: '2026-01-01T00:00:00.000Z' }
    const items = Array.from({ length: MAX_ITEMS + 2 }, (_unused, index) => ({
      ...base,
      id: `item-${index}`,
      title: `条目 ${index}`,
      status: 'done' as const,
      createdAt: '2026-01-01T00:00:00.000Z',
      closedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    }))
    const document = normalizeDocument({ items })
    expect(document.items).toHaveLength(MAX_ITEMS)
    expect(document.items.some((item) => item.id === 'item-0')).toBe(false)
    expect(document.items.some((item) => item.id === `item-${MAX_ITEMS + 1}`)).toBe(true)
  })

  it('never drops an open row to make room', () => {
    const base = { kind: 'followup' as const, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }
    const items = [
      { ...base, id: 'open-one', title: '留着', status: 'open' as const },
      ...Array.from({ length: MAX_ITEMS }, (_unused, index) => ({
        ...base,
        id: `done-${index}`,
        title: `完成 ${index}`,
        status: 'done' as const,
        closedAt: new Date(Date.UTC(2026, 0, 2, 0, 0, index)).toISOString(),
      })),
    ]
    const document = normalizeDocument({ items })
    expect(document.items).toHaveLength(MAX_ITEMS)
    expect(document.items.some((item) => item.id === 'open-one')).toBe(true)
  })
})

describe('the file', () => {
  it('round-trips through writeDocument and readDocument', async () => {
    const { document } = addOne(emptyDocument(), { title: '落盘一次', paths: ['C:\\tmp\\x'] })
    await writeDocument(home, document)
    const loaded = await readDocument(home)
    expect(loaded.items).toHaveLength(1)
    expect(loaded.items[0]?.title).toBe('落盘一次')
    expect(loaded.items[0]?.paths).toEqual(['C:\\tmp\\x'])
  })

  it('reads a missing or malformed file as an empty document', async () => {
    expect((await readDocument(home)).items).toEqual([])
    await writeDocument(home, emptyDocument())
    await writeFile(join(home, STATE_DIR, STATE_FILE), '{ not json', 'utf8')
    expect((await readDocument(home)).items).toEqual([])
  })

  it('writes a human-readable file', async () => {
    const { document } = addOne()
    await writeDocument(home, document)
    const text = await readFile(join(home, STATE_DIR, STATE_FILE), 'utf8')
    expect(text.endsWith('\n')).toBe(true)
    expect(text).toContain('\n  "items": [\n')
  })
})
