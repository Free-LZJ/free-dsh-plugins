/**
 * The Abilities page: one read-only list of everything this deployment can do.
 *
 * The page asks the Host for the catalog once (`CATALOG_PATH`, the route the Host
 * half already serves), filters it in the browser and renders it grouped by
 * `GROUP_ORDER`. It never runs an ability and never posts anything: the question
 * here is "what is in this deployment, and what of it is callable" — running
 * belongs to the session that owns the ability, not to an overview page.
 *
 * Reading, being unable to read and reading successfully-but-nothing-there are
 * kept apart on purpose: they call for different reactions (wait, retry, or
 * install something), so they must not collapse into one empty screen.
 *
 * @module @free-lzj/dsh-workbench/abilities/client/AbilitiesPanel
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Button,
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
  IconRefreshOutlineRegular,
  IconSearchOutlineRegular,
  IconWarningTriangleOutlineRegular,
  Input,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import {
  CATALOG_PATH,
  GROUP_ORDER,
  type AbilityEntry,
  type AbilityGroup,
  type AbilityOrigin,
  type AbilitySource,
  type CatalogResult,
} from '../../abilities/protocol.ts'
import { GROUP_LABELS, NS, type AbilitiesLocaleKey } from './locales.ts'
import { CLS } from './styles.ts'

/** Full props of the Abilities page: the panel's currency and the translator. */
export type AbilitiesPanelProps = PropsRuntime<'main'> & PropsLocale<typeof NS>

/** The page's translator. */
type Translate = AbilitiesPanelProps['t']

/** One group of entries that survived the filter, in `GROUP_ORDER` order. */
interface Group {
  readonly group: AbilityGroup
  readonly entries: readonly AbilityEntry[]
}

/** Where the single catalog read stands. */
type Load =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly catalog: CatalogResult }
  | { readonly state: 'failed'; readonly reason: unknown }

/**
 * Badge tone per origin kind: 来源 is the badge people read first, so it carries the
 * colour; 类型（工具/服务/自定义）is secondary and stays in outline.
 */
const ORIGIN_TONE: Record<AbilityOrigin['kind'], 'info' | 'neutral' | 'outline'> = {
  plugin: 'info',
  host: 'neutral',
  mcp: 'outline',
  other: 'neutral',
}

/** Badge copy per source. */
const SOURCE_LABEL: Record<AbilitySource, AbilitiesLocaleKey> = {
  tool: 'sourceTool',
  service: 'sourceService',
  custom: 'sourceCustom',
}

/** Prefix of the ids that tie a group heading to its list. */
const GROUP_ID = 'dsha-abilities-group'

/**
 * A refused or malformed answer from the catalog route.
 *
 * The sentence shown to the user is chosen at render time, so the failure is
 * carried as data (kind, status, the Host's own error text) rather than as a
 * message built here.
 */
class CatalogError extends Error {
  readonly kind: 'http' | 'shape'
  readonly status: number | undefined
  readonly detail: string

  constructor(kind: 'http' | 'shape', status: number | undefined, detail = '') {
    super(kind === 'http' ? `catalog route answered HTTP ${String(status)}` : 'catalog route answered an unexpected shape')
    this.name = 'CatalogError'
    this.kind = kind
    this.status = status
    this.detail = detail
  }
}

/**
 * Whether a parsed body really is a catalog.
 * @param value - the parsed response body.
 * @returns true when it has the two members the page reads.
 */
function isCatalog(value: unknown): value is CatalogResult {
  if (value === null || typeof value !== 'object') return false
  const candidate = value as { entries?: unknown; counts?: unknown }
  return Array.isArray(candidate.entries) && candidate.counts !== null && typeof candidate.counts === 'object'
}

/**
 * Read the catalog once.
 * @returns the catalog the Host composed.
 * @throws CatalogError when the route refuses or answers something else.
 */
async function readCatalog(): Promise<CatalogResult> {
  const response = await fetch(CATALOG_PATH, { cache: 'no-store', headers: { accept: 'application/json' } })
  const body: unknown = await response.json().catch(() => undefined)
  if (!response.ok) {
    const refusal = body as { error?: unknown } | null
    const detail = typeof refusal?.error === 'string' ? refusal.error : ''
    throw new CatalogError('http', response.status, detail)
  }
  if (!isCatalog(body)) throw new CatalogError('shape', response.status)
  return body
}

/**
 * Does the filter needle occur in the title, the id or the summary?
 * @param entry - one catalog entry.
 * @param needle - the search box content, already lowercased and trimmed.
 * @returns true when the entry should stay visible.
 */
function matches(entry: AbilityEntry, needle: string): boolean {
  return entry.title.toLocaleLowerCase().includes(needle)
    || entry.id.toLocaleLowerCase().includes(needle)
    || entry.summary.toLocaleLowerCase().includes(needle)
    // 搜「工作台」「遗留台账」「mcp 服务器名」，或直接搜规则里要写的动作 kind。
    || entry.origin.label.toLocaleLowerCase().includes(needle)
    || (entry.alternates ?? []).some(twin => twin.id.toLocaleLowerCase().includes(needle))
}

