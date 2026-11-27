// @vitest-environment jsdom
/**
 * The panel, clicked through: add one, finish one, look at what is finished,
 * copy a path. Every case is a click a person makes in this page, checked on the
 * text it produces rather than on the component's internals.
 *
 * The panel reads a process-wide source, so this file drives one session: a
 * second `render` would share the first one's snapshot and assert the wrong
 * document.
 *
 * @module @free-lzj/dsh-backlog/tests/panel
 */

import { createElement } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { BacklogDocument } from '../src/protocol.ts'
import { ITEM_PATH, MUTATION_HEADER } from '../src/protocol.ts'
import { zh } from '../src/client/locales.ts'
import { BacklogPanel, type BacklogPanelProps } from '../src/client/BacklogPanel.tsx'

/** The panel's `t`, with the real strings so the assertions read like the page. */
const t = ((key: keyof typeof zh) => zh[key]) as BacklogPanelProps['t']

/** One item with the fields a row draws. */
function item(overrides: Partial<BacklogDocument['items'][number]> = {}): BacklogDocument['items'][number] {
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

describe('BacklogPanel', () => {
  it('works one backlog through a session', async () => {
    let document: BacklogDocument = {
      version: 1,
      items: [
        item({ paths: ['C:\\tmp\\a'], acceptance: '目录为空' }),
        item({ id: 'item-2', title: '已经做完的', status: 'done', closedAt: '2026-03-02T00:00:00.000Z', closedBy: 'user' }),
      ],
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url !== ITEM_PATH) return json(document)
      const command = JSON.parse(String(init?.body)) as { op: string; id?: string; title?: string }
      if (command.op === 'add') {
        document = { version: 1, items: [item({ id: 'item-3', title: command.title ?? '' }), ...document.items] }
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

    // 打开的这一条在列表里，标签、验收、路径都按行画出来。
    expect(await screen.findByText('删除临时目录')).toBeTruthy()
    // 下拉选项里也有这个词，行的标签是 span。
    expect(screen.getByText('该清理', { selector: 'span' })).toBeTruthy()
    expect(screen.getByText('目录为空')).toBeTruthy()
    expect(screen.getByText('1 条未完成')).toBeTruthy()

    // 添加一条：POST 出去，输入框清空，新的一条出现在列表顶上。
    const title = screen.getByPlaceholderText('加一条：要做什么，怎么算做完')
    fireEvent.change(title, { target: { value: '再看一眼日志' } })
    fireEvent.click(screen.getByText('加入'))
    expect(await screen.findByText('再看一眼日志')).toBeTruthy()
    const post = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    expect(post).toBeDefined()
    expect((post?.[1] as RequestInit).headers).toMatchObject({ [MUTATION_HEADER]: '1' })
    expect((title as HTMLTextAreaElement).value).toBe('')

    // 勾掉一条：发 close，行变成已完成样式。
    fireEvent.click(screen.getAllByLabelText('完成')[0] as HTMLElement)
    await waitFor(() => {
      const calls = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
      expect(JSON.parse(String((calls.at(-1)?.[1] as RequestInit).body))).toMatchObject({ op: 'close', outcome: 'done' })
    })

    // 复制路径：只写剪贴板，不执行任何命令。这一条还没完成，所以要在「未完成」页里点。
    fireEvent.click(screen.getByTitle('C:\\tmp\\a'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('C:\\tmp\\a'))

    // 切到「已完成」：看到完成时间与来源，重开按钮在。
    fireEvent.click(screen.getByText('已完成'))
    expect(await screen.findByText('已经做完的')).toBeTruthy()
    expect(screen.getAllByText(/完成于 2026-03-0/).length).toBeGreaterThan(0)
    expect(screen.getAllByText('重开').length).toBeGreaterThan(0)
  })
})
