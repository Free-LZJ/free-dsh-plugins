/**
 * Two of the content views the workbench shows beside the board: 连接器 and 应用.
 *
 * **连接器** is real capability that already exists: the connector metadata the
 * board advertises and the executors this deployment actually registered.
 * **应用** is the old home page's reason for existing, demoted from the whole
 * workbench body to one view: the panel directory, with its three layouts and
 * its search.
 *
 * 规则 has its own module (`./rules.tsx`) because it talks to the rule engine.
 *
 * @module @free-lzj/dsh-workbench/client/views
 */

import { useState, type ReactNode } from 'react'
import {
  IconSearchOutlineRegular, Input, SegmentedControl, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkbenchLayout } from '../protocol.ts'
import type { Translate } from './locales.ts'
import { filterPanels, type PanelRow } from './registry.ts'
import { LAYOUTS, LAYOUT_ORDER, type HomeListProps } from './home.tsx'
import { CLS } from './styles.ts'
import type { WorkbenchFace } from './workbench/board.tsx'

/**
 * Draw the connectors view: which connectors feed the rules, what each one
 * brings, and the switch that takes it out of the rule engine.
 *
 * 开关的粒度是「参不参与规则」，不是「插件装没装」：关掉邮件连接器，邮箱面板照常
 * 能用，只是规则不再从新邮件里派活。所以这里列的是**注册上来的连接器**，不是已
 * 加载的插件。
 * @param props.t - the translate seat.
 * @param props.face - the board face (it reads the task engine's connector list).
 * @returns the connectors and their switches.
 */
export function ConnectorsView({ t, face }: {
  readonly t: Translate
  readonly face: WorkbenchFace
}): ReactNode {
  const state = face.useBoard((current) => current)
  /** 正在写的那一条：按钮先锁住，避免连点把一个开关点成来回两次。 */
  const [busy, setBusy] = useState('')
  const toggle = (id: string, enabled: boolean): void => {
    if (face.setConnector === undefined) return
    setBusy(id)
    void face.setConnector(id, enabled).finally(() => { setBusy('') })
  }
  return (
    <section className={CLS.view}>
      <header className={CLS.viewHead}>
        <h2 className={CLS.viewHeading}>{t('connectorsTitle')}</h2>
        <p className={CLS.viewHint}>{t('connectorsHint')}</p>
      </header>
      {state === undefined
        ? <p className={CLS.empty}>{t('boardLoading')}</p>
        : state.connectors.length === 0
          ? <p className={CLS.empty}>{t('connectorsEmpty')}</p>
          : (
            <ul className={CLS.connectorList}>
              {state.connectors.map((connector) => (
                <li key={connector.id} className={CLS.connectorItem}>
                  <span className={CLS.connectorName}>{connector.label}</span>
                  <span className={CLS.connectorMeta}>
                    {connector.directions.map((direction) => (
                      <span key={direction} className={CLS.connectorDirection}>{direction}</span>
                    ))}
                    {/* 它接什么事件、有什么动作：规则写不写得出来，就看这一行。 */}
                    {connector.triggers.map((id) => (
                      <span key={`t-${id}`} className={CLS.connectorDirection}>{id}</span>
                    ))}
                    {connector.actions.map((kind) => (
                      <span key={`a-${kind}`} className={CLS.connectorDirection}>{kind}</span>
                    ))}
                  </span>
                  <span className={CLS.connectorState}>
                    {!connector.implemented && <span className={CLS.connectorOff}>{t('connectorPlaceholder')}</span>}
                    <Switch
                      checked={connector.enabled}
                      label={connector.label}
                      disabled={busy === connector.id || face.setConnector === undefined}
                      title={connector.enabled ? t('connectorOnHint') : t('connectorOffHint')}
                      onChange={(next: boolean) => { toggle(connector.id, next) }}
                    />
                  </span>
                  {connector.note !== undefined && <span className={CLS.connectorNote}>{connector.note}</span>}
                </li>
              ))}
            </ul>
          )}
    </section>
  )
}

/**
 * Draw the apps view: the plugin panel directory and its three layouts.
 * @param props - the rows, the saved layout, and what the controls do.
 * @returns the toolbar and the chosen layout.
 */
export function AppsView(props: {
  readonly t: Translate
  readonly panels: readonly PanelRow[]
  readonly layout: WorkbenchLayout
  readonly onOpen: (panel: PanelRow) => void
  readonly onTogglePin: (panel: PanelRow) => void
  readonly setLayout: (layout: WorkbenchLayout) => void
}): ReactNode {
  const [query, setQuery] = useState('')
  const Layout = LAYOUTS[props.layout]
  const list: HomeListProps = {
    panels: filterPanels(props.panels, query),
    t: props.t,
    onOpen: props.onOpen,
    onTogglePin: props.onTogglePin,
    // Two different empties: nothing adopted, or nothing matching the search.
    emptyTitle: props.panels.length === 0 ? props.t('listEmpty') : props.t('searchEmpty'),
    emptyHint: props.panels.length === 0 ? props.t('listEmptyHint') : props.t('searchEmptyHint'),
  }
  return (
    <section className={CLS.view}>
      <header className={CLS.viewHead}>
        <h2 className={CLS.viewHeading}>{props.t('viewApps')}</h2>
        <p className={CLS.viewHint}>{props.t('appsHint')}</p>
      </header>
      <div className={CLS.appsTools}>
        <Input
          className={CLS.search}
          type="search"
          icon={<IconSearchOutlineRegular />}
          value={query}
          placeholder={props.t('search')}
          aria-label={props.t('search')}
          onChange={(event) => setQuery(event.target.value)}
        />
        <SegmentedControl
          id="dsh-workbench-layout"
          value={props.layout}
          label={props.t('layout')}
          options={LAYOUT_ORDER.map((name) => ({
            value: name,
            label: props.t(name === 'grid' ? 'layoutGrid' : name === 'list' ? 'layoutList' : 'layoutCompact'),
          }))}
          onChange={(next: WorkbenchLayout) => props.setLayout(next)}
        />
      </div>
      <Layout {...list} />
    </section>
  )
}
