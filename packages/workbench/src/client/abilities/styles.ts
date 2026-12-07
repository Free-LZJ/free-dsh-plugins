/**
 * The Abilities page's one stylesheet: panel shell, counts and search line, the
 * failure banner, group headings, entries and the parameter list.
 *
 * A dynamically loaded browser half receives no stylesheet from the shell — the
 * Web client serves this package's `lib/client.js` and nothing else — so the
 * half carries its own copy and installs it once while the plugin is applied.
 *
 * The rules follow DSH's own style guide rather than inventing a look: every
 * colour is a `--dsw-alias-*` semantic token, neutral hairlines are `0.5px`,
 * radii come from `--dsw-radius-*`, and every `font-size` is paired with its
 * line-height. The controls themselves are the shared primitives — what is left
 * here is layout.
 *
 * @module @free-lzj/dsh-workbench/abilities/client/styles
 */

/** Class names the installed stylesheet defines. */
export const CLS = {
  panel: 'dsha-panel',
  header: 'dsha-header',
  headRow: 'dsha-head-row',
  title: 'dsha-title',
  counts: 'dsha-counts',
  search: 'dsha-search',
  banner: 'dsha-banner',
  bannerBody: 'dsha-banner-body',
  bannerTitle: 'dsha-banner-title',
  bannerList: 'dsha-banner-list',
  body: 'dsha-body',
  hint: 'dsha-hint',
  state: 'dsha-state',
  error: 'dsha-error',
  errorText: 'dsha-error-text',
  group: 'dsha-group',
  groupHead: 'dsha-group-head',
  groupTitle: 'dsha-group-title',
  groupCount: 'dsha-group-count',
  entries: 'dsha-entries',
  entry: 'dsha-entry',
  entryOff: 'dsha-entry-off',
  entryHead: 'dsha-entry-head',
  entryTitle: 'dsha-entry-title',
  badges: 'dsha-badges',
  entryId: 'dsha-entry-id',
  entrySummary: 'dsha-entry-summary',
  alternates: 'dsha-alternates',
  alternatesLabel: 'dsha-alternates-label',
  alternate: 'dsha-alternate',
  alternateId: 'dsha-alternate-id',
  alternateTitle: 'dsha-alternate-title',
  paramsToggle: 'dsha-params-toggle',
  params: 'dsha-params',
  param: 'dsha-param',
  paramName: 'dsha-param-name',
  paramType: 'dsha-param-type',
  paramFlag: 'dsha-param-flag',
  paramDescription: 'dsha-param-description',
} as const

/** The style element's identity, so a second apply does not add a second copy. */
const STYLE_ELEMENT_ID = '@free-lzj/dsh-workbench/abilities/panel.css'

/** The stylesheet. */
const CSS = `
.${CLS.panel}{box-sizing:border-box;display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.${CLS.header}{box-sizing:border-box;flex:none;display:flex;flex-direction:column;gap:8px;padding:14px 20px 12px;border-bottom:0.5px solid var(--dsw-alias-border-l3)}
.${CLS.headRow}{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:12px}
.${CLS.title}{margin:0;font-size:15px;line-height:22px;font-weight:500}
.${CLS.counts}{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.${CLS.search}{width:min(360px,100%)}
.${CLS.header} .${CLS.hint}{max-width:720px}
.${CLS.banner}{box-sizing:border-box;flex:none;display:flex;align-items:flex-start;gap:8px;padding:10px 20px;background:var(--dsw-alias-state-warn-tertiary);border-bottom:0.5px solid var(--dsw-alias-state-warn-secondary);color:var(--dsw-alias-state-warn-label)}
.${CLS.bannerBody}{display:flex;flex-direction:column;gap:2px;min-width:0}
.${CLS.bannerTitle}{margin:0;font-size:13px;line-height:20px;font-weight:500}
.${CLS.bannerList}{margin:0;padding-left:16px;font-size:12px;line-height:18px;word-break:break-all}
.${CLS.banner} .${CLS.hint}{color:var(--dsw-alias-state-warn-label)}
.${CLS.body}{box-sizing:border-box;flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:16px;padding:12px 20px 32px}
.${CLS.hint}{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary)}
.${CLS.state}{display:flex;flex-direction:column;align-items:flex-start;gap:6px;max-width:640px}
.${CLS.error}{display:flex;flex-direction:column;align-items:flex-start;gap:10px;max-width:640px}
.${CLS.errorText}{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-state-error-primary);word-break:break-all}
.${CLS.group}{display:flex;flex-direction:column;gap:2px}
.${CLS.groupHead}{width:100%;justify-content:flex-start;gap:6px;color:var(--dsw-alias-label-secondary)}
.${CLS.groupTitle}{font-size:13px;line-height:20px;font-weight:500}
.${CLS.groupCount}{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.${CLS.entries}{display:flex;flex-direction:column;margin:0;padding:0;list-style:none}
.${CLS.entry}{display:flex;flex-direction:column;gap:3px;padding:10px 6px 10px 10px;border-top:0.5px solid var(--dsw-alias-border-l2)}
.${CLS.entry}:first-child{border-top:0}
.${CLS.entryHead}{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:10px}
.${CLS.entryTitle}{margin:0;font-size:14px;line-height:22px;font-weight:500;color:var(--dsw-alias-label-primary);word-break:break-word}
.${CLS.badges}{display:flex;flex-wrap:wrap;align-items:center;gap:4px}
.${CLS.entryId}{margin:0;font-family:var(--ds-font-family-code);font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);word-break:break-all}
.${CLS.entrySummary}{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.${CLS.alternates}{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px;margin:0;font-size:12px;line-height:18px}
.${CLS.alternatesLabel}{color:var(--dsw-alias-label-tertiary)}
.${CLS.alternate}{display:flex;align-items:baseline;gap:4px}
.${CLS.alternateId}{font-family:var(--ds-font-family-code);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.${CLS.alternateTitle}{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.${CLS.entryOff} .${CLS.entryTitle}{font-weight:400;color:var(--dsw-alias-label-tertiary)}
.${CLS.entryOff} .${CLS.entrySummary}{color:var(--dsw-alias-label-tertiary)}
.${CLS.paramsToggle}{align-self:flex-start;margin-top:2px}
.${CLS.params}{display:flex;flex-direction:column;gap:2px;margin:2px 0 0;padding:0 0 0 12px;list-style:none;border-left:0.5px solid var(--dsw-alias-border-l3)}
.${CLS.param}{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 8px;font-size:12px;line-height:18px}
.${CLS.paramName}{font-family:var(--ds-font-family-code);color:var(--dsw-alias-label-primary)}
.${CLS.paramType}{color:var(--dsw-alias-label-tertiary)}
.${CLS.paramFlag}{color:var(--dsw-alias-label-secondary)}
.${CLS.paramDescription}{flex:1 1 240px;min-width:0;color:var(--dsw-alias-label-secondary)}
`

/**
 * Install the stylesheet once.
 * @returns the disposer that removes it (the browser half's unload).
 */
export function installStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  const existing = document.querySelector(`style[data-plugin-css=${JSON.stringify(STYLE_ELEMENT_ID)}]`)
  if (existing !== null) return () => {}
  const style = document.createElement('style')
  style.dataset.plugin = '@free-lzj/dsh-workbench'
  style.dataset.pluginCss = STYLE_ELEMENT_ID
  style.textContent = CSS
  document.head.appendChild(style)
  return () => {
    style.remove()
  }
}
