/**
 * The workbench shell: header, view navigation, and whichever view is current.
 *
 * 看板 / 待处理 / 执行记录 / 事件流 / 连接器 / 应用 are all pages inside `main:workbench`.
 * Picking one flips the stored view; the layout is never asked to switch panels,
 * so the strip does not flicker between two ideas of "where am I".
 *
 * The navigation is embedded in the page rather than reached through the
 * sidebar: the sidebar opens the workbench once, and from there the views are
 * pages, not panels.
 *
 * @module @free-lzj/dsh-workbench/client/shell
 */

import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Button, MenuSurface, Tag, useDismissOnOutsidePointer,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  WorkbenchLayout, WorkbenchLogEntry, WorkbenchNoticeRecord, WorkbenchView, RunOp, RunRecord, RunningSession,
} from '../protocol.ts'
import type { PanelRow } from './registry.ts'
import { useAnchoredMenu } from './anchor.ts'
import { RunsPage } from './runs.tsx'
import { ViewNav } from './nav.tsx'
import type { TriageSource } from './rules.tsx'
import { AppsView, ConnectorsView } from './views.tsx'
import type { BoardFace, WorkbenchFace } from './workbench/board.tsx'
import { loadFlowPages } from './flow-loader.ts'
import { AttentionQueue } from './attention.tsx'
import { NoticeDetail, NoticeGroupList, isUnread } from './notice-detail.tsx'
import type { Translate } from './locales.ts'
import { CLS } from './styles.ts'

/**
 * The board and rules pages carry the flow editor and React Flow. Vite resolves
 * these imports as module-table chunks; opening the home page does not evaluate
 * either dependency.
 */
const LazyBoardPage = lazy(async () => ({
  default: (await loadFlowPages()).BoardPage,
}))
const LazyRulesView = lazy(async () => ({
  default: (await loadFlowPages()).RulesView,
}))

/** What a board or connector page shows when its optional face is absent. */
function WorkbenchUnavailable({ t }: { readonly t: Translate }): ReactNode {
  return <p className={CLS.empty}>{t('boardMissing')}</p>
}

/** 没有台账的部署：选择器永远读到空数组，而不是让整页画不出来。 */
const noRuns = <S,>(select: (runs: readonly RunRecord[]) => S): S => select([])

/** What opening one panel produced: success, or a reason worth showing. */
export interface PanelOutcome {
  readonly ok: boolean
  readonly message?: string
}

