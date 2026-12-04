/**
 * Load the optional flow-bearing pages without putting them in the eager client
 * module-table entry.
 *
 * The production bundle reaches `require.async`: its chunk is fetched and
 * registered by the shell only when a page is opened. Source tests use the
 * variable dynamic import instead.
 *
 * @module @free-lzj/dsh-workbench/client/flow-loader
 */

/** The page components exported by the optional module. */
export interface FlowPages {
  readonly BoardPage: typeof import('./workbench/board.tsx').BoardPage
  readonly RulesView: typeof import('./rules.tsx').RulesView
}

/** The async half of the module-table require. */
interface AsyncRequire {
  async(specifier: string): Promise<FlowPages>
}

declare const require: Partial<AsyncRequire> | undefined

/**
 * Load the board and rules pages.
 * @returns the optional module exports.
 */
export async function loadFlowPages(): Promise<FlowPages> {
  const asyncRequire = typeof require === 'undefined' ? undefined : require.async
  if (asyncRequire !== undefined) return await asyncRequire.call(require, './client.flow-pages.js')
  const specifier = './flow-pages.tsx'
  return await import(/* @vite-ignore */ specifier) as FlowPages
}
