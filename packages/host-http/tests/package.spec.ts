/**
 * The package boundary: a Host library with no Loader row or browser half.
 *
 * @module @free-lzj/dsh-host-http/tests/package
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

/** Resolve one manifest export to the file it names. */
function exportPath(specifier: string): string | undefined {
  const path = manifest.exports[specifier]
  if (path === undefined) return undefined
  return typeof path === 'string' ? path : path.default
}

describe('host HTTP package', () => {
  it('is a library, not a Loader plugin', () => {
    expect(manifest.name).toBe('@free-lzj/dsh-host-http')
    expect(manifest.dsh).toBeUndefined()
    expect(manifest.main).toBe('lib/index.js')
    expect(exportPath('.')).toBe('./lib/index.js')
    expect(exportPath('./client')).toBeUndefined()
    expect(existsSync(new NodeURL('cordis.patch.yml', PACKAGE_ROOT))).toBe(false)
    expect(manifest.files).not.toContain('cordis.patch.yml')
    expect(manifest.files).not.toContain('lib/client.js')
  })

  it('ships one Host artifact with the shared guard names', () => {
    const entry = readFileSync(new NodeURL('lib/index.js', PACKAGE_ROOT), 'utf8')
    expect(entry).not.toContain('__ModuleLoader__')
    expect(entry).toContain('isSameOrigin')
    expect(entry).toContain('isMutationRequest')
    expect(entry).toContain('readJsonBody')
    expect(entry).toContain('respondJson')
  })
})
