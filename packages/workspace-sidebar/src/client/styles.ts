/**
 * Styles for the sidebar browsing region this plugin renders.
 *
 * Every rule is scoped to this plugin's `dshws-` prefix, per the plugin UI
 * rules: no global selectors, no theme-variable overrides, only `--dsw-alias-*`
 * semantic tokens and the radius/spacing scales the shell ships.
 *
 * @module @free-lzj/dsh-workspace-sidebar/client/styles
 */

/** Class names used by the browser component. */
export const CLS = {
  root: 'dshws-root',
  head: 'dshws-head',
  title: 'dshws-title',
  tools: 'dshws-tools',
  iconButton: 'dshws-iconButton',
  search: 'dshws-search',
  scroll: 'dshws-scroll',
  group: 'dshws-group',
  groupHead: 'dshws-groupHead',
  groupToggle: 'dshws-groupToggle',
  groupChevron: 'dshws-groupChevron',
  groupTitle: 'dshws-groupTitle',
  groupDot: 'dshws-groupDot',
  tabs: 'dshws-tabs',
  tabsControl: 'dshws-tabsControl',
  groupCount: 'dshws-groupCount',
  groupAdd: 'dshws-groupAdd',
  groupActions: 'dshws-groupActions',
  groupMenu: 'dshws-groupMenu',
  showMore: 'dshws-showMore',
  rows: 'dshws-rows',
  row: 'dshws-row',
  rowOpen: 'dshws-rowOpen',
  rowDot: 'dshws-rowDot',
  rowSlot: 'dshws-rowSlot',
  rowTitle: 'dshws-rowTitle',
  rowTime: 'dshws-rowTime',
  rowPin: 'dshws-rowPin',
  rowTrailing: 'dshws-rowTrailing',
  rowMenu: 'dshws-rowMenu',
  empty: 'dshws-empty',
  emptyHint: 'dshws-emptyHint',
  searchEmpty: 'dshws-searchEmpty',
  notice: 'dshws-notice',
  noticeClose: 'dshws-noticeClose',
  allList: 'dshws-allList',
  allRow: 'dshws-allRow',
  allOpen: 'dshws-allOpen',
  allTitle: 'dshws-allTitle',
  allCount: 'dshws-allCount',
  hover: 'dshws-hover',
  hoverTitle: 'dshws-hoverTitle',
  hoverMeta: 'dshws-hoverMeta',
  hoverSection: 'dshws-hoverSection',
  skeleton: 'dshws-skeleton',
  skeletonRow: 'dshws-skeletonRow',
  remoteGroup: 'dshws-remoteGroup',
  remoteRow: 'dshws-remoteRow',
  remoteSnippet: 'dshws-remoteSnippet',
  remoteMore: 'dshws-remoteMore',
} as const

const STYLE_ID = 'dsh-workspace-sidebar'

