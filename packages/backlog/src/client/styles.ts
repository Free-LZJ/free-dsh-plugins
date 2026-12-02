/**
 * The backlog's own stylesheet.
 *
 * A dynamically loaded browser half receives no stylesheet from the shell: the
 * Web client serves this package's `lib/client.js` and nothing else, so the
 * panel carries its own copy and installs it once while the plugin is applied.
 *
 * The rules follow DSH's style guide: colours are `--dsw-alias-*` semantic
 * tokens, radii come from the shared scale, hairlines are `0.5px`, and font
 * sizes always travel with their line height. The card grid is the point of the
 * panel: one leftover per card, never a stack of paragraphs, so a reader scans
 * titles first and opens the one card they mean.
 *
 * The detail dialog owns two awkward kinds of content: a list of long absolute
 * paths and a list of commands. Both are single-line things that must never
 * wrap into a paragraph — the dialog grows to 720px, the body scrolls instead of
 * the page, paths shrink with an ellipsis and commands scroll sideways. The
 * commands start folded, because the shortest item in the ledger would
 * otherwise be the one with the tallest dialog.
 *
 * @module @free-lzj/dsh-backlog/client/styles
 */

/** Class names the installed stylesheet defines. */
export const CLS = {
  root: 'dshb-root',
  head: 'dshb-head',
  heading: 'dshb-heading',
  count: 'dshb-count',
  tabs: 'dshb-tabs',
  tab: 'dshb-tab',
  tabActive: 'dshb-tab-active',
  controls: 'dshb-controls',
  controlGroup: 'dshb-control-group',
  controlLabel: 'dshb-control-label',
  group: 'dshb-group',
  groupHead: 'dshb-group-head',
  groupTitle: 'dshb-group-title',
  groupCount: 'dshb-group-count',
  add: 'dshb-add',
  addRow: 'dshb-add-row',
  input: 'dshb-input',
  kind: 'dshb-kind',
  grid: 'dshb-grid',
  card: 'dshb-card',
  cardDone: 'dshb-card-done',
  cardMain: 'dshb-card-main',
  cardTitle: 'dshb-card-title',
  cardTags: 'dshb-card-tags',
  waiting: 'dshb-waiting',
  sourceLine: 'dshb-source-line',
  sourceText: 'dshb-source-text',
  cardActions: 'dshb-card-actions',
  empty: 'dshb-empty',
  error: 'dshb-error',
  detailModal: 'dshb-detail-modal',
  detailContent: 'dshb-detail-content',
  modalBody: 'dshb-modal-body',
  chips: 'dshb-chips',
  section: 'dshb-section',
  sectionLabel: 'dshb-section-label',
  sectionAction: 'dshb-section-action',
  text: 'dshb-text',
  pathList: 'dshb-path-list',
  pathRow: 'dshb-path-row',
  pathCopied: 'dshb-path-copied',
  commandList: 'dshb-command-list',
  commandRow: 'dshb-command-row',
  commandText: 'dshb-command-text',
  hint: 'dshb-hint',
  dispatchInput: 'dshb-dispatch-input',
  sourceNote: 'dshb-source-note',
} as const

/** Id stamped on the style element, so a second mount does not add a copy. */
const STYLE_ELEMENT_ID = 'dsh-backlog'

