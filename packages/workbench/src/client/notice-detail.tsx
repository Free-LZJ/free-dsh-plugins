/**
 * 一条通知的详情，和按「月 / 周 / 日」分好的那张列表。
 *
 * 两件事住在同一个模块里，因为它们是同一个问题的两半：列表回答「最近发生了哪些事」，
 * 详情回答「这一件到底是什么、我该拿它怎么办」。列表只给一行摘要，点开才给全部交代——
 * 一条通知的意义在于**把它处理掉**，而不只是看完它。
 *
 * 分组是三级而不是一级：「昨天」在一周之内，一周在一个月之内，三级正好对上人回想
 * 「什么时候」的方式；再往下的层级就变成日历了，没人会在通知面板里翻日历。
 *
 * @module @free-lzj/dsh-workbench/client/notice-detail
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Button, DisclosureRow, IconChevronDownOutlineRegular, Modal, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkbenchNoticeRecord, NoticeState } from '../protocol.ts'
import { kindLabel, sourceLabel, type Translate } from './locales.ts'
import { CLS } from './styles.ts'

/** 一天的起点，本地时区。 */
export function startOfDay(at: Date): Date {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate())
}

/**
 * 这一周周一的起点。
 *
 * 周一为一周的第一天，与中文里「本周」的说法一致；用周日会在周报里把周末拆到两头。
 * @param at - 任意时刻。
 * @returns 所在周的周一零点。
 */
export function startOfWeek(at: Date): Date {
  const day = startOfDay(at)
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() - ((day.getDay() + 6) % 7))
}

/** 一天之内的一格。 */
export interface NoticeDayGroup {
  readonly key: string
  readonly at: Date
  readonly notices: readonly WorkbenchNoticeRecord[]
  readonly count: number
}

/** 一周之内的一格。 */
export interface NoticeWeekGroup {
  readonly key: string
  readonly start: Date
  readonly year: number
  readonly month: number
  readonly days: readonly NoticeDayGroup[]
  readonly count: number
}

/** 一个月之内的一格。 */
export interface NoticeMonthGroup {
  readonly key: string
  readonly year: number
  readonly month: number
  readonly weeks: readonly NoticeWeekGroup[]
  readonly count: number
}

interface DayBucket { readonly at: Date; readonly notices: WorkbenchNoticeRecord[] }
interface WeekBucket { readonly start: Date; readonly days: Map<string, DayBucket> }
interface MonthBucket { readonly year: number; readonly month: number; readonly weeks: Map<string, WeekBucket> }

/**
 * 把通知按「月 > 周 > 日」折成三级。
 *
 * 时间新的在前：同一屏里最新的事应该在最上面，否则每来一条通知都要往下翻。
 * 一周跨月时它会在两个月的分组里各露一次，每一次只放属于那个月的那些天——把十月末的
 * 三天挂到十一月下面是更糟的谎。
 * @param notices - 要分组的一批通知。
 * @returns 月分组，按时间倒序。
 */
export function groupNotices(notices: readonly WorkbenchNoticeRecord[]): readonly NoticeMonthGroup[] {
  const sorted = [...notices].sort((left, right) => right.createdAt - left.createdAt)
  const months = new Map<string, MonthBucket>()
  for (const notice of sorted) {
    const day = startOfDay(new Date(notice.createdAt))
    const week = startOfWeek(day)
    const monthKey = day.getFullYear() + '-' + day.getMonth()
    const monthBucket = months.get(monthKey) ?? { year: day.getFullYear(), month: day.getMonth() + 1, weeks: new Map<string, WeekBucket>() }
    months.set(monthKey, monthBucket)
    const weekKey = monthKey + '-' + week.getTime()
    const weekBucket = monthBucket.weeks.get(weekKey) ?? { start: week, days: new Map<string, DayBucket>() }
    monthBucket.weeks.set(weekKey, weekBucket)
    const dayKey = weekKey + '-' + day.getTime()
    const dayBucket = weekBucket.days.get(dayKey) ?? { at: day, notices: [] }
    weekBucket.days.set(dayKey, dayBucket)
    dayBucket.notices.push(notice)
  }
  return [...months.entries()].map(([monthKey, bucket]) => {
    const weeks = [...bucket.weeks.entries()].map(([weekKey, week]) => {
      const days = [...week.days.entries()].map(([dayKey, day]) => ({
        key: dayKey,
        at: day.at,
        notices: day.notices,
        count: day.notices.length,
      }))
      return {
        key: weekKey,
        start: week.start,
        year: bucket.year,
        month: bucket.month,
        days,
        count: days.reduce((sum, day) => sum + day.count, 0),
      }
    })
    return {
      key: monthKey,
      year: bucket.year,
      month: bucket.month,
      weeks,
      count: weeks.reduce((sum, week) => sum + week.count, 0),
    }
  })
}

