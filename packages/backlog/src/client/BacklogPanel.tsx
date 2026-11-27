/**
 * The panel seat: the backlog as a list you can actually work through.
 *
 * Three things share the surface: the open list (the thing you came for), a
 * one-line add form, and the closed items behind a tab (so "did I finish that?"
 * is answerable without a second page). Nothing here runs a command or deletes a
 * file — the panel copies paths and commands, and the person executes them. That
 * restraint is the point: a leftover item is often the one thing that must NOT
 * be touched automatically.
 *
 * @module @free-lzj/dsh-backlog/client/BacklogPanel
 */

import { useCallback, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { BACKLOG_KINDS, type BacklogItem, type BacklogKind } from '../protocol.ts'
import { BacklogSource, type BacklogCommand } from './source.ts'
import { CLS } from './styles.ts'
import type { BacklogLocaleKey } from './locales.ts'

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
  const [filter, setFilter] = useState<'open' | 'closed' | 'all'>('open')
  const [title, setTitle] = useState('')
  const [kind, setKind] = useState<BacklogKind>('cleanup')
  const [acceptance, setAcceptance] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [copied, setCopied] = useState<string | undefined>(undefined)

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
      try {
        await navigator.clipboard.writeText(text)
        setCopied(text)
      } catch {
        setError(t('copyFailed'))
      }
    })()
  }, [t])

  const items = state.document.items
  const openCount = items.filter((item) => item.status === 'open').length
  const rows = items.filter((item) => filter === 'all' || (filter === 'open' ? item.status === 'open' : item.status !== 'open'))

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
              onClick={() => { setFilter(entry) }}
            >
              {t(entry === 'open' ? 'filterOpen' : entry === 'closed' ? 'filterClosed' : 'filterAll')}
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
            aria-label={t('detail')}
            onChange={(event) => { setKind(event.target.value as BacklogKind) }}
          >
            {BACKLOG_KINDS.map((entry) => (
              <option key={entry} value={entry}>{t(KIND_LABEL[entry])}</option>
            ))}
          </select>
          <button type="button" className={CLS.addButton} disabled={busy || title.trim() === ''} onClick={submit}>
            {t('add')}
          </button>
        </div>
        <div className={CLS.addRow}>
          <textarea
            className={CLS.input}
            rows={1}
            value={acceptance}
            placeholder={t('acceptance')}
            onChange={(event) => { setAcceptance(event.target.value) }}
          />
        </div>
      </div>

      {error === undefined ? null : <div className={CLS.error}>{error}</div>}
      {state.status === 'loading' ? <div className={CLS.empty}>{t('loading')}</div> : null}
      {state.status === 'error' && error === undefined ? (
        <div className={CLS.empty}>
          {t('loadFailed')}
          {' · '}
          <button type="button" className={CLS.action} onClick={() => { void source.refresh() }}>{t('retry')}</button>
        </div>
      ) : null}

      {state.status !== 'loading' && rows.length === 0 ? (
        <div className={CLS.empty}>{filter === 'closed' ? t('emptyClosed') : t('empty')}</div>
      ) : null}

      <ul className={CLS.list}>
        {rows.map((item) => (
          <ItemRow
            key={item.id}
            item={item}
            t={t}
            busy={busy}
            copied={copied}
            onCopy={copy}
            onRun={run}
          />
        ))}
      </ul>
    </div>
  )
}

/** One row's props. */
interface ItemRowProps {
  readonly item: BacklogItem
  readonly t: BacklogPanelProps['t']
  readonly busy: boolean
  readonly copied: string | undefined
  readonly onCopy: (text: string) => void
  readonly onRun: (command: BacklogCommand) => Promise<void>
}

/**
 * One leftover.
 * @param props - the item and the two things it can do.
 * @returns the row.
 */
function ItemRow({ item, t, busy, copied, onCopy, onRun }: ItemRowProps): ReactNode {
  const open = item.status === 'open'
  return (
    <li className={open ? CLS.item : `${CLS.item} ${CLS.itemDone}`}>
      <input
        type="checkbox"
        className={CLS.check}
        checked={!open}
        disabled={busy}
        aria-label={t('done')}
        onChange={() => {
          if (open) void onRun({ op: 'close', id: item.id, outcome: 'done' })
          else void onRun({ op: 'reopen', id: item.id })
        }}
      />
      <div className={CLS.body}>
        <div className={CLS.titleRow}>
          <span className={CLS.title}>{item.title}</span>
          <span className={CLS.tag}>{t(KIND_LABEL[item.kind])}</span>
          <span className={CLS.meta}>
            {item.status === 'open'
              ? item.createdAt.slice(5, 10)
              : `${t('closedAtLabel')} ${(item.closedAt ?? item.updatedAt).slice(0, 10)}`}
            {item.origin === undefined ? null : ` · ${t(item.origin.source === 'tool' ? 'fromTool' : item.origin.source === 'panel' ? 'fromPanel' : 'fromApi')}`}
          </span>
        </div>
        {item.detail === undefined ? null : <div className={CLS.detail}>{item.detail}</div>}
        {item.acceptance === undefined ? null : (
          <div className={CLS.field}>
            <span className={CLS.fieldLabel}>{t('acceptance')}</span>
            <span className={CLS.detail}>{item.acceptance}</span>
          </div>
        )}
        {item.paths === undefined ? null : (
          <div className={CLS.field}>
            <span className={CLS.fieldLabel}>{t('paths')}</span>
            <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              {item.paths.map((path) => (
                <button key={path} type="button" className={CLS.code} title={path} onClick={() => { onCopy(path) }}>
                  {copied === path ? `${t('copied')} · ${path}` : path}
                </button>
              ))}
            </span>
          </div>
        )}
        {item.commands === undefined ? null : (
          <div className={CLS.field}>
            <span className={CLS.fieldLabel} title={t('commandsNote')}>{t('commands')}</span>
            <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              {item.commands.map((command) => (
                <button key={command} type="button" className={CLS.code} title={command} onClick={() => { onCopy(command) }}>
                  {copied === command ? `${t('copied')} · ${command}` : command}
                </button>
              ))}
            </span>
          </div>
        )}
        {item.note === undefined ? null : <div className={CLS.detail}>{item.note}</div>}
      </div>
      <div className={CLS.actions}>
        {open ? (
          <>
            <button type="button" className={CLS.action} disabled={busy} onClick={() => { void onRun({ op: 'close', id: item.id, outcome: 'done' }) }}>
              {t('done')}
            </button>
            <button type="button" className={`${CLS.action} ${CLS.danger}`} disabled={busy} onClick={() => { void onRun({ op: 'close', id: item.id, outcome: 'dropped' }) }}>
              {t('drop')}
            </button>
          </>
        ) : (
          <button type="button" className={CLS.action} disabled={busy} onClick={() => { void onRun({ op: 'reopen', id: item.id }) }}>
            {t('reopen')}
          </button>
        )}
      </div>
    </li>
  )
}
