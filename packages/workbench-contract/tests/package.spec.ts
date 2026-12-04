/**
 * The package boundary: a library with one inlinable artifact and no Loader row.
 *
 * @module @free-lzj/dsh-workbench-contract/tests/package
 */

import { existsSync, readFileSync } from 'node:fs'
import { URL as NodeURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const PACKAGE_ROOT = new NodeURL('../', import.meta.url)

interface Manifest {
  readonly name: string
  readonly main: string
  readonly exports: Readonly<Record<string, string | { readonly default?: string }>>
  readonly files: readonly string[]
  readonly dsh?: unknown
}

const manifest = JSON.parse(readFileSync(new NodeURL('package.json', PACKAGE_ROOT), 'utf8')) as Manifest

/** Read one built artifact. @returns its text, or undefined before a build. */
function read(relative: string): string | undefined {
  try {
    return readFileSync(new NodeURL(relative, PACKAGE_ROOT), 'utf8')
  } catch {
    return undefined
  }
}

const entry = read('lib/index.js')

/** Resolve one manifest export to the file it names. */
function exportPath(specifier: string): string | undefined {
  const path = manifest.exports[specifier]
  if (path === undefined) return undefined
  return typeof path === 'string' ? path : path.default
}

describe('workbench contract package', () => {
  it('is a library, not a Loader plugin', () => {
    expect(manifest.name).toBe('@free-lzj/dsh-workbench-contract')
    expect(manifest.dsh).toBeUndefined()
    expect(manifest.main).toBe('lib/index.js')
    expect(exportPath('.')).toBe('./lib/index.js')
    expect(existsSync(new NodeURL('cordis.patch.yml', PACKAGE_ROOT))).toBe(false)
    expect(manifest.files).not.toContain('cordis.patch.yml')
  })

  it.skipIf(entry === undefined)('ships an inlinable runtime module', () => {
    const text = entry as string
    expect(text).not.toContain('__ModuleLoader__')
    expect(text).not.toMatch(/\bfrom\s+['"][^.'"]/)
    expect(text).not.toMatch(/\brequire\(/)
    expect(text).toContain('WORKBENCH_SERVICE')
    expect(text).toContain('useWorkbenchPanel')
    expect(text).toContain('workbenchService')
  })
})
