/**
 * Ship the browser extension with the plugin, and put it where a person can load it.
 *
 * The extension is not on any store: the fork in `vendor/browser-skill` is what
 * makes "borrow a tab" keep the page in your own window, and installing this npm
 * package is supposed to be enough. So the build writes the unpacked extension
 * into `extension/` (shipped through `files`), and the first Host start copies it
 * to a stable directory the person can paste into the browser's "load unpacked"
 * picker.
 *
 * Two rules shape the copy:
 * - Never overwrite a directory that is not ours. If the target has a manifest
 *   with a different extension name, it belongs to something else and is left
 *   alone.
 * - Never rewrite an up-to-date copy. Chrome/Edge watch the loaded directory, so
 *   touching it on every start would only restart the extension for nothing.
 *
 * @module @free-lzj/dsh-browser-use/extension
 */

import { cp, mkdir, readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Where the extension lives inside the published package (built, not committed). */
export const EXTENSION_BUNDLE = fileURLToPath(new URL('../extension/', import.meta.url))

/**
 * The stable directory a person loads in `edge://extensions`.
 *
 * Resolved rather than templated: the path is pasted into a native file picker,
 * which expands no environment variables.
 * `DSH_BROWSER_USE_EXTENSION_DIR` overrides it: a machine that already keeps the
 * unpacked extension somewhere else (or a test) should not have a second copy
 * appear under the home directory.
 * @param home - the user's home directory, injectable for tests.
 * @returns the absolute directory the extension is unpacked to.
 */
export function extensionTargetDir(home: string = homedir()): string {
  return process.env['DSH_BROWSER_USE_EXTENSION_DIR'] ?? join(home, '.bsk', 'extension-fork')
}

/** What a deploy attempt did, so the caller can say the right thing once. */
export type ExtensionDeployOutcome =
  /** A copy was written; the person may have to reload it in the browser. */
  | 'deployed'
  /** The target already holds this exact build. */
  | 'current'
  /** This install has no `extension/` — a source checkout before the extension build. */
  | 'missing-bundle'
  /** The target directory holds a different extension; left untouched. */
  | 'foreign-target'
  /** The copy failed; `detail` says why. */
  | 'failed'

/** The result of {@link deployExtension}. */
export interface ExtensionDeployResult {
  readonly outcome: ExtensionDeployOutcome
  readonly target: string
  /** Version of the bundled build, when one was readable. */
  readonly version?: string
  /** Failure text, only for `failed`. */
  readonly detail?: string
}

/** The fields this module reads out of an extension manifest. */
interface ManifestIdentity {
  readonly name: string
  readonly version: string
}

/**
 * Read `name` and `version` from a manifest, or nothing when it is absent or
 * unreadable — both mean "no usable extension here".
 * @param path - the `manifest.json` path.
 * @returns the identity, or undefined.
 */
async function readManifest(path: string): Promise<ManifestIdentity | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const { name, version } = parsed as Record<string, unknown>
    if (typeof name !== 'string' || typeof version !== 'string') return undefined
    return { name, version }
  } catch {
    return undefined
  }
}

/**
 * Copy the bundled extension to the directory the browser loads it from.
 *
 * Idempotent and safe to call on every start: see the module comment for the two
 * guards.
 * @param options - bundle and target overrides, both defaulted for production.
 * @returns what was done, for logging and for tests.
 */
export async function deployExtension(
  options: { readonly bundle?: string; readonly target?: string } = {},
): Promise<ExtensionDeployResult> {
  const bundle = options.bundle ?? EXTENSION_BUNDLE
  const target = options.target ?? extensionTargetDir()
  const source = await readManifest(join(bundle, 'manifest.json'))
  if (source === undefined) return { outcome: 'missing-bundle', target }

  const existing = await readManifest(join(target, 'manifest.json'))
  if (existing !== undefined && existing.name !== source.name) {
    return { outcome: 'foreign-target', target, version: source.version }
  }
  if (existing !== undefined && existing.version === source.version) {
    return { outcome: 'current', target, version: source.version }
  }

  try {
    // Chrome keeps an open handle on the old files, so replace the tree rather
    // than copying over it: a half-updated extension is worse than a stale one.
    await rm(target, { recursive: true, force: true })
    await mkdir(dirname(target), { recursive: true })
    await cp(bundle, target, { recursive: true })
    return { outcome: 'deployed', target, version: source.version }
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error)
    return { outcome: 'failed', target, version: source.version, detail }
  }
}