/**
 * 这一组默认展开的键。
 *
 * 默认只展开最新的一月、那一周、那一天：其余收起来，列表才是「最近发生了什么」，而不
 * 是一堵墙。
 * @param groups - 分好的组。
 * @returns 展开键的集合。
 */
function defaultOpenKeys(groups: readonly NoticeMonthGroup[]): ReadonlySet<string> {
  const keys = new Set<string>()
  const month = groups[0]
  if (month === undefined) return keys
  keys.add(month.key)
  const week = month.weeks[0]
  if (week === undefined) return keys
  keys.add(week.key)
  const day = week.days[0]
  if (day !== undefined) keys.add(day.key)
  return keys
}

/**
 * 一条通知某天的说法。
 * @param at - 那一天。
 * @param now - 现在的时刻，用来判断「今天 / 昨天」。
 * @param t - 翻译座。
 * @returns 今天、昨天，或者一个日期。
 */
function dayLabel(at: Date, now: Date, t: Translate): string {
  const days = Math.round((startOfDay(now).getTime() - at.getTime()) / 86_400_000)
  if (days === 0) return t('noticeDayToday')
  if (days === 1) return t('noticeDayYesterday')
  return t('noticeDate', { month: at.getMonth() + 1, day: at.getDate() })
}

/**
 * 一周的说法，跨月时按这一周在这个月里的那段说。
 * @param week - 这一周。
 * @param t - 翻译座。
 * @returns 一个日期区间。
 */
function weekLabel(week: NoticeWeekGroup, t: Translate): string {
  const monthStart = new Date(week.year, week.month - 1, 1)
  const monthEnd = new Date(week.year, week.month, 1)
  const from = week.start < monthStart ? monthStart : week.start
  const weekEnd = new Date(week.start.getFullYear(), week.start.getMonth(), week.start.getDate() + 7)
  const last = weekEnd > monthEnd ? new Date(monthEnd.getTime() - 86_400_000) : new Date(weekEnd.getTime() - 86_400_000)
  return t('noticeWeekRange', {
    from: t('noticeDate', { month: from.getMonth() + 1, day: from.getDate() }),
    to: t('noticeDate', { month: last.getMonth() + 1, day: last.getDate() }),
  })
}

/** 未读：seenAt 还没有值。 */
export function isUnread(notice: WorkbenchNoticeRecord): boolean {
  return notice.seenAt === undefined
}

/**
 * 一条通知处理到哪一步的说法。
 * @param state - 记录里的状态。
 * @param t - 翻译座。
 * @returns 已处理 / 已忽略 / 已稍后提醒 / 待处理。
 */
export function stateLabel(state: NoticeState, t: Translate): string {
  if (state === 'resolved') return t('noticeDone')
  if (state === 'dismissed') return t('noticeDismissed')
  if (state === 'seen') return t('noticeSnoozed')
  return t('noticePending')
}

/** 一种状态的颜色。 */
function stateTone(state: NoticeState): 'success' | 'warning' | 'quiet' | 'outline' {
  if (state === 'resolved') return 'success'
  if (state === 'dismissed') return 'outline'
  if (state === 'seen') return 'quiet'
  return 'warning'
}

/** 列表里的一行：一行摘要，点开给全部。 */
function NoticeRow(props: {
  readonly t: Translate
  readonly notice: WorkbenchNoticeRecord
  readonly onOpen: (notice: WorkbenchNoticeRecord) => void
}): ReactNode {
  const { notice, t } = props
  const unread = isUnread(notice)
  return (
    <li>
      <button
        type="button"
        className={CLS.noticeRow + (unread ? ' ' + CLS.noticeRowUnread : '')}
        onClick={() => { props.onOpen(notice) }}
      >
        <span className={CLS.noticeRowHead}>
          {unread && <span className={CLS.noticeUnreadDot} aria-label={t('noticeUnread')} />}
          <span className={CLS.noticeTitle}>{notice.title}</span>
          <span className={CLS.noticeTime}>{new Date(notice.createdAt).toLocaleTimeString()}</span>
        </span>
        {notice.body !== undefined && <span className={CLS.noticeBody}>{notice.body}</span>}
        <span className={CLS.noticeRowMeta}>
          {notice.source !== undefined && <Tag tone="outline">{sourceLabel(notice.source, t)}</Tag>}
          {notice.kind !== undefined && <Tag tone="info">{kindLabel(notice.kind, t)}</Tag>}
          {notice.state !== 'new' && <Tag tone={stateTone(notice.state)}>{stateLabel(notice.state, t)}</Tag>}
          {notice.detail !== undefined && <Tag tone="quiet">{t('noticeHasDetail')}</Tag>}
        </span>
      </button>
    </li>
  )
}

