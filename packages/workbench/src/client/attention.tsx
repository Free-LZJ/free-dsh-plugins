/**
 * 注意力队列：工作台首页的第一块，也是这个页面存在的理由。
 *
 * 首页原先只列「有哪些插件」——那是手段不是目的。一个人面对一群替他干活的 agent，
 * 真正要回答的问题是**「现在需要我决定什么」**，所以这一块排在最上面，插件目录降到
 * 它下面。
 *
 * 三件事刻意分开：待处理的排前面，已处理/已忽略的折叠在后面。否则「我处理完了吗」
 * 要靠数一遍才知道。
 *
 * @module @free-dshzlj/dsh-workbench/client/attention
 */

import { useState, type ReactNode } from 'react'
import { Button, DisclosureRow, IconChevronDownOutlineRegular, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkbenchLogEntry, WorkbenchNoticeRecord, RunningSession } from '../protocol.ts'
import type { Translate } from './locales.ts'
import { sourceLabel } from './locales.ts'
import { sessionLabel } from './session-label.ts'
import { NoticeDetail, isUnread } from './notice-detail.tsx'
import { CLS } from './styles.ts'

/** 这一块要读和要调的东西。 */
export interface AttentionProps {
  readonly t: Translate
  readonly notices: readonly WorkbenchNoticeRecord[]
  /** 正在跑的会话，由 Host 定期刷新。 */
  readonly running: () => readonly RunningSession[]
  /** 自动化自己做过的事，最新在前。 */
  readonly log: () => readonly WorkbenchLogEntry[]
  readonly actOnItem: (id: string, actionId: string) => Promise<{ ok: boolean; message?: string }>
  readonly dismissItem: (id: string) => Promise<{ ok: boolean; message?: string }>

  /** 跳到这条通知说的是哪件事。 */
  readonly openNotice?: (notice: WorkbenchNoticeRecord) => { readonly ok: boolean; readonly message?: string }
  readonly markSeen?: (id: string) => void
  readonly markAllSeen?: () => void
}

/** 条目是否还在等人。 */
function isWaiting(notice: WorkbenchNoticeRecord): boolean {
  return notice.state === 'new' && (notice.snoozedUntil === undefined || notice.snoozedUntil <= Date.now())
}

/**
 * 在新标签里打开一个地址。
 *
 * `noreferrer` 不是可选项：地址来自邮件，它没有理由从 DSH 的页面拿到 referrer。
 * @param url - 要打开的地址。
 */
function open(url: string): void {
  window.open(url, '_blank', 'noreferrer')
}

/**
 * 一条要人处理的事。
 *
 * 动作失败时把原因留在这条旁边、条目**不消失**：把失败吞掉等于告诉用户「处理了」，
 * 而事情还在。与通知面板里的失败处理是同一套做法。
 * @param props - 这一块的整体 props。
 * @param notice - 这一条。
 * @returns the row.
 */
function WaitingRow(props: AttentionProps & {
  readonly notice: WorkbenchNoticeRecord
  readonly onOpen: (notice: WorkbenchNoticeRecord) => void
}): ReactNode {
  const { notice, t } = props
  const link = notice.link
  /** 上一次点击没生效的原因；空串表示没有。 */
  const [failure, setFailure] = useState('')
  /**
   * 跑一次点击，失败就说出来。
   * @param work - the Host's answer.
   */
  const run = (work: Promise<{ ok: boolean; message?: string }>): void => {
    setFailure('')
    void work.then((result) => {
      if (!result.ok) setFailure(result.message ?? t('noticeFailed'))
    })
  }
  return (
    <li className={CLS.attentionItem}>
      {/* 点标题是为了看清它到底在说什么：摘要一行，详情里才有全部交代。 */}
      <button type="button" className={CLS.attentionMainButton} onClick={() => { props.onOpen(notice) }}>
        <span className={CLS.attentionTitle}>{notice.title}</span>
        {notice.body !== undefined && <span className={CLS.attentionBody}>{notice.body}</span>}
        <span className={CLS.attentionMeta}>
          {isUnread(notice) && <span className={CLS.noticeUnreadDot} aria-label={t('noticeUnread')} />}
          {notice.source !== undefined && <Tag tone="outline">{sourceLabel(notice.source, t)}</Tag>}
          <span className={CLS.noticeTime}>{new Date(notice.createdAt).toLocaleTimeString()}</span>
        </span>
      </button>
      <div className={CLS.attentionActions}>
        {link !== undefined && (
          <Button size="sm" variant="outline" onClick={() => { open(link) }}>
            {t('noticeOpen')}
          </Button>
        )}
        {(notice.actions ?? []).map((action) => (
          <Button key={action.id} size="sm" onClick={() => { run(props.actOnItem(notice.id, action.id)) }}>
            {action.label}
          </Button>
        ))}
        <Button variant="ghost" size="sm" onClick={() => { run(props.dismissItem(notice.id)) }}>
          {t('noticeDismiss')}
        </Button>
        {failure !== '' && <p className={CLS.attentionFailure} role="status">{failure}</p>}
      </div>
    </li>
  )
}

/**
 * 注意力队列。
 * @param props - 这一块的整体 props。
 * @returns the section.
 */
