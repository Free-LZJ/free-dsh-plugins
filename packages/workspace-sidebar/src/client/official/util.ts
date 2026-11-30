/**
 * The pure helpers the forked ui-workspace sources import from sibling
 * packages, inlined here so this bundle depends on nothing outside the
 * shell's module table (the two upstream packages are browser-safe folds, not
 * services, so inlining them changes no behavior).
 *
 * Sources: `@deepseek-ai/dsh-util-values` (assertNever),
 * `@deepseek-ai/dsh-util-workspace-path` (workspaceTitleOf,
 * abbreviateHomePath), `@deepseek-ai/dsh-api-workspace-controller/default-workspace`
 * (DEFAULT_WORKSPACE_DIRECTORY, workspaceDisplayTitle) — all from DeepSeek
 * Harness 0.2.2-rc.5.
 *
 * @module @free-lzj/dsh-workspace-sidebar/client/official/util
 */

/** Closed-union backstop: unreachable for a well-typed value. */
export function assertNever(value: never): never {
  throw new Error('unexpected value: ' + String(value))
}

/**
 * Leaf directory name of the first-use Workspace under
 * `<Documents>/deepseek-harness`. The registry derives the initial title from
 * this same segment, which is the title {@link workspaceDisplayTitle}
 * recognizes as automatic.
 */
export const DEFAULT_WORKSPACE_DIRECTORY = 'default-workspace'

/**
 * The text one Workspace is labeled with: the automatic first-use title reads
 * as the caller's localized default name, every other title verbatim.
 * @param title - stored Workspace title.
 * @param localizedDefault - the default Workspace name in the active language.
 * @returns the title to display.
 */
export function workspaceDisplayTitle(title: string, localizedDefault: string): string {
  return title === DEFAULT_WORKSPACE_DIRECTORY ? localizedDefault : title
}

/**
 * Read the final non-empty segment of a Workspace path for display.
 * @param path - Workspace directory path using POSIX or Windows separators.
 * @returns the final segment, or an empty string for a separator-only path.
 */
export function workspaceTitleOf(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '')
  const separator = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return trimmed.slice(separator + 1)
}

/** Whether a path uses a Windows drive or UNC prefix. */
function isWindowsStylePath(value: string): boolean {
  return /^[A-Za-z]:[/\\]/.test(value) || value.startsWith('\\\\')
}

/**
 * Abbreviate a POSIX home directory for display.
 * @param path - absolute or already-short display path.
 * @param home - Host account home; absent skips abbreviation.
 * @returns `~` or `~/…` for the POSIX home and its descendants, otherwise the path.
 */
export function abbreviateHomePath(path: string, home?: string): string {
  if (home === undefined || home === '') return path
  if (isWindowsStylePath(path) || isWindowsStylePath(home)) return path
  const root = home.replace(/\/+$/, '')
  if (root === '' || root === '/') return path
  if (path.replace(/\/+$/, '') === root) return '~'
  if (path.startsWith(root + '/')) return '~' + path.slice(root.length)
  return path
}
