/**
 * The panel seat: the backlog as a grid of cards you can actually work through.
 *
 * A leftover is a small object: a title, a kind, who left it, and how long it has
 * been waiting. That is exactly one card, so the list reads as a wall of titles
 * you can scan — never a run-on paragraph. Everything else (detail, acceptance,
 * paths, commands, the closing note) lives one click away in a dialog, and the
 * two things a reader actually does about a leftover sit on the card itself:
 * open the session that recorded it, or hand it back to that session as a
 * message. Nothing here runs a command or deletes a file: the panel copies paths
 * and commands, and the person executes them.
 *
 * @module @free-lzj/dsh-backlog/client/BacklogPanel
 */

import { useCallback, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import {
  Button, CommandText, DisclosureRow, IconChevronDownOutlineRegular, Modal, PathLabel, Tag, writeClipboard, type TagTone,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { BACKLOG_KINDS, type BacklogItem, type BacklogKind, type BacklogSessionInfo, type BacklogStatus } from '../protocol.ts'
import { BacklogSource, type BacklogCommand } from './source.ts'
import { canOpenSession, canStartSession, openSession, startSession } from './navigation.ts'
import { CLS } from './styles.ts'
import type { BacklogLocaleKey } from './locales.ts'
import {
  BACKLOG_GROUPS,
  BACKLOG_SORTS,
  buildGroups,
  pageStorage,
  readPrefs,
  writePrefs,
  type BacklogGroupBy,
  type BacklogGroupView,
  type BacklogSort,
  type BacklogViewPrefs,
} from './view.ts'

/** Root-scoped main-panel props this panel reads. */
export type BacklogPanelProps = PropsRuntime<'main'> & PropsLocale<'panel.backlog'>

/** The locale key that names each kind. */
const KIND_LABEL: Record<BacklogKind, BacklogLocaleKey> = {
  cleanup: 'kindCleanup',
  verify: 'kindVerify',
  fix: 'kindFix',
  followup: 'kindFollowup',
  decision: 'kindDecision',
}

/** What each kind reads as on a tag: a classification, not a health state. */
const KIND_TONE: Record<BacklogKind, TagTone> = {
  cleanup: 'neutral',
  verify: 'info',
  fix: 'danger',
  followup: 'outline',
  decision: 'warning',
}

/** The locale key that names each sort. */
const SORT_LABEL: Record<BacklogSort, BacklogLocaleKey> = {
  oldest: 'sortOldest',
  newest: 'sortNewest',
  updated: 'sortUpdated',
}

/** The locale key that names each grouping. */
const GROUP_LABEL: Record<BacklogGroupBy, BacklogLocaleKey> = {
  none: 'groupNone',
  workspace: 'groupWorkspace',
  session: 'groupSession',
  kind: 'groupKind',
}

/** Which slice of the document the grid shows. */
type Filter = 'open' | 'closed' | 'all'

/** Where starting an item sends it: back to its session, or into a fresh one. */
type DispatchMode = 'session' | 'new'

/** One shared source: a view switch should not refetch what was just read. */
let shared: BacklogSource | undefined

/**
 * The process-wide source, created on first use.
 * @returns the singleton.
 */
function sourceOf(): BacklogSource {
  shared ??= new BacklogSource()
  return shared
}

/**
 * Fill the main panel with the backlog.
 * @param props - framework props; `t` names everything this panel draws.
 * @returns the panel.
 */
export function BacklogPanel({ t }: BacklogPanelProps): ReactNode {
  const source = sourceOf()
  const state = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
  const [filter, setFilter] = useState<Filter>('open')
  const [title, setTitle] = useState('')
  const [kind, setKind] = useState<BacklogKind>('cleanup')
  const [acceptance, setAcceptance] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [copied, setCopied] = useState<string | undefined>(undefined)
  const [detailId, setDetailId] = useState<string | undefined>(undefined)
  const [dispatchId, setDispatchId] = useState<string | undefined>(undefined)
  const [dispatchMode, setDispatchMode] = useState<DispatchMode>('session')
  const [draft, setDraft] = useState('')
  const [cwd, setCwd] = useState('')
  const [sending, setSending] = useState(false)
  const [dispatchError, setDispatchError] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  // The order and the grouping are this page's preferences: the Host answers one
  // canonical order, and a reader who wants a different one changes only their own view.
  const storage = pageStorage()
  const [prefs, setPrefs] = useState<BacklogViewPrefs>(() => readPrefs(storage))

  const choosePrefs = useCallback((next: BacklogViewPrefs): void => {
    setPrefs(next)
    writePrefs(storage, next)
  }, [storage])

  const run = useCallback(async (command: BacklogCommand): Promise<void> => {
    setBusy(true)
    setError(undefined)
    const failure = await source.send(command)
    setBusy(false)
    if (failure !== undefined) setError(failure)
  }, [source])

  const submit = useCallback((): void => {
    const trimmed = title.trim()
    if (trimmed === '' || busy) return
    void (async () => {
      setBusy(true)
      setError(undefined)
      const failure = await source.send({
        op: 'add',
        title: trimmed,
        kind,
        ...(acceptance.trim() === '' ? {} : { acceptance: acceptance.trim() }),
      })
      setBusy(false)
      if (failure !== undefined) {
        setError(failure)
        return
      }
      setTitle('')
      setAcceptance('')
      setFilter('open')
    })()
  }, [acceptance, busy, kind, source, title])

  const copy = useCallback((text: string): void => {
    void (async () => {
      const ok = await writeClipboard(text)
      if (ok) setCopied(text)
      else setError(t('copyFailed'))
    })()
  }, [t])

  const openSessionOf = useCallback((sessionId: string): void => {
    const answer = openSession(sessionId)
    if (!answer.ok) setError(answer.message ?? t('openSessionFailed'))
  }, [t])

  // 没有归属工作区的遗留项没有别的出路：在当前工作区开一条空白会话，把这条写进输入框。
  const createSessionOf = useCallback((item: BacklogItem): void => {
    const answer = startSession(defaultDispatchMessage(item))
    if (!answer.ok) setError(answer.message ?? t('createSessionFailed'))
  }, [t])

  const startDispatch = useCallback((item: BacklogItem, session: BacklogSessionInfo | undefined, mode: DispatchMode): void => {
    setDetailId(undefined)
    setDispatchId(item.id)
    setDispatchMode(mode)
    setDispatchError(undefined)
    setNotice(undefined)
    setDraft(defaultDispatchMessage(item))
    // 新会话要有地方落地：预填来源工作区，没有来源就留空等人填。
    setCwd(mode === 'new' ? (session?.workspace?.path ?? '') : '')
  }, [])

  const sendDispatch = useCallback((): void => {
    if (sending) return
    const item = itemsRef.current.find((entry) => entry.id === dispatchId)
    if (item === undefined) return
    const message = draft.trim()
    if (message === '') return
    const target = cwd.trim()
    if (dispatchMode === 'new' && target === '') {
      setDispatchError(t('cwdRequired'))
      return
    }
    void (async () => {
      setSending(true)
      setDispatchError(undefined)
      if (dispatchMode === 'new') {
        const answer = await source.start(item.id, message, target)
        setSending(false)
        if (answer.error !== undefined) {
          setDispatchError(answer.error)
          return
        }
        setDispatchId(undefined)
        setNotice(t('startSent'))
        // 新会话已经存在：把读者直接送进去，否则他刚建的会话在列表里不好找。
        if (answer.sessionId !== undefined && canOpenSession()) openSession(answer.sessionId)
        return
      }
      const failure = await source.dispatch(item.id, message)
      setSending(false)
      if (failure !== undefined) {
        setDispatchError(failure)
        return
      }
      setDispatchId(undefined)
      setNotice(t('dispatchSent'))
    })()
  }, [cwd, dispatchId, dispatchMode, draft, sending, source, t])

  const items = state.document.items
  itemsRef.current = items
  const openCount = items.filter((item) => item.status === 'open').length
  const rows = items.filter((item) => filter === 'all' || (filter === 'open' ? item.status === 'open' : item.status !== 'open'))
  const groups = buildGroups(rows, prefs, state.sessions)
  const detail = detailId === undefined ? undefined : items.find((item) => item.id === detailId)
  const dispatchItem = dispatchId === undefined ? undefined : items.find((item) => item.id === dispatchId)

  return (
    <div className={CLS.root}>
      <div className={CLS.head}>
        <h2 className={CLS.heading}>{t('title')}</h2>
        <span className={CLS.count}>{openCount} {t('openCount')}</span>
        <div className={CLS.tabs}>
          {(['open', 'closed', 'all'] as const).map((entry) => (
            <button
              key={entry}
              type="button"
              className={filter === entry ? `${CLS.tab} ${CLS.tabActive}` : CLS.tab}
              aria-pressed={filter === entry}
              onClick={() => { setFilter(entry) }}
            >
              {t(entry === 'open' ? 'filterOpen' : entry === 'closed' ? 'filterClosed' : 'filterAll')}
            </button>
          ))}
        </div>
      </div>

      <div className={CLS.controls}>
        <div className={CLS.controlGroup}>
          <span className={CLS.controlLabel}>{t('sortLabel')}</span>
          {BACKLOG_SORTS.map((entry) => (
            <button
              key={entry}
              type="button"
              className={prefs.sort === entry ? `${CLS.tab} ${CLS.tabActive}` : CLS.tab}
              aria-pressed={prefs.sort === entry}
              onClick={() => { choosePrefs({ ...prefs, sort: entry }) }}
            >
              {t(SORT_LABEL[entry])}
            </button>
          ))}
        </div>
        <div className={CLS.controlGroup}>
          <span className={CLS.controlLabel}>{t('groupLabel')}</span>
          {BACKLOG_GROUPS.map((entry) => (
            <button
              key={entry}
              type="button"
              className={prefs.group === entry ? `${CLS.tab} ${CLS.tabActive}` : CLS.tab}
              aria-pressed={prefs.group === entry}
              onClick={() => { choosePrefs({ ...prefs, group: entry }) }}
            >
              {t(GROUP_LABEL[entry])}
            </button>
          ))}
        </div>
      </div>

      <div className={CLS.add}>
        <div className={CLS.addRow}>
          <textarea
            className={CLS.input}
            rows={1}
            value={title}
            placeholder={t('addPlaceholder')}
            title={t('addHint')}
            aria-label={t('addPlaceholder')}
            onChange={(event) => { setTitle(event.target.value) }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                submit()
              }
            }}
          />
          <select
            className={CLS.kind}
            value={kind}
            aria-label={t('kind')}
            onChange={(event) => { setKind(event.target.value as BacklogKind) }}
          >
            {BACKLOG_KINDS.map((entry) => (
              <option key={entry} value={entry}>{t(KIND_LABEL[entry])}</option>
            ))}
          </select>
          <Button size="sm" variant="primary" disabled={busy || title.trim() === ''} onClick={submit}>
            {t('add')}
          </Button>
        </div>
        <div className={CLS.addRow}>
          <textarea
            className={CLS.input}
            rows={1}
            value={acceptance}
            placeholder={t('acceptance')}
            aria-label={t('acceptance')}
            onChange={(event) => { setAcceptance(event.target.value) }}
          />
        </div>
      </div>

      {error === undefined ? null : <div className={CLS.error} role="alert">{error}</div>}
      {notice === undefined ? null : <div className={CLS.hint} role="status">{notice}</div>}
      {state.status === 'loading' ? <div className={CLS.empty}>{t('loading')}</div> : null}
      {state.status === 'error' && error === undefined ? (
        <div className={CLS.empty}>
          {t('loadFailed')}
          {' · '}
          <Button size="sm" variant="ghost" onClick={() => { void source.refresh() }}>{t('retry')}</Button>
        </div>
      ) : null}

      {state.status !== 'loading' && rows.length === 0 ? (
        <div className={CLS.empty}>
          {filter === 'closed' ? t('emptyClosed') : filter === 'all' ? t('emptyAll') : t('empty')}
        </div>
      ) : null}

      {rows.length === 0 ? null : groups.map((group) => (
        <div key={group.key} className={CLS.group}>
          {group.by === 'none' ? null : (
            <div className={CLS.groupHead}>
              <span className={CLS.groupTitle}>{groupTitle(group, state.sessions, t)}</span>
              <span className={CLS.groupCount}>{t('groupCount', { count: group.items.length })}</span>
            </div>
          )}
          <ul className={CLS.grid}>
            {group.items.map((item) => (
              <ItemCard
                key={item.id}
                item={item}
                t={t}
                session={sessionOf(item, state.sessions)}
                busy={busy}
                onOpenDetail={() => { setDetailId(item.id) }}
                onRun={run}
                onOpenSession={openSessionOf}
                onDispatch={(mode) => { startDispatch(item, sessionOf(item, state.sessions), mode) }}
                onCreateSession={() => { createSessionOf(item) }}
              />
            ))}
          </ul>
        </div>
      ))}

      {detail === undefined ? null : (
        <DetailDialog
          key={detail.id}
          item={detail}
          t={t}
          session={sessionOf(detail, state.sessions)}
          copied={copied}
          onCopy={copy}
          onClose={() => { setDetailId(undefined) }}
          onOpenSession={openSessionOf}
          onDispatch={(mode) => { startDispatch(detail, sessionOf(detail, state.sessions), mode) }}
          onCreateSession={() => { createSessionOf(detail) }}
        />
      )}

      {dispatchItem === undefined ? null : (
        <Modal
          open
          onClose={() => { if (!sending) setDispatchId(undefined) }}
          title={dispatchMode === 'new' ? t('startNewTitle') : t('dispatchTitle')}
          closeLabel={t('dispatchCancel')}
          footer={(
            <>
              <Button variant="outline" disabled={sending} onClick={() => { setDispatchId(undefined) }}>
                {t('dispatchCancel')}
              </Button>
              <Button
                variant="primary"
                disabled={sending || draft.trim() === '' || (dispatchMode === 'new' && cwd.trim() === '')}
                onClick={sendDispatch}
              >
                {dispatchMode === 'new' ? t('startNewSend') : t('dispatchSend')}
              </Button>
            </>
          )}
        >
          <div className={CLS.modalBody}>
            <p className={CLS.hint}>{dispatchMode === 'new' ? t('startNewHint') : t('dispatchHint')}</p>
            <p className={CLS.sourceNote}>{sourceText(dispatchItem, sessionOf(dispatchItem, state.sessions), t)}</p>
            {dispatchMode === 'new' ? (
              <input
                className={CLS.input}
                type="text"
                value={cwd}
                placeholder={t('cwdPlaceholder')}
                aria-label={t('cwdLabel')}
                spellCheck={false}
                data-modal-autofocus
                onChange={(event) => { setCwd(event.target.value) }}
              />
            ) : null}
            <textarea
              className={CLS.dispatchInput}
              rows={8}
              value={draft}
              aria-label={dispatchMode === 'new' ? t('startNewTitle') : t('dispatchTitle')}
              data-modal-autofocus={dispatchMode === 'session' ? true : undefined}
              onChange={(event) => { setDraft(event.target.value) }}
            />
            {dispatchError === undefined ? null : <div className={CLS.error} role="alert">{dispatchError}</div>}
          </div>
        </Modal>
      )}
    </div>
  )
}

