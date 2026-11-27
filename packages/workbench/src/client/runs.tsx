/**
 * The executions page — everything the workbench set in motion.
 *
 * A session is only one shape here. A mail rule calling a model, a preset agent
 * started on a schedule, a dispatched session: they share a row because they
 * answer the same three questions — did it run, can I still open it, and which
 * node of which flow does it belong to.
 *
 * Layout: a state strip, two filters, then **cards grouped by origin** rather
 * than one long column. The selected row opens in a detail panel beside the
 * grid, so 「哪个节点、跑了多久、为什么失败」 is answered without leaving the page.
 *
 * @module @free-lzj/dsh-workbench/client/runs
 */

import { useState, type ReactNode } from 'react'
import {
  Button,
  SegmentedControl,
  StateDot,
  Tag,
  type StateDotState,
  type TagTone,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { RunOp, RunRecord, RunStateView } from '../protocol.ts'
import type { WorkbenchLocaleKey, Translate } from './locales.ts'
import { shortSessionId } from './session-label.ts'
import { CLS } from './styles.ts'

/** Succeeded, or why a navigation / action was refused. */
interface Outcome {
  readonly ok: boolean
  readonly message?: string
}

/** Which kinds the page shows. */
type KindFilter = 'all' | 'session' | 'llm' | 'agent'

/** How far back the page looks. */
type RangeFilter = 'today' | 'week' | 'all'

/** How one state is drawn: dot, tag palette, and its label key. */
const STATE_LOOK: Readonly<Record<RunStateView, { readonly dot: StateDotState; readonly tone: TagTone; readonly key: WorkbenchLocaleKey }>> = {
  running: { dot: 'ongoing', tone: 'info', key: 'statusRunning' },
  waiting: { dot: 'warning', tone: 'warning', key: 'statusWaiting' },
  done: { dot: 'done', tone: 'success', key: 'statusDone' },
  failed: { dot: 'error', tone: 'danger', key: 'statusFailed' },
  stopped: { dot: 'idle', tone: 'quiet', key: 'statusEnded' },
}

/** Label key of one run kind. */
function kindKey(kind: RunRecord['kind']): WorkbenchLocaleKey {
  switch (kind) {
    case 'llm': return 'runsKindLlm'
    case 'agent': return 'runsKindAgent'
    default: return 'runsKindSession'
  }
}

/**
 * Start of the window, in epoch ms.
 * @param range - the filter the user picked.
 * @param now - the moment the page rendered.
 * @returns the earliest instant that still shows.
 */
function since(range: RangeFilter, now: number): number {
  if (range === 'all') return 0
  if (range === 'week') return now - 7 * 24 * 60 * 60 * 1000
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  return start.getTime()
}

/**
 * One short label for the row an execution belongs to.
 * @param run - the row.
 * @param t - the translate seat.
 * @returns the group heading.
 */
function groupOf(run: RunRecord, t: Translate): string {
  const origin = run.origin
  if (origin.taskId !== undefined) return `${t('runsTask')} · ${shortSessionId(origin.taskId)}`
  if (origin.ruleId !== undefined) return `${t('runsRule')} · ${origin.ruleId}`
  if (origin.flowId !== undefined) return `${t('runsFlow')} · ${origin.flowId}`
  return t('runsGroupUnowned')
}

/**
 * Draw the executions page.
 * @param props.t - the translate seat.
 * @param props.useRuns - selector hook over the Host snapshot's ledger rows.
 * @param props.openSession - opens one conversation; absent means no button.
 * @param props.canOpenSession - whether that action can reach a service now.
 * @param props.actOnRun - runs one verb against a row.
 * @param props.now - injectable clock (tests).
 * @returns the page body.
 */
export function RunsPage(props: {
  readonly t: Translate
  readonly useRuns: <T>(selector: (runs: readonly RunRecord[]) => T) => T
  readonly openSession?: (sessionId: string) => Outcome
  readonly canOpenSession?: () => boolean
  readonly actOnRun?: (id: string, op: RunOp) => Promise<Outcome>
  readonly now?: number
}): ReactNode {
  const { t } = props
  const runs = props.useRuns((list) => list)
  const [kind, setKind] = useState<KindFilter>('all')
  const [range, setRange] = useState<RangeFilter>('today')
  const [selected, setSelected] = useState('')
  const [failure, setFailure] = useState('')
  const now = props.now ?? Date.now()

  const scoped = runs.filter((run) => {
    const at = Date.parse(run.at)
    return Number.isFinite(at) && at >= since(range, now)
  })
  const counted: Readonly<Record<RunStateView, number>> = {
    running: scoped.filter((run) => run.state === 'running').length,
    waiting: scoped.filter((run) => run.state === 'waiting').length,
    done: scoped.filter((run) => run.state === 'done').length,
    failed: scoped.filter((run) => run.state === 'failed').length,
    stopped: scoped.filter((run) => run.state === 'stopped').length,
  }
  const visible = scoped.filter((run) => kind === 'all' || run.kind === kind)

  // 分组按「第一次出现的顺序」：台账已按时间倒序，组也就是「最近活跃的在前」。
  const groups: { key: string; title: string; rows: RunRecord[] }[] = []
  for (const run of visible) {
    const title = groupOf(run, t)
    const existing = groups.find((group) => group.key === title)
    if (existing === undefined) groups.push({ key: title, title, rows: [run] })
    else existing.rows.push(run)
  }

  const current = visible.find((run) => run.id === selected) ?? scoped.find((run) => run.id === selected)

  /**
   * Run one verb and surface a refusal next to the page.
   * @param id - the row id.
   * @param op - what to do.
   */
  const act = (id: string, op: RunOp): void => {
    const run = props.actOnRun
    if (run === undefined) return
    void run(id, op).then((outcome) => {
      setFailure(outcome.ok ? '' : `${t('runsActionFailed')} ${outcome.message ?? ''}`)
    })
  }

  /**
   * Open one conversation.
   * @param sessionId - the session behind the row.
   */
  const open = (sessionId: string): void => {
    const outcome = props.openSession?.(sessionId)
    if (outcome === undefined) return
    setFailure(outcome.ok ? '' : (outcome.message ?? ''))
  }

  const canOpen = props.openSession !== undefined && props.canOpenSession?.() === true

  return (
    <section className={CLS.view}>
      <header className={CLS.viewHead}>
        <h2 className={CLS.viewHeading}>{t('runsTitle')}</h2>
        <p className={CLS.viewHint}>{t('runsIntro')}</p>
      </header>
      {failure === '' ? null : <p className={CLS.openError} role="status">{failure}</p>}
      <div className={CLS.runsLayout} data-detail={current === undefined ? 'false' : 'true'}>
        <div className={CLS.runsMain}>
          <div className={CLS.runsStats}>
            {(['running', 'waiting', 'done', 'failed'] as const).map((state) => (
              <div key={state} className={CLS.runsStat}>
                <StateDot state={STATE_LOOK[state].dot} className={CLS.runsStatDot} />
                <span className={CLS.runsStatValue}>{counted[state]}</span>
                <span className={CLS.runsStatLabel}>{t(STATE_LOOK[state].key)}</span>
              </div>
            ))}
          </div>
          <div className={CLS.runsBar}>
            <SegmentedControl<KindFilter>
              id="runs-kind"
              value={kind}
              onChange={setKind}
              label={t('runsFilterKind')}
              options={[
                { value: 'all', label: t('runsFilterAll') },
                { value: 'session', label: t('runsKindSession') },
                { value: 'llm', label: t('runsKindLlm') },
                { value: 'agent', label: t('runsKindAgent') },
              ]}
            />
            <SegmentedControl<RangeFilter>
              id="runs-range"
              value={range}
              onChange={setRange}
              label={t('runsFilterRange')}
              options={[
                { value: 'today', label: t('runsRangeToday') },
                { value: 'week', label: t('runsRangeWeek') },
                { value: 'all', label: t('runsRangeAll') },
              ]}
            />
          </div>
          {visible.length === 0 ? (
            <p className={CLS.runsNothing}>
              {runs.length === 0 ? t('runsEmptyHint') : t('runsFiltered')}
            </p>
          ) : (
            <div className={CLS.runsGroups}>
              {groups.map((group) => (
                <section key={group.key} className={CLS.runsGroup}>
                  <div className={CLS.runsGroupHead}>
                    <span className={CLS.runsGroupTitle}>{group.title}</span>
                    <span className={CLS.runsGroupCount}>{group.rows.length}</span>
                  </div>
                  <div className={CLS.runsCards}>
                    {group.rows.map((run) => (
                      <article
                        key={run.id}
                        className={CLS.runsCard}
                        data-selected={run.id === current?.id ? 'true' : undefined}
                      >
                        <button
                          type="button"
                          className={CLS.runsCardOpen}
                          onClick={() => { setSelected(run.id === selected ? '' : run.id) }}
                          aria-expanded={run.id === current?.id}
                        >
                          <span className={CLS.runsCardHead}>
                            <StateDot state={STATE_LOOK[run.state].dot} />
                            <span className={CLS.runsCardTitle}>{run.title}</span>
                            <Tag tone="neutral">{t(kindKey(run.kind))}</Tag>
                          </span>
                          <span className={CLS.runsCardMeta}>
                            <span>{new Date(run.at).toLocaleTimeString()}</span>
                            {run.model === undefined ? null : <span>{run.model}</span>}
                            {run.cwd === undefined ? null : <span>{run.cwd}</span>}
                          </span>
                          {run.failure === undefined ? null : (
                            <span className={CLS.runsCardFailure}>{run.failure}</span>
                          )}
                        </button>
                        <span className={CLS.runsCardActions}>
                          {canOpen && run.sessionId !== undefined && (
                            <Button size="sm" onClick={() => { open(run.sessionId as string) }}>
                              {t('runsOpenSession')}
                            </Button>
                          )}
                          {(run.state === 'running' || run.state === 'waiting') && (
                            <Button size="sm" variant="outline" onClick={() => { act(run.id, 'stop') }}>
                              {t('runsStop')}
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" onClick={() => { act(run.id, run.hidden === true ? 'show' : 'hide') }}>
                            {run.hidden === true ? t('runsShow') : t('runsHide')}
                          </Button>
                        </span>
                      </article>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
        {current === undefined ? null : (
          <aside className={CLS.runsDetail} aria-label={t('runsDetailTitle')}>
            <div className={CLS.runsDetailHead}>
              <StateDot state={STATE_LOOK[current.state].dot} />
              <span className={CLS.runsDetailTitle}>{current.title}</span>
              <Tag tone={STATE_LOOK[current.state].tone}>{t(STATE_LOOK[current.state].key)}</Tag>
              <Button size="sm" variant="ghost" className={CLS.runsDetailClose} onClick={() => { setSelected('') }}>
                {t('runsClose')}
              </Button>
            </div>
            <div className={CLS.runsDetailSection}>
              <span className={CLS.runsDetailLabel}>{t('runsDetailOrigin')}</span>
              <span className={CLS.runsDetailValue}>
                {current.origin.source}
                {current.origin.taskId === undefined ? '' : ` · ${t('runsTask')} ${shortSessionId(current.origin.taskId)}`}
                {current.origin.flowId === undefined ? '' : ` · ${t('runsFlow')} ${current.origin.flowId}`}
                {current.origin.nodeId === undefined ? '' : ` · ${t('runsNode')} ${current.origin.nodeId}`}
                {current.origin.ruleId === undefined ? '' : ` · ${t('runsRule')} ${current.origin.ruleId}`}
              </span>
            </div>
            <div className={CLS.runsDetailSection}>
              <span className={CLS.runsDetailLabel}>{t('runsDetailTiming')}</span>
              <span className={CLS.runsDetailValue}>{t('runsAt')}：{new Date(current.at).toLocaleString()}</span>
              <span className={CLS.runsDetailValue}>{t('runsUpdated')}：{new Date(current.updatedAt).toLocaleString()}</span>
            </div>
            <div className={CLS.runsDetailSection}>
              <span className={CLS.runsDetailLabel}>{t('runsDetailSession')}</span>
              <span className={CLS.runsDetailValue}>
                {current.sessionId === undefined ? t('runsNoSession') : current.sessionId}
              </span>
            </div>
            {current.failure === undefined ? null : (
              <div className={CLS.runsDetailSection}>
                <span className={CLS.runsDetailLabel}>{t('runsDetailFailure')}</span>
                <span className={CLS.runsDetailValue}>{current.failure}</span>
              </div>
            )}
            <div className={CLS.runsDetailActions}>
              {canOpen && current.sessionId !== undefined && (
                <Button size="sm" onClick={() => { open(current.sessionId as string) }}>{t('runsOpenSession')}</Button>
              )}
              {(current.state === 'running' || current.state === 'waiting') && (
                <Button size="sm" variant="outline" onClick={() => { act(current.id, 'stop') }}>{t('runsStop')}</Button>
              )}
              {current.sessionId === undefined ? null : (
                <Button size="sm" variant="ghost" onClick={() => { act(current.id, 'archive') }}>{t('runsArchive')}</Button>
              )}
            </div>
          </aside>
        )}
      </div>
    </section>
  )
}