/** 一张按「月 / 周 / 日」分好、可逐级展开的通知列表。 */
export interface NoticeGroupListProps {
  readonly t: Translate
  readonly notices: readonly WorkbenchNoticeRecord[]
  readonly onOpen: (notice: WorkbenchNoticeRecord) => void
  /** 一条都没有时说的话。 */
  readonly emptyLabel: string
  /** 「现在」由调用方给，测试才不必等系统时钟。 */
  readonly now?: Date
}

/**
 * 三级可展开的通知列表。
 * @param props - 这一块的整体 props。
 * @returns 列表，或者一句「没有通知」。
 */
export function NoticeGroupList(props: NoticeGroupListProps): ReactNode {
  const now = props.now ?? new Date()
  const groups = useMemo(() => groupNotices(props.notices), [props.notices])
  const [openKeys, setOpenKeys] = useState<ReadonlySet<string>>(() => defaultOpenKeys(groups))
  const toggle = (key: string): void => {
    setOpenKeys((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  if (groups.length === 0) return <p className={CLS.empty}>{props.emptyLabel}</p>
  return (
    <div className={CLS.noticeGroups}>
      {groups.map((month) => (
        <section key={month.key}>
          <DisclosureRow
            icon={<IconChevronDownOutlineRegular />}
            title={props.t('noticeMonthLabel', { year: month.year, month: month.month }) + ' · ' + month.count}
            open={openKeys.has(month.key)}
            expandable
            expandOnRowClick
            onToggle={() => { toggle(month.key) }}
          />
          {openKeys.has(month.key) && (
            <div className={CLS.noticeGroupNested}>
              {month.weeks.map((week) => (
                <section key={week.key}>
                  <DisclosureRow
                    icon={<IconChevronDownOutlineRegular />}
                    title={weekLabel(week, props.t) + ' · ' + week.count}
                    open={openKeys.has(week.key)}
                    expandable
                    expandOnRowClick
                    onToggle={() => { toggle(week.key) }}
                  />
                  {openKeys.has(week.key) && (
                    <div className={CLS.noticeGroupNested}>
                      {week.days.map((day) => (
                        <section key={day.key}>
                          <DisclosureRow
                            icon={<IconChevronDownOutlineRegular />}
                            title={dayLabel(day.at, now, props.t) + ' · ' + day.count}
                            open={openKeys.has(day.key)}
                            expandable
                            expandOnRowClick
                            onToggle={() => { toggle(day.key) }}
                          />
                          {openKeys.has(day.key) && (
                            <ul className={CLS.noticeDayList}>
                              {day.notices.map((notice) => (
                                <NoticeRow key={notice.id} t={props.t} notice={notice} onOpen={props.onOpen} />
                              ))}
                            </ul>
                          )}
                        </section>
                      ))}
                    </div>
                  )}
                </section>
              ))}
            </div>
          )}
        </section>
      ))}
    </div>
  )
}

/** 详情弹层要读和要调的东西。 */
export interface NoticeDetailProps {
  readonly t: Translate
  readonly notice: WorkbenchNoticeRecord
  readonly onClose: () => void
  /** 跳到这条通知说的是哪件事：会话、看板任务，或外链。 */
  readonly onOpenSource: (notice: WorkbenchNoticeRecord) => { readonly ok: boolean; readonly message?: string }
  readonly actOnItem: (id: string, actionId: string) => Promise<{ readonly ok: boolean; readonly message?: string }>
  readonly dismissItem: (id: string) => Promise<{ readonly ok: boolean; readonly message?: string }>
  /** 打开详情就算读过了：列表上的未读点该跟着灭。 */
  readonly onMarkSeen: (id: string) => void
}

/**
 * 一条通知的详情。
 *
 * 交代按「发生了什么 → 什么时候 → 我能做什么」排：一条通知看完还不知道该干嘛，说明它
 * 缺的不是长度，是这三段里的某一段。
 * @param props - 这一块的整体 props。
 * @returns 弹层。
 */
export function NoticeDetail(props: NoticeDetailProps): ReactNode {
  const { notice, t } = props
  const [failure, setFailure] = useState('')
  const unread = isUnread(notice)
  // 一条通知只报一次已读：调用方每次渲染都会给出新的回调身份，只看依赖数组会把同
  // 一条通知报上好几遍。
  const told = useRef<string | null>(null)
  useEffect(() => {
    if (!unread || told.current === notice.id) return
    told.current = notice.id
    props.onMarkSeen(notice.id)
  }, [notice.id, unread, props.onMarkSeen])
  /**
   * 跑一次点击，失败就说出来、弹层不关。
   * @param work - the Host's answer.
   * @param closeOnSuccess - 成功后是否收起弹层。
   */
  const run = (work: Promise<{ ok: boolean; message?: string }>, closeOnSuccess: boolean): void => {
    setFailure('')
    void work.then((result) => {
      if (result.ok) {
        if (closeOnSuccess) props.onClose()
        return
      }
      setFailure(result.message ?? t('noticeFailed'))
    })
  }
  const target = notice.sessionId !== undefined || notice.task !== undefined || notice.link !== undefined
  const openSource = (): void => {
    setFailure('')
    const answer = props.onOpenSource(notice)
    if (answer.ok) props.onClose()
    else setFailure(answer.message ?? t('noticeFailed'))
  }
  return (
    <Modal
      open
      onClose={props.onClose}
      title={t('noticeDetailTitle')}
      closeLabel={t('noticeDetailClose')}
      className={CLS.noticeDetailModal}
      contentClassName={CLS.noticeDetailContent}
    >
      <div className={CLS.detail}>
        <header className={CLS.detailHead}>
          <h3 className={CLS.detailTitle}>{notice.title}</h3>
          <div className={CLS.detailMeta}>
            {notice.source !== undefined && <Tag tone="outline">{sourceLabel(notice.source, t)}</Tag>}
            {notice.kind !== undefined && <Tag tone="info">{kindLabel(notice.kind, t)}</Tag>}
            <Tag tone={stateTone(notice.state)}>{stateLabel(notice.state, t)}</Tag>
            <Tag tone={unread ? 'warning' : 'quiet'}>{unread ? t('noticeUnread') : t('noticeRead')}</Tag>
          </div>
          <span className={CLS.noticeTime}>{new Date(notice.createdAt).toLocaleString()}</span>
        </header>
        {notice.detail !== undefined || notice.body !== undefined ? (
          <section>
            <h4 className={CLS.detailSection}>{t('noticeDetailSectionWhat')}</h4>
            {notice.body !== undefined && <p className={CLS.noticeBody}>{notice.body}</p>}
            <p className={CLS.noticeDetailText}>{notice.detail ?? notice.body}</p>
          </section>
        ) : (
          <p className={CLS.noticeDetailText}>{t('noticeDetailNoDetail')}</p>
        )}
        {notice.link !== undefined && (
          <section>
            <h4 className={CLS.detailSection}>{t('noticeDetailSectionLink')}</h4>
            <button
              type="button"
              className={CLS.noticeDetailLink}
              onClick={() => { window.open(notice.link as string, '_blank', 'noreferrer') }}
            >
              {notice.link}
            </button>
          </section>
        )}
        <section>
          <h4 className={CLS.detailSection}>{t('noticeDetailSectionActions')}</h4>
          <div className={CLS.detailActions}>
            {target && (
              <Button size="sm" variant="outline" onClick={openSource}>{t('jumpToSource')}</Button>
            )}
            {(notice.actions ?? []).map((action) => (
              <Button
                key={action.id}
                size="sm"
                onClick={() => { run(props.actOnItem(notice.id, action.id), true) }}
              >
                {action.label}
              </Button>
            ))}
            {unread && (
              <Button size="sm" variant="ghost" onClick={() => { props.onMarkSeen(notice.id) }}>
                {t('noticeMarkSeen')}
              </Button>
            )}
            {notice.state !== 'dismissed' && (
              <Button size="sm" variant="ghost" onClick={() => { run(props.dismissItem(notice.id), true) }}>
                {t('noticeDismiss')}
              </Button>
            )}
          </div>
          {(notice.actions ?? []).length === 0 && !target && (
            <p className={CLS.detailNote}>{t('noticeNothingToDo')}</p>
          )}
        </section>
        {failure !== '' && <p className={CLS.noticeFailure} role="status">{failure}</p>}
        <div className={CLS.noticeDetailFoot}>
          <Button size="sm" variant="ghost" onClick={props.onClose}>{t('noticeDetailClose')}</Button>
        </div>
      </div>
    </Modal>
  )
}