/**
 * Bucket entries by group, dropping whatever the filter rejects.
 * @param entries - the catalog's entries.
 * @param query - the raw search box content.
 * @returns only non-empty groups, in `GROUP_ORDER` order.
 */
function groupEntries(entries: readonly AbilityEntry[], query: string): readonly Group[] {
  const needle = query.trim().toLocaleLowerCase()
  const buckets = new Map<AbilityGroup, AbilityEntry[]>()
  for (const entry of entries) {
    if (needle !== '' && !matches(entry, needle)) continue
    const bucket = buckets.get(entry.group)
    if (bucket === undefined) buckets.set(entry.group, [entry])
    else bucket.push(entry)
  }
  const groups: Group[] = []
  for (const group of GROUP_ORDER) {
    const bucket = buckets.get(group)
    if (bucket !== undefined) groups.push({ group, entries: bucket })
  }
  return groups
}

/**
 * Turn a rejection into the lines the failed state shows.
 * @param reason - whatever the read rejected with.
 * @param t - the page's translator.
 * @returns a localised sentence plus the Host's own detail, when there is one.
 */
function describe(reason: unknown, t: Translate): { readonly message: string; readonly detail: string } {
  if (reason instanceof CatalogError) {
    return reason.kind === 'http'
      ? { message: t('errorHttp', { status: reason.status ?? 0 }), detail: reason.detail }
      : { message: t('errorMalformed'), detail: '' }
  }
  return { message: reason instanceof Error ? reason.message : String(reason), detail: '' }
}

/**
 * Render the page.
 * @param props - the panel's currency and the translator.
 * @returns the counts line, a filter box, the failures banner and the catalog.
 */
export function AbilitiesPanel({ t }: AbilitiesPanelProps) {
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [query, setQuery] = useState('')
  /**
   * The groups folded away, keyed by group name.
   *
   * Only groups with entries are rendered at all, so an expanded group is never
   * an empty group and "expanded unless proven otherwise" is the right default:
   * storing the folded ones keeps the default free of bookkeeping.
   */
  const [folded, setFolded] = useState<ReadonlySet<AbilityGroup>>(() => new Set())

  const reload = useCallback(() => { setAttempt(value => value + 1) }, [])

  useEffect(() => {
    let live = true
    setLoad({ state: 'loading' })
    void readCatalog().then(
      (catalog) => { if (live) setLoad({ state: 'ready', catalog }) },
      (reason: unknown) => { if (live) setLoad({ state: 'failed', reason }) },
    )
    return () => { live = false }
  }, [attempt])

  const catalog = load.state === 'ready' ? load.catalog : undefined
  const groups = useMemo(() => groupEntries(catalog?.entries ?? [], query), [catalog, query])

  const toggle = (group: AbilityGroup): void => {
    setFolded((current) => {
      const next = new Set(current)
      if (next.has(group)) next.delete(group)
      else next.add(group)
      return next
    })
  }

  /**
   * What the scrolling body shows for the current load state and filter.
   * @returns the loading line, the retry block, the empty states, or the groups.
   */
  const body = (): ReactNode => {
    if (load.state === 'loading') {
      return <p className={CLS.hint} role="status">{t('loading')}</p>
    }
    if (load.state === 'failed') {
      const failure = describe(load.reason, t)
      return (
        <div className={CLS.error} role="alert">
          <p className={CLS.errorText}>{t('errorTitle')}</p>
          <p className={CLS.hint}>{failure.message}</p>
          {failure.detail === '' ? null : <p className={CLS.hint}>{failure.detail}</p>}
          <Button variant="outline" size="sm" icon={<IconRefreshOutlineRegular size={16} />} onClick={reload}>
            {t('retry')}
          </Button>
        </div>
      )
    }
    if (load.catalog.entries.length === 0) {
      return (
        <div className={CLS.state} role="status">
          <p className={CLS.hint}>{t('empty')}</p>
          <p className={CLS.hint}>{t('emptyHint')}</p>
        </div>
      )
    }
    if (groups.length === 0) {
      return (
        <div className={CLS.state} role="status">
          <p className={CLS.hint}>{t('searchNoMatch', { query: query.trim() })}</p>
          <Button variant="ghost" size="sm" onClick={() => { setQuery('') }}>{t('clearSearch')}</Button>
        </div>
      )
    }
    return groups.map(({ group, entries: list }) => {
      const open = !folded.has(group)
      const headingId = `${GROUP_ID}-${group}`
      const listId = `${headingId}-entries`
      return (
        <section key={group} className={CLS.group} aria-labelledby={headingId}>
          <Button
            id={headingId}
            variant="ghost"
            size="sm"
            className={CLS.groupHead}
            aria-expanded={open}
            aria-controls={listId}
            icon={open ? <IconChevronUpOutlineRegular size={16} /> : <IconChevronDownOutlineRegular size={16} />}
            onClick={() => { toggle(group) }}
          >
            <span className={CLS.groupTitle}>{t(GROUP_LABELS[group])}</span>
            <span className={CLS.groupCount}>{t('groupCount', { count: list.length })}</span>
          </Button>
          {open ? (
            <ul id={listId} className={CLS.entries}>
              {list.map(entry => <AbilityRow key={entry.id} entry={entry} t={t} />)}
            </ul>
          ) : null}
        </section>
      )
    })
  }

  const failures = catalog?.failures ?? []

  return (
    <div className={CLS.panel}>
      <header className={CLS.header}>
        <div className={CLS.headRow}>
          <h1 className={CLS.title}>{t('title')}</h1>
          {catalog === undefined ? null : (
            <p className={CLS.counts}>
              {t('counts', {
                total: catalog.counts.total,
                available: catalog.counts.available,
                callable: catalog.counts.callable,
              })}
            </p>
          )}
        </div>
        {/*
          范围声明：Host 侧读目录用的是 `ctx.tools.definitions()`（不带 scope），
          那只给部署级注册的工具。少了这句，读的人会把「列表里没有」当成「部署里没有」。
        */}
        <p className={CLS.hint}>{t('scopeNote')}</p>
        <Input
          className={CLS.search}
          icon={<IconSearchOutlineRegular size={16} />}
          value={query}
          placeholder={t('searchPlaceholder')}
          aria-label={t('search')}
          onChange={(event) => { setQuery(event.currentTarget.value) }}
        />
      </header>
      {failures.length === 0 ? null : <Failures failures={failures} t={t} />}
      <div className={CLS.body}>{body()}</div>
    </div>
  )
}