/** The latest rows, so a callback can name an item without re-creating itself per render. */
const itemsRef: { current: readonly BacklogItem[] } = { current: [] }

/** One card's props. */
interface ItemCardProps {
  readonly item: BacklogItem
  readonly t: BacklogPanelProps['t']
  readonly session: BacklogSessionInfo | undefined
  readonly busy: boolean
  readonly onOpenDetail: () => void
  readonly onRun: (command: BacklogCommand) => Promise<void>
  readonly onOpenSession: (sessionId: string) => void
  readonly onDispatch: (mode: DispatchMode) => void
  readonly onCreateSession: () => void
}

/**
 * One leftover, as a scannable card.
 * @param props - the item and the actions it offers.
 * @returns the card.
 */
function ItemCard({ item, t, session, busy, onOpenDetail, onRun, onOpenSession, onDispatch, onCreateSession }: ItemCardProps): ReactNode {
  const open = item.status === 'open'
  const sessionId = item.origin?.sessionId
  return (
    <li className={open ? CLS.card : `${CLS.card} ${CLS.cardDone}`}>
      <button type="button" className={CLS.cardMain} title={t('openDetail')} onClick={onOpenDetail}>
        <span className={CLS.cardTitle}>{item.title}</span>
        <span className={CLS.cardTags}>
          <Tag tone={KIND_TONE[item.kind]}>{t(KIND_LABEL[item.kind])}</Tag>
          <span className={CLS.waiting}>
            {open
              ? t('waitingDays', { days: waitingDays(item.createdAt) })
              : `${t('closedAtLabel')} ${(item.closedAt ?? item.updatedAt).slice(0, 10)}`}
          </span>
        </span>
        <span className={CLS.sourceLine}>
          <span className={CLS.sourceText}>{sourceText(item, session, t)}</span>
          {session?.running === true ? <Tag tone="success">{t('sourceRunning')}</Tag> : null}
        </span>
      </button>
      <div className={CLS.cardActions}>
        {open ? (
          <>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void onRun({ op: 'close', id: item.id, outcome: 'done' }) }}>
              {t('done')}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void onRun({ op: 'close', id: item.id, outcome: 'dropped' }) }}>
              {t('drop')}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void onRun({ op: 'reopen', id: item.id }) }}>
            {t('reopen')}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={!canOpenSession() || sessionId === undefined}
          title={sessionId === undefined ? t('sourceUnknown') : undefined}
          onClick={() => { if (sessionId !== undefined) onOpenSession(sessionId) }}
        >
          {t('openSession')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={sessionId === undefined}
          title={sessionId === undefined ? t('sourceUnknown') : undefined}
          onClick={() => { onDispatch('session') }}
        >
          {t('dispatch')}
        </Button>
        {open && session?.workspace === undefined ? (
          <Button size="sm" variant="outline" disabled={busy || !canStartSession()} onClick={onCreateSession}>
            {t('createSession')}
          </Button>
        ) : (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { onDispatch('new') }}>
            {t('startNew')}
          </Button>
        )}
      </div>
    </li>
  )
}

