/**
 * Workspace picker styles owned by this package. The source is a plain
 * TypeScript module because this build has no CSS Module pipeline; class names
 * are prefixed with `dshws-o-` and the stylesheet is injected by the plugin.
 *
 * @module @free-lzj/dsh-workspace-sidebar/client/workspace/WorkspacePickFlow.module.css.ts
 */

/** The stylesheet, injected once by `installWorkspaceStyles`. */
export const cssText: string = ".dshws-o-modalAction {\n  min-width: 72px;\n}\n\n.dshws-o-modalError,\n.dshws-o-menuStatus {\n  margin-top: 8px;\n  font-size: 12px;\n  line-height: 18px;\n}\n\n.dshws-o-modalError {\n  color: var(--dsw-alias-state-error-primary);\n}\n\n.dshws-o-menuStatus,\n.dshws-o-pathSuffix {\n  color: var(--dsw-alias-label-secondary);\n}\n\n\n.dshws-o-disambiguated {\n  display: flex;\n  gap: 4px;\n  min-width: 0;\n}\n\n.dshws-o-title,\n.dshws-o-pathSuffix {\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n.dshws-o-pathSuffix {\n  flex: none;\n  max-width: 75%;\n}"

/** Stable class-name map (the shell never sees the original hashed names). */
const css = {
  "disambiguated": "dshws-o-disambiguated",
  "menuStatus": "dshws-o-menuStatus",
  "modalAction": "dshws-o-modalAction",
  "modalError": "dshws-o-modalError",
  "pathSuffix": "dshws-o-pathSuffix",
  "title": "dshws-o-title",
} as const

export default css
