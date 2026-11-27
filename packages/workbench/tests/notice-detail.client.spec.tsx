// @vitest-environment jsdom
/**
 * The notification list and the notice detail sheet.
 *
 * Two questions are guarded here, both about the reader rather than the writer:
 * folding must never hide an old notice permanently (three levels that can be
 * opened), and a group must never claim days that belong to another month — a
 * week straddling a month boundary shows up under both, each holding only its
 * own days. The pure grouping is tested directly so a broken fold cannot hide
 * behind the render.
 *
 * @module @free-lzj/dsh-workbench/tests/notice-detail
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkbenchNoticeRecord } from '../src/protocol.ts'
import {
  NoticeGroupList, groupNotices, isUnread, startOfDay, startOfWeek, stateLabel,
} from '../src/client/notice-detail.tsx'
import { zh, type Translate } from '../src/client/locales.ts'

afterEach(cleanup)

/** Translate through the real dictionary, so a missing key fails here too. */
const t: Translate = (key, params) => {
  const template: string = zh[key]
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) => String(params[name] ?? match))
}

/** One stored notice. */
function notice(id: string, at: Date, extra: Partial<WorkbenchNoticeRecord> = {}): WorkbenchNoticeRecord {
  return {
    id,
    title: '通知 ' + id,
    createdAt: at.getTime(),
    delivered: ['inapp'],
    state: 'new',
    ...extra,
  }
}

describe('groupNotices', () => {
  it('puts the newest month first and counts what is under it', () => {
    const groups = groupNotices([
      notice('a', new Date(2026, 4, 3, 9, 0)),
      notice('b', new Date(2026, 4, 3, 20, 0)),
      notice('c', new Date(2026, 5, 1, 8, 0)),
    ])
    expect(groups.map((month) => month.year + '-' + month.month)).toEqual(['2026-6', '2026-5'])
    expect(groups[0]?.count).toBe(1)
    expect(groups[1]?.count).toBe(2)
    // Same day, newest first.
    const may = groups[1]?.weeks[0]?.days[0]
    expect(may?.notices.map((item) => item.id)).toEqual(['b', 'a'])
  })

  it('shows a week that straddles a month under both, each with only its own days', () => {
    // 2026-06-29 is the Monday of the week holding both the 30th and the 1st.
    const groups = groupNotices([
      notice('june', new Date(2026, 5, 30, 12, 0)),
      notice('july', new Date(2026, 6, 1, 12, 0)),
    ])
    expect(groups).toHaveLength(2)
    const july = groups[0]
    const june = groups[1]
    expect(july?.month).toBe(7)
    expect(july?.weeks).toHaveLength(1)
    expect(july?.weeks[0]?.days.map((day) => day.notices.map((item) => item.id))).toEqual([['july']])
    expect(june?.month).toBe(6)
    expect(june?.weeks).toHaveLength(1)
    expect(june?.weeks[0]?.days.map((day) => day.notices.map((item) => item.id))).toEqual([['june']])
    // Both copies describe the same calendar week.
    expect(june?.weeks[0]?.start.getTime()).toBe(july?.weeks[0]?.start.getTime())
  })

  it('folds nothing away: day and week keys are unique inside a month', () => {
    const groups = groupNotices([
      // 2026-05-04 is a Monday, so both days sit in the same week.
      notice('a', new Date(2026, 4, 4, 9, 0)),
      notice('b', new Date(2026, 4, 4, 10, 0)),
      notice('c', new Date(2026, 4, 5, 10, 0)),
    ])
    const month = groups[0]
    expect(month?.weeks).toHaveLength(1)
    expect(month?.weeks[0]?.days.map((day) => day.count)).toEqual([1, 2])
    const keys = new Set<string>()
    for (const week of month?.weeks ?? []) {
      for (const day of week.days) keys.add(day.key)
    }
    expect(keys.size).toBe(2)
  })
})

describe('day and week boundaries', () => {
  it('starts a day at local midnight', () => {
    expect(startOfDay(new Date(2026, 5, 15, 23, 59)).getTime()).toBe(new Date(2026, 5, 15).getTime())
  })

  it('starts a week on Monday', () => {
    // 2026-06-14 is a Sunday: its week began on the 8th, not on the 14th.
    expect(startOfWeek(new Date(2026, 5, 14, 12, 0)).getDate()).toBe(8)
    expect(startOfWeek(new Date(2026, 5, 15, 12, 0)).getDate()).toBe(15)
  })
})

describe('read and handled are different questions', () => {
  it('calls a notice unread until it has a seen mark', () => {
    expect(isUnread(notice('a', new Date(2026, 5, 15)))).toBe(true)
    expect(isUnread(notice('a', new Date(2026, 5, 15), { seenAt: 1 }))).toBe(false)
  })

  it('names every state the record can be in', () => {
    expect(stateLabel('new', t)).toBe(t('noticePending'))
    expect(stateLabel('seen', t)).toBe(t('noticeSnoozed'))
    expect(stateLabel('resolved', t)).toBe(t('noticeDone'))
    expect(stateLabel('dismissed', t)).toBe(t('noticeDismissed'))
  })
})

describe('NoticeGroupList', () => {
  // The 16th is a Tuesday: the 15th (Monday) is "yesterday" **and** in the same
  // week, so the fold measured below is the day fold alone.
  const now = new Date(2026, 5, 16, 12, 0)

  it('says so when there is nothing to show', () => {
    render(<NoticeGroupList t={t} notices={[]} onOpen={() => {}} emptyLabel="没有通知" now={now} />)
    expect(screen.getByText('没有通知')).toBeDefined()
  })

  it('opens only the newest day and unfolds the older one on request', () => {
    const onOpen = vi.fn()
    render(
      <NoticeGroupList
        t={t}
        notices={[
          notice('today', new Date(2026, 5, 16, 10, 0)),
          notice('older', new Date(2026, 5, 15, 10, 0)),
        ]}
        onOpen={onOpen}
        emptyLabel="没有通知"
        now={now}
      />,
    )
    // The newest day is open; the day before it is folded away until asked.
    expect(screen.getByText('通知 today')).toBeDefined()
    expect(screen.queryByText('通知 older')).toBeNull()
    fireEvent.click(screen.getByText(new RegExp('^' + t('noticeDayYesterday'))))
    fireEvent.click(screen.getByText('通知 older'))
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onOpen.mock.calls[0]?.[0]).toMatchObject({ id: 'older' })
  })

  it('marks unread rows and leaves read ones plain', () => {
    render(
      <NoticeGroupList
        t={t}
        notices={[
          notice('fresh', new Date(2026, 5, 16, 10, 0)),
          notice('read', new Date(2026, 5, 16, 9, 0), { seenAt: 1 }),
        ]}
        onOpen={() => {}}
        emptyLabel="没有通知"
        now={now}
      />,
    )
    expect(screen.getAllByLabelText(t('noticeUnread'))).toHaveLength(1)
    expect(screen.getByText('通知 read')).toBeDefined()
  })
})