/** One dialog's props. */
interface DetailDialogProps {
  readonly item: BacklogItem
  readonly t: BacklogPanelProps['t']
  readonly session: BacklogSessionInfo | undefined
  readonly copied: string | undefined
  readonly onCopy: (text: string) => void
  readonly onClose: () => void
  readonly onOpenSession: (sessionId: string) => void
  readonly onDispatch: (mode: DispatchMode) => void
  readonly onCreateSession: () => void
}

/**
 * Everything recorded about one leftover, in a dialog.
 * @param props - the item and what the dialog can do with it.
 * @returns the dialog.
 */
function DetailDialog({ item, t, session, copied, onCopy, onClose, onOpenSession, onDispatch, onCreateSession }: DetailDialogProps): ReactNode {
  const sessionId = item.origin?.sessionId
  const workspace = session?.workspace
  const origin = item.origin === undefined
    ? undefined
    : t(item.origin.source === 'tool' ? 'fromTool' : item.origin.source === 'panel' ? 'fromPanel' : 'fromApi')
  // Commands fold on their own: one short command is worth showing, a wall of
  // them is the thing that made the old dialog unreadable.
  const commands = item.commands ?? []
  const commandChars = commands.reduce((sum, command) => sum + command.length, 0)
  const [commandsOpen, setCommandsOpen] = useState(() => commands.length > 0 && commands.length <= 2 && commandChars <= 160)
  return (
    <Modal
      open
      onClose={onClose}
      title={item.title}
      closeLabel={t('close')}
      className={CLS.detailModal}
      contentClassName={CLS.detailContent}
      footer={(
        <>
          <Button variant="outline" onClick={onClose}>{t('close')}</Button>
          <Button variant="outline" disabled={sessionId === undefined} onClick={() => { onDispatch('session') }}>
            {t('dispatch')}
          </Button>
          {item.status === 'open' && session?.workspace === undefined ? (
            <Button variant="primary" disabled={!canStartSession()} onClick={onCreateSession}>
              {t('createSession')}
            </Button>
          ) : (
            <Button variant="primary" onClick={() => { onDispatch('new') }}>
              {t('startNew')}
            </Button>
          )}
        </>
      )}
    >
      <div className={CLS.modalBody}>
        <div className={CLS.chips}>
          <Tag tone={KIND_TONE[item.kind]}>{t(KIND_LABEL[item.kind])}</Tag>
          <Tag tone={statusTone(item.status)}>{statusLabel(item.status, t)}</Tag>
          {origin === undefined ? null : <Tag tone="outline">{origin}</Tag>}
          <span className={CLS.waiting}>
            {item.status === 'open'
              ? t('waitingDays', { days: waitingDays(item.createdAt) })
              : `${t('closedAtLabel')} ${(item.closedAt ?? item.updatedAt).slice(0, 10)}`}
          </span>
        </div>

        <section className={CLS.section}>
          <h4 className={CLS.sectionLabel}>{t('detail')}</h4>
          <p className={CLS.text}>{item.detail ?? t('noExtraDetail')}</p>
        </section>

        {item.acceptance === undefined ? null : (
          <section className={CLS.section}>
            <h4 className={CLS.sectionLabel}>{t('acceptance')}</h4>
            <p className={CLS.text}>{item.acceptance}</p>
          </section>
        )}

        {item.paths === undefined ? null : (
          <section className={CLS.section}>
            <h4 className={CLS.sectionLabel}>{t('paths')}</h4>
            <ul className={CLS.pathList}>
              {item.paths.map((path) => (
                <li key={path}>
                  <button type="button" className={CLS.pathRow} onClick={() => { onCopy(path) }}>
                    <PathLabel path={path} />
                    {copied === path ? <span className={CLS.pathCopied}>{t('copied')}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {commands.length === 0 ? null : (
          <section className={CLS.section}>
            <DisclosureRow
              icon={<IconChevronDownOutlineRegular />}
              title={`${t('commands')} · ${String(commands.length)}`}
              open={commandsOpen}
              expandable
              expandOnRowClick
              onToggle={() => { setCommandsOpen((value) => !value) }}
            >
              <ul className={CLS.commandList}>
                {commands.map((command) => (
                  <li key={command} className={CLS.commandRow}>
                    <CommandText text={command} label={t('commands')} className={CLS.commandText} />
                    <Button size="sm" variant="ghost" onClick={() => { onCopy(command) }}>
                      {copied === command ? t('copied') : t('copy')}
                    </Button>
                  </li>
                ))}
              </ul>
            </DisclosureRow>
            <p className={CLS.sourceNote}>{t('commandsNote')}</p>
          </section>
        )}

        {item.note === undefined ? null : (
          <section className={CLS.section}>
            <h4 className={CLS.sectionLabel}>{t('closeReason')}</h4>
            <p className={CLS.text}>{item.note}</p>
          </section>
        )}

        <section className={CLS.section}>
          <h4 className={CLS.sectionLabel}>{t('source')}</h4>
          <p className={CLS.text}>{sessionId === undefined ? t('sourceUnknown') : sessionName(sessionId, session, t)}</p>
          {sessionId === undefined ? null : <p className={CLS.sourceNote}>{sessionId}</p>}
          {session?.running === true ? <p className={CLS.sourceNote}>{t('sourceRunning')}</p> : null}
          {workspace === undefined ? null : (
            <>
              <p className={CLS.text}>{t('workspaceLabel')} · {workspace.title === '' ? workspace.path : workspace.title}</p>
              <button type="button" className={CLS.pathRow} onClick={() => { onCopy(workspace.path) }}>
                <PathLabel path={workspace.path} />
                {copied === workspace.path ? <span className={CLS.pathCopied}>{t('copied')}</span> : null}
              </button>
            </>
          )}
          <Button
            size="sm"
            variant="outline"
            className={CLS.sectionAction}
            disabled={!canOpenSession() || sessionId === undefined}
            onClick={() => { if (sessionId !== undefined) onOpenSession(sessionId) }}
          >
            {t('openSession')}
          </Button>
        </section>
      </div>
    </Modal>
  )
}

/**
 * How many whole days an item has been waiting.
 * @param createdAt - when it was recorded.
 * @returns the day count, never negative.
 */
function waitingDays(createdAt: string): number {
  const started = Date.parse(createdAt)
  if (Number.isNaN(started)) return 0
  return Math.max(0, Math.floor((Date.now() - started) / 86_400_000))
}

/**
 * The session an item came from, when the Host described it.
 * @param item - the item.
 * @param sessions - the session map from the state answer.
 * @returns its description, or undefined.
 */
function sessionOf(item: BacklogItem, sessions: ReadonlyMap<string, BacklogSessionInfo>): BacklogSessionInfo | undefined {
  const sessionId = item.origin?.sessionId
  return sessionId === undefined ? undefined : sessions.get(sessionId)
}

/**
 * One line naming where an item came from.
 * @param item - the item.
 * @param session - its session description, when known.
 * @param t - the panel's translator.
 * @returns the sentence a card or dialog shows.
 */
function sourceText(item: BacklogItem, session: BacklogSessionInfo | undefined, t: BacklogPanelProps['t']): string {
  const sessionId = item.origin?.sessionId
  if (sessionId === undefined) return t('sourceUnknown')
  return `${t('source')} · ${sessionName(sessionId, session, t)}`
}

/**
 * The id of a session, short enough to sit on one line.
 * @param sessionId - the session's id, which usually starts with `session-`.
 * @returns its distinctive part, with an ellipsis when it is still long.
 */
function shortSessionId(sessionId: string): string {
  const bare = sessionId.startsWith('session-') ? sessionId.slice('session-'.length) : sessionId
  return bare.length > 8 ? `${bare.slice(0, 8)}…` : bare
}

/**
 * What an item's session is called.
 * @param sessionId - the session's id.
 * @param session - its description, when the Host described it.
 * @param t - the panel's translator.
 * @returns its title, or a shortened id labelled as a session.
 */
function sessionName(sessionId: string, session: BacklogSessionInfo | undefined, t: BacklogPanelProps['t']): string {
  return session?.title ?? `${t('sessionLabel')} ${shortSessionId(sessionId)}`
}

/**
 * What one group of rows is called.
 * @param group - the group, carrying the identity it was built with.
 * @param sessions - the source sessions, for the workspace a session sits in.
 * @param t - the panel's translator.
 * @returns the heading the group draws.
 */
function groupTitle(
  group: BacklogGroupView,
  sessions: ReadonlyMap<string, BacklogSessionInfo>,
  t: BacklogPanelProps['t'],
): string {
  if (group.by === 'kind') return group.kind === undefined ? '' : t(KIND_LABEL[group.kind])
  if (group.by === 'session') {
    const sessionId = group.sessionId
    return sessionId === undefined ? t('groupNoSession') : sessionName(sessionId, sessions.get(sessionId), t)
  }
  const workspace = group.workspace
  if (workspace === undefined) return t('groupNoWorkspace')
  // A workspace title can be empty (the Host never invents one); the path is then the one certain name.
  return workspace.title === '' ? workspace.path : workspace.title
}

/**
 * The word a status reads as.
 * @param status - open, done, or dropped.
 * @param t - the panel's translator.
 * @returns the label.
 */
function statusLabel(status: BacklogStatus, t: BacklogPanelProps['t']): string {
  return status === 'open' ? t('filterOpen') : status === 'done' ? t('done') : t('drop')
}

/**
 * The palette a status reads as.
 * @param status - open, done, or dropped.
 * @returns the tag tone.
 */
function statusTone(status: BacklogStatus): TagTone {
  return status === 'open' ? 'info' : status === 'done' ? 'success' : 'quiet'
}

/**
 * The message the panel pre-fills when handing an item back.
 * @param item - the item to hand back.
 * @returns the default text, which the reader may edit before sending.
 */
function defaultDispatchMessage(item: BacklogItem): string {
  return [
    `处理遗留项 #${item.id.slice(0, 8)}：${item.title}`,
    ...(item.acceptance === undefined || item.acceptance === '' ? [] : [`验收：${item.acceptance}`]),
    '完成后用 backlog_close 关掉它。',
  ].join('\n')
}