/** The stylesheet itself. */
const CSS = `
.${CLS.root}{display:flex;flex-direction:column;gap:12px;padding:16px 20px 24px;height:100%;min-height:0;box-sizing:border-box;overflow:auto;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}
.${CLS.head}{display:flex;align-items:center;gap:12px;flex-wrap:wrap;flex:none}
.${CLS.heading}{margin:0;font-size:14px;line-height:22px;font-weight:600}
.${CLS.count}{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.${CLS.tabs}{display:flex;gap:2px;margin-left:auto}
.${CLS.tab}{appearance:none;border:0;padding:4px 10px;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}
@media (hover:hover){.${CLS.tab}:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.${CLS.tab}:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.${CLS.tabActive}{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-weight:600}
.${CLS.controls}{display:flex;align-items:center;flex-wrap:wrap;gap:8px 16px;flex:none}
.${CLS.controlGroup}{display:flex;align-items:center;gap:2px;min-width:0}
.${CLS.controlLabel}{flex:none;padding-right:4px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.add}{display:flex;flex-direction:column;gap:8px;flex:none;box-sizing:border-box;padding:10px 12px;border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-settings-card-fill)}
.${CLS.addRow}{display:flex;gap:8px;align-items:flex-start}
.${CLS.input}{flex:1;min-width:0;box-sizing:border-box;padding:5px 10px;border:0.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:transparent;color:inherit;font:inherit;font-size:13px;line-height:20px;resize:vertical}
.${CLS.input}::placeholder{color:var(--dsw-alias-label-tertiary)}
.${CLS.input}:focus{outline:none;border-color:var(--dsw-alias-state-business-primary)}
.${CLS.kind}{flex:none;box-sizing:border-box;padding:5px 8px;border:0.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}
.${CLS.kind}:focus{outline:none;border-color:var(--dsw-alias-state-business-primary)}
.${CLS.grid}{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:12px;align-content:start;align-items:start;flex:1;min-height:0;box-sizing:border-box;margin:0;padding:0;list-style:none}
.${CLS.card}{display:flex;flex-direction:column;gap:10px;min-width:0;box-sizing:border-box;padding:12px 14px;border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);transition:border-color var(--ds-transition-duration,.12s) var(--ds-ease-in-out,ease),background-color var(--ds-transition-duration,.12s) var(--ds-ease-in-out,ease)}
@media (hover:hover){.${CLS.card}:hover{border-color:var(--dsw-alias-border-l4);background:var(--dsw-alias-bg-layer-2)}}
.${CLS.card}:focus-within{border-color:var(--dsw-alias-border-l4)}
.${CLS.cardDone}{opacity:.6}
.${CLS.cardMain}{display:flex;flex-direction:column;gap:6px;flex:1;width:100%;min-width:0;box-sizing:border-box;margin:0;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.${CLS.cardMain}:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-3px}
.${CLS.cardTitle}{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;font-size:13px;line-height:20px;font-weight:500;overflow-wrap:anywhere}
.${CLS.cardDone} .${CLS.cardTitle}{text-decoration:line-through;color:var(--dsw-alias-label-secondary)}
.${CLS.cardTags}{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.${CLS.waiting}{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.${CLS.sourceLine}{display:flex;align-items:center;gap:6px;min-width:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.${CLS.sourceText}{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.${CLS.cardActions}{display:flex;align-items:center;gap:2px;flex-wrap:wrap;flex:none;padding-top:8px;border-top:0.5px solid var(--dsw-alias-border-l3)}
.${CLS.group}{display:flex;flex-direction:column;gap:8px;min-width:0}
.${CLS.group} .${CLS.grid}{flex:none}
.${CLS.groupHead}{display:flex;align-items:baseline;gap:8px;min-width:0;padding:0 2px}
.${CLS.groupTitle}{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.${CLS.groupCount}{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.empty}{flex:none;padding:32px 12px;text-align:center;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.${CLS.error}{flex:none;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
.${CLS.detailModal}{width:min(720px,92vw)}
.${CLS.detailContent}{max-height:min(64vh,560px);overflow-y:auto;overscroll-behavior:contain}
.${CLS.modalBody}{display:flex;flex-direction:column;gap:12px;min-width:0}
.${CLS.chips}{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.${CLS.section}{display:flex;flex-direction:column;gap:4px;min-width:0}
.${CLS.sectionLabel}{margin:0;font-size:11px;line-height:16px;font-weight:500;color:var(--dsw-alias-label-tertiary)}
.${CLS.sectionAction}{align-self:flex-start;margin-top:2px}
.${CLS.text}{margin:0;font-size:13px;line-height:20px;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary)}
.${CLS.pathList}{display:flex;flex-direction:column;gap:1px;min-width:0;margin:0;padding:0;list-style:none}
.${CLS.pathRow}{display:flex;align-items:center;gap:8px;width:100%;min-width:0;box-sizing:border-box;margin:0;padding:4px 8px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12px;line-height:18px;text-align:left;cursor:copy}
@media (hover:hover){.${CLS.pathRow}:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}
.${CLS.pathRow}:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.${CLS.pathRow}>:first-child{flex:1;min-width:0}
.${CLS.pathCopied}{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.commandList}{display:flex;flex-direction:column;gap:2px;min-width:0;margin:0;padding:0;list-style:none}
.${CLS.commandRow}{display:flex;align-items:flex-start;gap:6px;min-width:0}
.${CLS.commandText}{flex:1;min-width:0;box-sizing:border-box;padding:4px 8px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;line-height:17px}
.${CLS.hint}{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.${CLS.dispatchInput}{box-sizing:border-box;width:100%;min-height:120px;padding:8px 10px;border:0.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12px;line-height:18px;resize:vertical}
.${CLS.dispatchInput}:focus{outline:none;border-color:var(--dsw-alias-state-business-primary)}
.${CLS.sourceNote}{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
`

/**
 * Install the stylesheet once.
 * @returns the disposer that removes it (the browser half's unload).
 */
export function installBacklogStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  const existing = document.querySelector(`style[data-plugin-css=${JSON.stringify(STYLE_ELEMENT_ID)}]`)
  if (existing !== null) return () => {}
  const style = document.createElement('style')
  style.dataset.plugin = '@free-lzj/dsh-backlog'
  style.dataset.pluginCss = STYLE_ELEMENT_ID
  style.textContent = CSS
  document.head.appendChild(style)
  return () => {
    style.remove()
  }
}
