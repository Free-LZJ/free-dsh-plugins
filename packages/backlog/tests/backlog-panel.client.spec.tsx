// @vitest-environment jsdom
/**
 * The panel, clicked through as a person would: scan the cards, open one, copy a
 * path, hand an item back to its session, finish one, and look at what is
 * finished. Every case asserts on the text the page shows rather than on the
 * component's internals.
 *
 * The panel reads a process-wide source, so this file drives one session: a
 * second `render` would share the first one's snapshot and assert the wrong
 * document. The "source unknown" card is therefore part of the same document.
 *
 * @module @free-lzj/dsh-backlog/tests/panel
 */

import { createElement } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { BacklogDocument, BacklogItem } from '../src/protocol.ts'
import { DISPATCH_PATH, ITEM_PATH, MUTATION_HEADER, STATE_PATH } from '../src/protocol.ts'
import { zh } from '../src/client/locales.ts'
import { BacklogPanel, type BacklogPanelProps } from '../src/client/BacklogPanel.tsx'

/** The panel's `t`, with the real strings so the assertions read like the page. */
const t = ((key: keyof typeof zh, params?: Record<string, unknown>) =>
  String(zh[key]).replace(/\{(\w+)\}/g, (_match, name: string) => String(params?.[name] ?? ''))) as BacklogPanelProps['t']

/** One item with the fields a card draws. */
function item(overrides: Partial<BacklogItem> = {}): BacklogItem {
  return {
    id: 'item-1',
    title: '删除临时目录',
    kind: 'cleanup',
    status: 'open',
    createdAt: '2026-03-01T10:00:00.000Z',
    updatedAt: '2026-03-01T10:00:00.000Z',
    ...overrides,
  }
}

/** A JSON response. */
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/** The card element of the item with this title. */
function cardOf(title: string): HTMLElement {
  const card = screen.getByText(title).closest('li')
  if (card === null) throw new Error(`no card for ${title}`)
  return card
}