/** Everything the shell reads and calls, injected by the plugin's `apply`. */
export interface ShellInjected {
  /** Selector hook over the home-list rows (adopted panels joined with the stored preferences). */
  readonly useRows: <S>(select: (rows: readonly PanelRow[]) => S, equal?: (a: S, b: S) => boolean) => S
  /** Selector hook over the Host snapshot's notice list. */
  readonly useNotices: <S>(select: (notices: readonly WorkbenchNoticeRecord[]) => S, equal?: (a: S, b: S) => boolean) => S
  /**
   * How many items still want the user, as the Host counts it.
   *
   * Read from the Host rather than counted here so every surface agrees, and so an
   * item snoozed until tomorrow is not silently shown as pending.
   */
  readonly awaiting: () => number
  /** The sessions working right now, as the Host last refreshed them. */
  readonly running: () => readonly RunningSession[]
  /**
   * Selector hook over the execution ledger.
   *
   * A hook, not a getter: the ledger changes while the page is open (a session
   * settles, a call finishes), and every such change arrives as a new Host
   * snapshot.
   */
  readonly useRuns?: <S>(select: (runs: readonly RunRecord[]) => S, equal?: (a: S, b: S) => boolean) => S
  /** Ask the Host to stop, hide, restore or archive one execution row. */
  readonly actOnRun?: (id: string, op: RunOp) => Promise<{ ok: boolean; message?: string }>
  /** What automations did on their own, newest first. */
  readonly log: () => readonly WorkbenchLogEntry[]
  /** The layout the user saved on the Host. */
  readonly layout: () => WorkbenchLayout
  /**
   * Selector hook over the view the workbench is on.
   *
   * A hook rather than a getter because picking a view repaints the page: the
   * stored value is the only thing that moved, and no other subscription here
   * would see it.
   */
  readonly useView: <S>(select: (view: WorkbenchView) => S, equal?: (a: S, b: S) => boolean) => S
  /**
   * Go to one view: record the choice, and the `useView` subscription repaints.
   *
   * No outcome to report — every view lives in this same `main` panel, so there
   * is nothing here that can be refused.
   */
  readonly navigate: (view: WorkbenchView) => void
  /**
   * Open one panel.
   *
   * Same contract as {@link navigate}: opening goes through `selectPanel`, which
   * throws for a key it does not consider registered.
   */
  readonly open: (panel: PanelRow) => PanelOutcome
  /** Pin or unpin one row. */
  readonly togglePin: (panel: PanelRow) => void
  /** Save the chosen layout. */
  readonly setLayout: (layout: WorkbenchLayout) => void
  /** Ask the Host to drop the notice list. */
  readonly clearNotices: () => void
  /**
   * Open one session in the conversation page.
   *
   * Optional: it comes from the workspace page's client service, which a
   * deployment may not compose. When absent no button is drawn rather than a
   * button that cannot work.
   */
  readonly openSession?: (sessionId: string) => PanelOutcome
  /** Whether {@link openSession} can reach a real service right now. */
  readonly canOpenSession?: () => boolean
  /**
   * Tell the Host the user picked an action on one item.
   *
   * The page does not know what the action means: it hands back the item id and the
   * action id, and the Host routes them to the plugin that raised the item.
   */
  readonly actOnItem: (id: string, actionId: string) => Promise<{ ok: boolean; message?: string }>
  /** Tell the Host the user said "not my problem". */
  readonly dismissItem: (id: string) => Promise<{ ok: boolean; message?: string }>
  /**
   * 把一条通知记成已读。
   *
   * 与 `state` 分开：读完不等于处理完，所以这里只回答「看没看过」，动作仍然要
   * 走 {@link actOnItem}。
   */
  readonly markSeen?: (id: string) => void
  /** 把所有通知记成已读。 */
  readonly markAllSeen?: () => void
  /**
   * 打开一条通知的**来源**。
   *
   * 顺序是「叫回前台 → 记已读 → 跳到会话/任务/外链」：桌面通知是窗口不在前台时
   * 唯一看得见的东西，点它就该落在它说的事情上，而不是停在通知列表里。
   */
  readonly openNotice?: (notice: WorkbenchNoticeRecord) => PanelOutcome
  /** Notices raised while this page is open, newest first. */
  readonly liveNotices: () => readonly WorkbenchNoticeRecord[]
  /**
   * The board face, when the Host mounted a board. Optional so a workbench
   * without one — and every existing spec face — renders the home list alone.
   */
  readonly workbench?: WorkbenchFace
  /**
   * 看板的数据面：规则引擎的命中记录 + 会话名册 + 归档节奏。
   *
   * 可选：一个 spec 面、或一个没接引擎的部署仍然要能画出其它视图，
   * 缺它只意味着看板这一页说「没有数据」，而不是整页起不来。
   */
  readonly board?: BoardFace
  /** The decision engine's public surface, wherever it currently lives. */
  readonly triage: TriageSource
}

/**
 * Props of a workbench page seat.
 *
 * Declared as what the shell *reads* rather than as the framework's whole
 * composed seat: a component taking a subset of the props is the documented
 * assignability direction, and it keeps the shell drivable by a spec without
 * reconstructing the standard kit.
 */
export type WorkbenchShellProps = { readonly t: Translate } & ShellInjected

/**
 * The unplaced surface: hidden but laid out, so the placement effect can read
 * real `offsetWidth`/`offsetHeight` in the commit that opened it.
 *
 * The shared `Menu` keeps the same constant for the same reason; a surface that
 * skips this frame gets measured as 0×0 and lands outside the viewport.
 */
const MEASURE_STYLE: CSSProperties = { visibility: 'hidden', left: 0, top: 0 }

/**
 * Draw the workbench page: the view the user is on, under the shared chrome.
 * @param props - the framework seat plus the injected face.
 * @returns the shell.
 */
