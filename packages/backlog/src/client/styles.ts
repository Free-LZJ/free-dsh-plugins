/**
 * The backlog's own stylesheet.
 *
 * A dynamically loaded browser half receives no stylesheet from the shell: the
 * Web client serves this package's `lib/client.js` and nothing else, so the
 * panel carries its own copy and installs it once while the plugin is applied.
 *
 * The rules follow DSH's style guide: colours are `--dsw-alias-*` semantic
 * tokens, radii come from the shared scale, hairlines are `0.5px`, and font
 * sizes always travel with their line height. Nothing here paints a surface the
 * workbench already owns — this panel is content inside the workbench's frame.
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
  add: 'dshb-add',
  addRow: 'dshb-add-row',
  input: 'dshb-input',
  kind: 'dshb-kind',
  addButton: 'dshb-add-button',
  list: 'dshb-list',
  item: 'dshb-item',
  itemDone: 'dshb-item-done',
  check: 'dshb-check',
  body: 'dshb-body',
  titleRow: 'dshb-title-row',
  title: 'dshb-title',
  tag: 'dshb-tag',
  meta: 'dshb-meta',
  detail: 'dshb-detail',
  field: 'dshb-field',
  fieldLabel: 'dshb-field-label',
  code: 'dshb-code',
  codeRow: 'dshb-code-row',
  actions: 'dshb-actions',
  action: 'dshb-action',
  danger: 'dshb-danger',
  empty: 'dshb-empty',
  error: 'dshb-error',
} as const

/** Id stamped on the style element, so a second mount does not add a copy. */
const STYLE_ELEMENT_ID = 'dsh-backlog'

/** The stylesheet itself. */
const CSS = `
.${CLS.root}{display:flex;flex-direction:column;gap:12px;padding:16px 20px 24px;height:100%;min-height:0;box-sizing:border-box;overflow:auto;color:var(--dsw-alias-text-primary);font-size:13px;line-height:20px}
.${CLS.head}{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.${CLS.heading}{font-size:14px;line-height:22px;font-weight:600;margin:0}
.${CLS.count}{font-size:12px;line-height:18px;color:var(--dsw-alias-text-secondary)}
.${CLS.tabs}{display:flex;gap:4px;margin-left:auto}
.${CLS.tab}{appearance:none;border:0;background:transparent;color:var(--dsw-alias-text-secondary);font:inherit;font-size:12px;line-height:18px;padding:4px 10px;border-radius:8px;cursor:pointer}
.${CLS.tab}:hover{background:var(--dsw-alias-bg-secondary)}
.${CLS.tabActive}{color:var(--dsw-alias-text-primary);background:var(--dsw-alias-bg-secondary);font-weight:600}
.${CLS.add}{display:flex;flex-direction:column;gap:6px}
.${CLS.addRow}{display:flex;gap:8px;align-items:flex-start}
.${CLS.input}{flex:1;min-width:0;box-sizing:border-box;border:0.5px solid var(--dsw-alias-border-secondary);border-radius:8px;background:var(--dsw-alias-bg-primary);color:var(--dsw-alias-text-primary);font:inherit;font-size:13px;line-height:20px;padding:6px 10px;resize:vertical}
.${CLS.input}:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.${CLS.kind}{box-sizing:border-box;border:0.5px solid var(--dsw-alias-border-secondary);border-radius:8px;background:var(--dsw-alias-bg-primary);color:var(--dsw-alias-text-primary);font:inherit;font-size:12px;line-height:18px;padding:7px 8px;cursor:pointer}
.${CLS.addButton}{appearance:none;border:0;border-radius:8px;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-text-on-brand);font:inherit;font-size:12px;line-height:18px;padding:7px 14px;cursor:pointer}
.${CLS.addButton}:disabled{opacity:.5;cursor:default}
.${CLS.list}{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none}
.${CLS.item}{display:flex;gap:10px;padding:10px 12px;border:0.5px solid var(--dsw-alias-border-secondary);border-radius:12px;background:var(--dsw-alias-bg-primary)}
.${CLS.itemDone}{opacity:.62}
.${CLS.check}{margin-top:3px;flex:none;width:16px;height:16px;cursor:pointer;accent-color:var(--dsw-alias-brand-primary)}
.${CLS.body}{display:flex;flex-direction:column;gap:4px;flex:1;min-width:0}
.${CLS.titleRow}{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.${CLS.title}{font-size:13px;line-height:20px;font-weight:500;word-break:break-word}
.${CLS.itemDone} .${CLS.title}{text-decoration:line-through}
.${CLS.tag}{font-size:11px;line-height:16px;padding:0 6px;border-radius:6px;background:var(--dsw-alias-bg-secondary);color:var(--dsw-alias-text-secondary);white-space:nowrap}
.${CLS.meta}{font-size:11px;line-height:16px;color:var(--dsw-alias-text-tertiary)}
.${CLS.detail}{font-size:12px;line-height:18px;color:var(--dsw-alias-text-secondary);white-space:pre-wrap;word-break:break-word}
.${CLS.field}{display:flex;gap:6px;font-size:12px;line-height:18px;align-items:baseline}
.${CLS.fieldLabel}{color:var(--dsw-alias-text-tertiary);flex:none}
.${CLS.codeRow}{display:flex;gap:6px;align-items:center;min-width:0}
.${CLS.code}{font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;line-height:16px;background:var(--dsw-alias-bg-secondary);border-radius:6px;padding:1px 6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:min(56ch,100%);cursor:copy;border:0;color:inherit}
.${CLS.actions}{display:flex;gap:4px;margin-left:auto;align-items:flex-start}
.${CLS.action}{appearance:none;border:0;background:transparent;color:var(--dsw-alias-text-secondary);font:inherit;font-size:12px;line-height:18px;padding:2px 8px;border-radius:6px;cursor:pointer;white-space:nowrap}
.${CLS.action}:hover{background:var(--dsw-alias-bg-secondary);color:var(--dsw-alias-text-primary)}
.${CLS.danger}:hover{color:var(--dsw-alias-danger-text,#b42318)}
.${CLS.empty}{padding:24px 0;color:var(--dsw-alias-text-tertiary);font-size:12px;line-height:18px;text-align:center}
.${CLS.error}{color:var(--dsw-alias-danger-text,#b42318);font-size:12px;line-height:18px}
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