export function AttentionQueue(props: AttentionProps): ReactNode {
  const waiting = props.notices.filter(isWaiting)
  const settledAll = props.notices.filter(notice => !isWaiting(notice))
  const settled = settledAll.slice(0, 5)
  const running = props.running()
  /**
   * 归档是否展开。
   *
   * 默认关着：忽略/处理完的条目该**离开视线**，而不是留在原地被标成灰色——标灰只
   * 是把「处理完了吗」这个问题挪个位置问。需要回看时再展开。
   */
  const [archiveOpen, setArchiveOpen] = useState(false)
  /** 正在看详情的那一条；null 表示没有弹层。 */
  const [detail, setDetail] = useState<WorkbenchNoticeRecord | null>(null)
  /** 未读条数：它和「待处理」不是一回事，一个说看没看过，一个说处理完没有。 */
  const unread = props.notices.filter(isUnread).length
  /** 打开一条通知的详情。 @param notice - 被点开的那一条。 */
  const openDetail = (notice: WorkbenchNoticeRecord): void => { setDetail(notice) }
  return (
    <section className={CLS.attention} aria-label={props.t('attentionTitle')}>
      <div className={CLS.attentionHead}>
        <h2 className={CLS.attentionHeading}>{props.t('attentionTitle')}</h2>
        {waiting.length === 0
          ? <span className={CLS.viewMeta}>{props.t('attentionClear')}</span>
          : (
            <span title={props.t('attentionItemsOnly')}>
              <Tag tone="info">{props.t('attentionCount', { count: waiting.length })}</Tag>
            </span>
          )}
      </div>
      {/* 口径写在界面上：这里只数工作台条目，会话层面的「等你回答」不在其中。 */}
      <div className={CLS.attentionMetaRow}>
        <span className={CLS.viewMeta}>{props.t('attentionItemsOnly')}</span>
        {unread > 0 && (
          <span className={CLS.viewMeta}>
            {props.t('noticeUnreadCount', { count: unread })}
            {props.markAllSeen !== undefined && (
              <Button variant="ghost" size="sm" onClick={props.markAllSeen}>
                {props.t('noticeMarkAllSeen')}
              </Button>
            )}
          </span>
        )}
      </div>
      {/*
        「它现在在替我干什么」和「它要我干什么」并列：一个替你干活的系统如果不可见，
        人就不敢放手。这一块只列标题与目录，不做会话浏览——那是另一个屏。
      */}
      {running.length > 0 && (
        <div className={CLS.running}>
          <span className={CLS.runningLabel}>{props.t('runningCount', { count: running.length })}</span>
          <ul className={CLS.runningList}>
            {running.slice(0, 5).map(session => (
              <li key={session.sessionId} className={CLS.runningItem}>
                <span className={CLS.attentionTitle}>{sessionLabel(session, props.t)}</span>
                {session.cwd !== undefined && <span className={CLS.attentionBody}>{session.cwd}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {waiting.length === 0
        ? <p className={CLS.empty}>{props.t('attentionEmpty')}</p>
        : (
          <ul className={CLS.attentionList}>
            {waiting.map(notice => <WaitingRow key={notice.id} {...props} notice={notice} onOpen={openDetail} />)}
          </ul>
        )}
      {settled.length > 0 && (
        <div className={CLS.attentionArchive}>
          <DisclosureRow
            icon={<IconChevronDownOutlineRegular />}
            title={`${props.t('attentionArchive')} · ${settledAll.length}`}
            open={archiveOpen}
            expandable
            expandOnRowClick
            onToggle={() => { setArchiveOpen(value => !value) }}
          />
          {archiveOpen && (
            <ul className={CLS.attentionList}>
              {settled.map(notice => (
                <li key={notice.id} className={CLS.attentionItem}>
                  <button type="button" className={CLS.attentionMainButton} onClick={() => { openDetail(notice) }}>
                    <span className={CLS.attentionTitle}>{notice.title}</span>
                  </button>
                  <Tag tone={notice.state === 'resolved' ? 'success' : 'outline'}>
                    {notice.state === 'resolved'
                      ? props.t('noticeDone')
                      : notice.state === 'seen' ? props.t('noticeSnoozed') : props.t('noticeDismissed')}
                  </Tag>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {/*
        自动化日志：它自己做过的事。**不放进上面的队列**——一天归档二十封推广的人不该
        被二十条「我做了这个」打扰；需要看的时候才看，所以这里只列最近几条。
      */}
      {props.log().length > 0 && (
        <>
          <h3 className={CLS.attentionSubheading}>{props.t('automationLog')}</h3>
          <ul className={CLS.attentionList}>
            {props.log().slice(0, 5).map(entry => (
              <li key={entry.id} className={CLS.attentionItem}>
                <div className={CLS.attentionMain}>
                  <span className={CLS.attentionTitle}>{entry.title}</span>
                  {entry.detail !== undefined && <span className={CLS.attentionBody}>{entry.detail}</span>}
                </div>
                <span className={CLS.attentionMeta}>
                  <Tag tone={entry.ok ? 'outline' : 'warning'}>{sourceLabel(entry.source, props.t)}</Tag>
                  <span className={CLS.noticeTime}>{new Date(entry.at).toLocaleTimeString()}</span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {detail !== null && (
        <NoticeDetail
          t={props.t}
          notice={detail}
          onClose={() => { setDetail(null) }}
          onOpenSource={props.openNotice ?? (notice => {
            if (notice.link !== undefined) {
              open(notice.link)
              return { ok: true }
            }
            return { ok: false, message: props.t('noticeNothingToDo') }
          })}
          actOnItem={props.actOnItem}
          dismissItem={props.dismissItem}
          onMarkSeen={(id) => { props.markSeen?.(id) }}
        />
      )}
    </section>
  )
}