export function WorkbenchShell(props: WorkbenchShellProps): ReactNode {
  const { t, useView, navigate, workbench } = props
  const current = useView((view) => view)
  const rows = props.useRows((all) => all)
  const notices = mergeNotices(props.useNotices((all) => all), props.liveNotices())
  /** 上一次导航或打开失败的原因；空串表示没有。 */
  const [failure, setFailure] = useState('')
  /** 把一句失败原因显示出来：空串表示没事了。 */
  const report = (label: string, detail: string | undefined): void => {
    setFailure(detail === undefined ? label : `${label}：${detail}`)
  }
  const go = (next: WorkbenchView): void => {
    // 切视图不再有失败可言（都是同一个 main 面板里的页面），清掉上一次打开面板
    // 留下的错误，免得它盖在新页面上。
    setFailure('')
    navigate(next)
  }

  return (
    <div className={CLS.root}>
      <WorkbenchTop {...props} notices={notices} current={current} onSelect={go} />
      <div className={CLS.body}>
        {failure === '' ? null : <p className={CLS.openError} role="status">{failure}</p>}
        <Suspense fallback={<p className={CLS.empty}>{t('boardLoading')}</p>}>
          {current === 'board' && (props.board === undefined
            ? <WorkbenchUnavailable t={t} />
            : <LazyBoardPage face={props.board} t={t} />)}
        {current === 'notify' && (
          <AttentionQueue
            t={t}
            notices={notices}
            running={props.running}
            log={props.log}
            actOnItem={props.actOnItem}
            dismissItem={props.dismissItem}
            {...(props.markSeen === undefined ? {} : { markSeen: props.markSeen })}
            {...(props.markAllSeen === undefined ? {} : { markAllSeen: props.markAllSeen })}
            {...(props.openNotice === undefined ? {} : { openNotice: props.openNotice })}
          />
        )}
          {current === 'rules' && (
            <LazyRulesView
              t={t}
              triage={props.triage}
              {...(props.openSession === undefined ? {} : { openSession: props.openSession })}
              {...(props.canOpenSession === undefined ? {} : { canOpenSession: props.canOpenSession })}
            />
          )}
        </Suspense>
        {current === 'connectors' && (workbench === undefined
          ? <WorkbenchUnavailable t={t} />
          : <ConnectorsView face={workbench} t={t} />)}
        {current === 'apps' && (
          <AppsView
            t={t}
            panels={rows}
            layout={props.layout()}
            onOpen={(panel) => {
              const outcome = props.open(panel)
              if (outcome.ok) setFailure('')
              else report(t('openFailed'), outcome.message)
            }}
            onTogglePin={props.togglePin}
            setLayout={props.setLayout}
          />
        )}
        {current === 'runs' && (
          <RunsPage
            t={t}
            useRuns={props.useRuns ?? noRuns}
            {...(props.openSession === undefined ? {} : { openSession: props.openSession })}
            {...(props.canOpenSession === undefined ? {} : { canOpenSession: props.canOpenSession })}
            {...(props.actOnRun === undefined ? {} : { actOnRun: props.actOnRun })}
          />
        )}
      </div>
    </div>
  )
}

/**
 * The header and the view navigation the page wears.
 * @param props - the translate seat, the notices, the current view, and the actions.
 * @returns the header and the navigation.
 */
function WorkbenchTop(props: WorkbenchShellProps & {
  readonly notices: readonly WorkbenchNoticeRecord[]
  readonly current: WorkbenchView
  readonly onSelect: (view: WorkbenchView) => void
}): ReactNode {
  return (
    <>
      <header className={CLS.header}>
        <h1 className={CLS.title}>{props.t('title')}</h1>
        <div className={CLS.tools}>
          <NoticeButton
            t={props.t}
            notices={props.notices}
            awaiting={props.awaiting()}
            onClear={props.clearNotices}
            actOnItem={props.actOnItem}
            dismissItem={props.dismissItem}
            {...(props.markSeen === undefined ? {} : { markSeen: props.markSeen })}
            {...(props.markAllSeen === undefined ? {} : { markAllSeen: props.markAllSeen })}
            {...(props.openNotice === undefined ? {} : { openNotice: props.openNotice })}
          />
        </div>
      </header>
      <ViewNav current={props.current} t={props.t} onSelect={props.onSelect} />
    </>
  )
}

/**
 * The notice centre: a toolbar button with an unread badge, opening the list.
 *
 * The list is custom content rather than menu rows, so it wears the shared menu
 * material (`MenuSurface`) and rides the shared anchor tracking and dismissal —
 * the pieces `Menu` itself is built from, so this does not re-implement a
 * popover.
 *
 * Three details are the shared pattern rather than local choices, and each one
 * is load-bearing:
 *
 * - the surface mounts in the **same commit** that opens it, hidden, so the
 *   placement effect can measure real dimensions before the first paint. Gating
 *   it on the coordinates would measure a missing panel as 0×0 and place it off
 *   the viewport edge;
 * - it is **portaled**, so no ancestor's filter, backdrop-filter or transform can
 *   become its fixed-position containing block;
 * - outside pointerdown and Escape close it.
 *
 * @param props - the translate seat, the notices, and the clear command.
 * @returns the button and its popover.
 */