describe('BacklogPanel', () => {
  it('works one backlog through a session', async () => {
    let document: BacklogDocument = {
      version: 1,
      items: [
        item({
          detail: '这里有个临时目录，只有人能删',
          acceptance: '目录为空',
          paths: ['C:\\tmp\\a'],
          commands: ['rmdir C:\\tmp\\a'],
          origin: { source: 'tool', sessionId: 'sess-1' },
        }),
        item({ id: 'item-2', title: '没有来源的', kind: 'fix' }),
        item({ id: 'item-3', title: '已经做完的', kind: 'verify', status: 'done', closedAt: '2026-03-02T00:00:00.000Z', closedBy: 'user' }),
      ],
    }
    // 来源会话是读活的服务：这里只描述 title 与是否在跑。
    const sessions = [{ sessionId: 'sess-1', title: '重做遗留项台账的样式', running: true }]
    let dispatched: { id?: string; message?: string } | undefined
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === STATE_PATH) return json({ ...document, sessions })
      if (url === DISPATCH_PATH) {
        dispatched = JSON.parse(String(init?.body)) as { id?: string; message?: string }
        return json({ ok: true, sessionId: 'sess-1' })
      }
      const command = JSON.parse(String(init?.body)) as { op: string; id?: string; title?: string }
      if (command.op === 'add') {
        document = {
          version: 1,
          items: [item({ id: 'item-9', title: command.title ?? '', origin: { source: 'panel' } }), ...document.items],
        }
      }
      if (command.op === 'close') {
        document = {
          version: 1,
          items: document.items.map((entry) =>
            entry.id === command.id
              ? { ...entry, status: 'done' as const, closedAt: '2026-03-03T00:00:00.000Z', closedBy: 'user' as const }
              : entry,
          ),
        }
      }
      return json({ document })
    })
    vi.stubGlobal('fetch', fetchMock)
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

    render(createElement(BacklogPanel, { t } as BacklogPanelProps))

    // 卡片：标题、类型标签、来源会话、等待天数，以及台账的计数。
    expect(await screen.findByText('删除临时目录')).toBeTruthy()
    expect(screen.getByText('该清理', { selector: 'span' })).toBeTruthy()
    expect(screen.getByText('2 条未完成')).toBeTruthy()
    expect(screen.getByText('来源 · 重做遗留项台账的样式')).toBeTruthy()
    expect(screen.getByText('正在跑')).toBeTruthy()
    expect(screen.getByText('来源未知')).toBeTruthy()
    expect(screen.getAllByText(/已等 \d+ 天/).length).toBeGreaterThan(0)

    // 没有来源会话的那张卡：两个要会话的按钮都不可用。
    expect((within(cardOf('没有来源的')).getByRole('button', { name: '启动处理' }) as HTMLButtonElement).disabled).toBe(true)
    expect((within(cardOf('没有来源的')).getByRole('button', { name: '打开会话' }) as HTMLButtonElement).disabled).toBe(true)

    // 点卡片：弹窗里是这条的全部细节；路径点一下就复制。
    fireEvent.click(screen.getByText('删除临时目录'))
    expect(await screen.findByText('这里有个临时目录，只有人能删')).toBeTruthy()
    expect(screen.getByText('目录为空')).toBeTruthy()
    // 路径一行、点一下就复制；命令折叠成一行计数，短命令默认展开，旁边是复制按钮。
    fireEvent.click(screen.getByTitle('C:\\tmp\\a'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('C:\\tmp\\a'))
    expect(screen.getByText('命令 · 1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '复制' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('rmdir C:\\tmp\\a'))
    fireEvent.click(screen.getByText('关闭'))
    await waitFor(() => expect(screen.queryByText('这里有个临时目录，只有人能删')).toBeNull())

    // 启动处理：预填一条消息，改完投递到来源会话，然后提示已投递。
    fireEvent.click(within(cardOf('删除临时目录')).getByRole('button', { name: '启动处理' }))
    // 弹窗自身也带同名 aria-label，输入框要按标签找出来而不是直接取一个。
    const drafts = await screen.findAllByLabelText('交回来源会话')
    const draft = drafts.find((entry) => entry.tagName === 'TEXTAREA') as HTMLTextAreaElement
    expect(draft.value).toContain('处理遗留项 #item-1：删除临时目录')
    expect(draft.value).toContain('验收：目录为空')
    fireEvent.change(draft, { target: { value: '请把那个临时目录删掉' } })
    fireEvent.click(screen.getByText('投递'))
    await waitFor(() => expect(dispatched).toEqual({ id: 'item-1', message: '请把那个临时目录删掉' }))
    expect(await screen.findByText('已投递到来源会话')).toBeTruthy()
    const post = fetchMock.mock.calls.find(([input]) => String(input) === DISPATCH_PATH)
    expect((post?.[1] as RequestInit).headers).toMatchObject({ [MUTATION_HEADER]: '1' })

    // 添加一条：POST 出去，输入框清空，新的一条出现在列表顶上。
    const title = screen.getByPlaceholderText('加一条：要做什么，怎么算做完')
    fireEvent.change(title, { target: { value: '再看一眼日志' } })
    fireEvent.click(screen.getByText('加入'))
    expect(await screen.findByText('再看一眼日志')).toBeTruthy()
    expect((title as HTMLTextAreaElement).value).toBe('')

    // 完成一条：发 close，这一条离开「未完成」。
    fireEvent.click(within(cardOf('删除临时目录')).getByRole('button', { name: '完成' }))
    await waitFor(() => {
      const calls = fetchMock.mock.calls.filter(([input]) => String(input) === ITEM_PATH)
      expect(JSON.parse(String((calls.at(-1)?.[1] as RequestInit).body))).toMatchObject({ op: 'close', outcome: 'done' })
    })
    await waitFor(() => expect(screen.queryByText('删除临时目录')).toBeNull())

    // 切到「已完成」：看到完成时间与重开按钮。
    fireEvent.click(screen.getByText('已完成'))
    expect(await screen.findByText('已经做完的')).toBeTruthy()
    expect(screen.getAllByText(/完成于 2026-03-0/).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: '重开' }).length).toBeGreaterThan(0)
  })
})