/**
 * One entry: title, id, summary, badges, and — when it takes arguments — the
 * parameter list folded away behind a press.
 * @param props - the entry and the translator.
 * @returns one list item.
 */
function AbilityRow({ entry, t }: { readonly entry: AbilityEntry; readonly t: Translate }): ReactNode {
  const [paramsOpen, setParamsOpen] = useState(false)
  const params = entry.params ?? []
  return (
    <li className={entry.available ? CLS.entry : `${CLS.entry} ${CLS.entryOff}`}>
      <div className={CLS.entryHead}>
        <h2 className={CLS.entryTitle}>{entry.title}</h2>
        <span className={CLS.badges}>
          <Tag tone={ORIGIN_TONE[entry.origin.kind]}>{entry.origin.label}</Tag>
          <Tag tone="outline">{t(SOURCE_LABEL[entry.source])}</Tag>
          {entry.callable ? <Tag tone="outline">{t('callable')}</Tag> : null}
          {entry.available ? null : <Tag tone="warning">{t('unavailable')}</Tag>}
        </span>
      </div>
      <p className={CLS.entryId}>{entry.id}</p>
      <p className={CLS.entrySummary}>{entry.summary}</p>
      {entry.alternates === undefined ? null : (
        <p className={CLS.alternates}>
          <span className={CLS.alternatesLabel}>{t('alternateAction')}</span>
          {entry.alternates.map(twin => (
            <span key={twin.id} className={CLS.alternate}>
              <code className={CLS.alternateId}>{twin.id}</code>
              <span className={CLS.alternateTitle}>{twin.title}</span>
            </span>
          ))}
        </p>
      )}
      {params.length === 0 ? null : (
        <>
          <Button
            variant="ghost"
            size="sm"
            className={CLS.paramsToggle}
            aria-expanded={paramsOpen}
            icon={paramsOpen ? <IconChevronUpOutlineRegular size={16} /> : <IconChevronDownOutlineRegular size={16} />}
            onClick={() => { setParamsOpen(open => !open) }}
          >
            {t('paramsToggle', { count: params.length })}
          </Button>
          {paramsOpen ? (
            <ul className={CLS.params}>
              {params.map((param, index) => (
                <li key={`${param.name}-${String(index)}`} className={CLS.param}>
                  <code className={CLS.paramName}>{param.name}</code>
                  <span className={CLS.paramType}>{param.type}</span>
                  <span className={CLS.paramFlag}>{param.required ? t('paramRequired') : t('paramOptional')}</span>
                  {param.description === undefined ? null : <span className={CLS.paramDescription}>{param.description}</span>}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </li>
  )
}

/**
 * The yellow banner: which layers failed to enumerate, and that the rest stands.
 * @param props - the Host's per-layer failure lines and the translator.
 * @returns the banner shown above the catalog.
 */
function Failures({ failures, t }: { readonly failures: readonly string[]; readonly t: Translate }): ReactNode {
  return (
    <div className={CLS.banner} role="alert">
      <IconWarningTriangleOutlineRegular size={16} />
      <div className={CLS.bannerBody}>
        <p className={CLS.bannerTitle}>{t('failuresTitle')}</p>
        <p className={CLS.hint}>{t('failuresHint')}</p>
        <ul className={CLS.bannerList}>
          {failures.map(failure => <li key={failure}>{failure}</li>)}
        </ul>
      </div>
    </div>
  )
}