function NoticeButton({
  t, notices, awaiting, onClear, actOnItem, dismissItem, markSeen, markAllSeen, openNotice,
}: {
  readonly t: Translate
  readonly notices: readonly WorkbenchNoticeRecord[]
  readonly awaiting: number
  readonly onClear: () => void
  readonly actOnItem: ShellInjected['actOnItem']
  readonly dismissItem: ShellInjected['dismissItem']
  readonly markSeen?: (id: string) => void
  readonly markAllSeen?: () => void
  readonly openNotice?: (notice: WorkbenchNoticeRecord) => PanelOutcome
}): ReactNode {
  const [open, setOpen] = useState(false)
  /** 正在看的那一条；null 表示没有弹层。 */
  const [detail, setDetail] = useState<WorkbenchNoticeRecord | null>(null)
  /**
   * 未读条数。
   *
   * 徽标只回答「有没有新的」；「有几件还需要你决定」由 {@link awaiting} 在面板底部
   * 说，两个数说的不是一件事，混在一个徽标里会让人以为没读就等于没处理。
   */
  const unread = notices.filter(isUnread).length
  /**
   * 打开一条通知的详情。
   *
   * 面板先收起来：弹层压在列表上，两层浮层叠在一起会让人以为点错了地方。
   * @param notice - 被点开的那一条。
   */
  const openDetail = (notice: WorkbenchNoticeRecord): void => {
    setOpen(false)
    setDetail(notice)
  }
  const rootRef = useRef<HTMLSpanElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const position = useAnchoredMenu({ open, anchor: rootRef, panel: panelRef, align: 'end', gap: 6, margin: 12, signal: notices.length })
  useDismissOnOutsidePointer(rootRef, open, setOpen, panelRef)
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [open])
  return (
    <span ref={rootRef}>
      <Button
        variant="ghost"
        size="sm"
        aria-label={awaiting === 0 ? t('noticeTitle') : t('noticeBadge', { count: awaiting })}
        title={t('attentionItemsOnly')}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => { setOpen((value) => !value) }}
      >
        {t('noticeTitle')}
        {awaiting > 0 && <Tag tone="info">{awaiting}</Tag>}
      </Button>
      {open && createPortal(
        <MenuSurface
          ref={panelRef}
          className={CLS.noticePanel}
          style={position ?? MEASURE_STYLE}
          role="dialog"
          aria-label={t('noticeTitle')}
        >
          <div className={CLS.noticeList}>
            <NoticeGroupList t={t} notices={notices} onOpen={openDetail} emptyLabel={t('noticeEmpty')} />
            {notices.length > 0 && (
              <div className={CLS.noticeFoot}>
                {unread > 0 && <Tag tone="info">{t('noticeUnreadCount', { count: unread })}</Tag>}
                {unread > 0 && markAllSeen !== undefined && (
                  <Button variant="ghost" size="sm" onClick={markAllSeen}>{t('noticeMarkAllSeen')}</Button>
                )}
                <Button variant="ghost" size="sm" onClick={onClear}>{t('noticeClear')}</Button>
              </div>
            )}
          </div>
        </MenuSurface>,
        document.body,
      )}
      {detail !== null && (
        <NoticeDetail
          t={t}
          notice={detail}
          onClose={() => { setDetail(null) }}
          onOpenSource={openNotice ?? (notice => {
            if (notice.link !== undefined) {
              openUrl(notice.link)
              return { ok: true }
            }
            return { ok: false, message: t('noticeNothingToDo') }
          })}
          actOnItem={actOnItem}
          dismissItem={dismissItem}
          onMarkSeen={(id) => { markSeen?.(id) }}
        />
      )}
    </span>
  )
}

/**
 * The sidebar row's glyph.
 * @param props - requested edge and selection; the shell owns the label.
 * @returns the workbench glyph.
 */
export function WorkbenchIcon({ size }: { readonly size: number; readonly active?: boolean }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
    </svg>
  )
}


/**
 * 在新标签里打开一个地址。
 *
 * `noreferrer` 不是可选项：地址来自邮件，它没有理由从 DSH 的页面拿到 referrer。
 * @param url - 要打开的地址。
 */
function openUrl(url: string): void {
  if (url === '') return
  window.open(url, '_blank', 'noreferrer')
}

/**
 * Merge the Host's stored notices with the ones this page heard directly.
 *
 * The stream is the fast path; the stored list is the truth after a reload. A
 * notice that reached both is one row, keyed by its id.
 * @param stored - notices the Host returned with its snapshot.
 * @param live - notices this page received from the stream.
 * @returns newest first, without duplicates.
 */
export function mergeNotices(
  stored: readonly WorkbenchNoticeRecord[],
  live: readonly WorkbenchNoticeRecord[],
): readonly WorkbenchNoticeRecord[] {
  const byId = new Map<string, WorkbenchNoticeRecord>()
  for (const notice of [...live, ...stored]) {
    if (!byId.has(notice.id)) byId.set(notice.id, notice)
  }
  return [...byId.values()].sort((left, right) => right.createdAt - left.createdAt)
}