const CSS = `
.${CLS.root} {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  gap: 2px;
  padding: 2px 0 8px;
  /* The shell keeps the slot mounted while the panel is collapsed into its
     rail, squeezing us to ~35px; without this the rows wrap into vertical
     glyphs. Query our own width and paint nothing below the rail width, so the
     collapsed sidebar stays clean (the expand affordance is the shell's own). */
  container-type: inline-size;
}
.${CLS.head} {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 8px 4px 10px;
}
.${CLS.title} {
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary);
  letter-spacing: 0.02em;
}
.${CLS.tools} {
  display: flex;
  align-items: center;
  gap: 2px;
}
.${CLS.tabs} {
  padding: 2px 8px 4px;
}
.${CLS.tabsControl} {
  width: 100%;
}
/* The primitive sizes a segment for a wide toolbar; the sidebar is narrow, so
   the four status tabs tighten their inline padding instead of overflowing. */
.${CLS.tabsControl} > button {
  padding: 0 6px;
}
.${CLS.iconButton} {
  width: 22px;
  height: 22px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
}
.${CLS.search} {
  padding: 0 8px 6px;
}
.${CLS.scroll} {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 0 4px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.${CLS.group} {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.${CLS.group}[data-depth='1'] {
  padding-left: 12px;
}
.${CLS.group}[data-depth='2'] {
  padding-left: 24px;
}
.${CLS.group}[data-depth='3'] {
  padding-left: 36px;
}
.${CLS.groupHead} {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding: 2px 4px 2px 2px;
  border-radius: var(--dsw-radius-sm);
  color: var(--dsw-alias-label-secondary);
}
.${CLS.groupHead}:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.${CLS.groupToggle} {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 2px 4px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: inherit;
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
}
.${CLS.groupToggle}:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -1px;
}
.${CLS.groupChevron} {
  display: inline-flex;
  flex: 0 0 auto;
  color: var(--dsw-alias-label-tertiary);
  transition: transform 120ms ease;
}
.${CLS.groupChevron}[data-collapsed='true'] {
  transform: rotate(-90deg);
}
.${CLS.groupTitle} {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* A workspace with work in flight carries the same pulse its rows do, so a
   folded group still says something is running inside it. Sits right after the
   chevron: before the name it reads as status, after it it reads as a stray
   dot next to the count. */
.${CLS.groupDot} {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  margin-inline-end: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-state-business-primary);
  animation: dshws-pulse 1.6s ease-in-out infinite;
}
/* An unread mark is steady news, not work in progress: no pulse. */
.${CLS.groupDot}[data-kind='unread'] {
  background: var(--dsw-alias-state-success-primary);
  animation: none;
}
.${CLS.groupCount} {
  flex: 0 0 auto;
  font-size: 11px;
  line-height: 16px;
  font-weight: 400;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}
.${CLS.groupAdd} {
  flex: 0 0 auto;
  width: 20px;
  height: 20px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  color: var(--dsw-alias-label-secondary);
}
.${CLS.groupHead}:hover .${CLS.groupAdd},
.${CLS.groupHead}:focus-within .${CLS.groupAdd} {
  opacity: 1;
}
.${CLS.groupActions} {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 2px;
  opacity: 0;
}
.${CLS.groupHead}:hover .${CLS.groupActions},
.${CLS.groupHead}:focus-within .${CLS.groupActions} {
  opacity: 1;
}
.${CLS.groupMenu} {
  width: 20px;
  height: 20px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
}
.${CLS.showMore} {
  align-self: flex-start;
  margin: 1px 0 2px 18px;
  padding: 2px 6px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-link);
  font-size: 12px;
  line-height: 18px;
  text-align: left;
  cursor: pointer;
}
.${CLS.showMore}:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.${CLS.showMore}:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -1px;
}
.${CLS.rows} {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.${CLS.row} {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  height: 30px;
  padding: 0 4px 0 8px;
  border-radius: var(--dsw-radius-sm);
  color: var(--dsw-alias-label-primary);
}
.${CLS.row}:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.${CLS.row}[data-active='true'] {
  background: var(--dsw-alias-bg-layer-3);
}
.${CLS.rowOpen} {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 8px;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.${CLS.rowOpen}:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
  border-radius: var(--dsw-radius-sm);
}
.${CLS.rowSlot} {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
}
/* The idle seat stays empty: a session this build has no news about must not
   read as "done" just because it is old. */
.${CLS.rowDot} {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: transparent;
}
.${CLS.rowDot}[data-state='running'] {
  background: var(--dsw-alias-state-business-primary);
  animation: dshws-pulse 1.6s ease-in-out infinite;
}
/* A turn blocked on the operator (approval or question). Amber, not the pulse:
   the session is not working, it is waiting. */
.${CLS.rowDot}[data-state='pending'] {
  background: var(--dsw-alias-state-warn-primary);
}
/* A finished turn the operator has not opened yet. */
.${CLS.rowDot}[data-state='unread'] {
  background: var(--dsw-alias-state-success-primary);
}
/* A finished turn the operator has read. */
.${CLS.rowDot}[data-state='completed'] {
  background: var(--dsw-alias-label-tertiary);
  opacity: 0.5;
}
.${CLS.rowDot}[data-state='blank'] {
  background: transparent;
  border: 0.5px solid var(--dsw-alias-label-tertiary);
}
.${CLS.rowTitle} {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  line-height: 20px;
}
.${CLS.rowTrailing} {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 2px;
}
.${CLS.rowTime} {
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}
.${CLS.row}:hover .${CLS.rowTime},
.${CLS.row}:focus-within .${CLS.rowTime} {
  display: none;
}
.${CLS.rowMenu} {
  display: none;
  width: 20px;
  height: 20px;
  padding: 0;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
}
.${CLS.row}:hover .${CLS.rowMenu},
.${CLS.row}:focus-within .${CLS.rowMenu} {
  display: inline-flex;
}
.${CLS.rowPin} {
  display: inline-flex;
  align-items: center;
  color: var(--dsw-alias-label-tertiary);
}
.${CLS.notice} {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 4px 8px 0;
  padding: 5px 8px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
}
.${CLS.noticeClose} {
  margin-left: auto;
  width: 18px;
  height: 18px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
}
.${CLS.allList} {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 50vh;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}
.${CLS.allRow} {
  min-width: 0;
}
.${CLS.allOpen} {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  text-align: left;
  cursor: pointer;
}
.${CLS.allOpen}:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.${CLS.allTitle} {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  line-height: 20px;
}
.${CLS.allCount} {
  flex: 0 0 auto;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}
.${CLS.row}:has(> span > .${CLS.rowOpen}) > span {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
}
.${CLS.hover} {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-width: 280px;
  padding: 2px 0;
}
.${CLS.hoverTitle} {
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.${CLS.hoverMeta} {
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  overflow-wrap: anywhere;
}
.${CLS.hoverSection}:empty {
  display: none;
}
.${CLS.hoverSection} {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 2px;
}
.${CLS.row}[data-dragging='true'],
.${CLS.groupHead}[data-dragging='true'] {
  opacity: 0.45;
}
.${CLS.row}[data-drop='true'] {
  box-shadow: inset 0 2px 0 0 var(--dsw-alias-state-business-primary);
}
.${CLS.group}[data-drop='before'] {
  box-shadow: inset 0 2px 0 0 var(--dsw-alias-state-business-primary);
}
.${CLS.group}[data-drop='after'] {
  box-shadow: inset 0 -2px 0 0 var(--dsw-alias-state-business-primary);
}
.${CLS.skeleton} {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 12px;
}
.${CLS.skeletonRow} {
  height: 22px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
  animation: dshws-breathe 1.2s ease-in-out infinite;
}
.${CLS.remoteGroup} {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 2px 4px;
}
.${CLS.remoteRow} {
  display: flex;
  width: 100%;
  padding: 5px 8px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  text-align: left;
  cursor: pointer;
}
.${CLS.remoteRow}:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.${CLS.remoteRow}:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -1px;
}
.${CLS.remoteSnippet} {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  line-height: 18px;
}
.${CLS.remoteMore} {
  padding: 4px 8px;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}
@keyframes dshws-breathe {
  0%, 100% { opacity: 0.55; }
  50% { opacity: 1; }
}
.${CLS.empty} {
  padding: 18px 12px 6px;
  text-align: center;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}
.${CLS.emptyHint} {
  padding: 0 12px 8px;
  text-align: center;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}
.${CLS.searchEmpty} {
  padding: 16px 12px;
  text-align: center;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}
@keyframes dshws-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}
@media (prefers-reduced-motion: reduce) {
  .${CLS.rowDot}[data-state='running'] { animation: none; }
  .${CLS.groupDot} { animation: none; }
}
/* Last in the sheet on purpose: the container query must win over the display
   rules above, which have the same specificity. */
@container (max-width: 120px) {
  .${CLS.root} > * {
    display: none;
  }
}
`

/**
 * Install the stylesheet once per document.
 * @returns the disposer (idempotent).
 */
export function installStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  const existing = document.querySelector<HTMLStyleElement>(`style[data-plugin-css="${STYLE_ID}"]`)
  if (existing) return () => {}
  const style = document.createElement('style')
  style.dataset.pluginCss = STYLE_ID
  style.textContent = CSS
  document.head.append(style)
  return () => {
    style.remove()
  }
}
