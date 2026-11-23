/**
 * The extension ships inside this package, so the Host has to put it somewhere a
 * browser can load. These tests pin the two guards that keep that copy from
 * doing damage: an up-to-date target is left alone (the browser watches the
 * directory), and a directory holding a different extension is never touched.
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { deployExtension, extensionTargetDir } from '../src/extension.ts'

/** Temporary directories made by a test, removed afterwards. */
const made: string[] = []

/**
 * Create one throwaway directory.
 * @param name - a suffix that says what the directory holds.
 * @returns its absolute path.
 */
async function tempDir(name: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `dsh-browser-use-${name}-`))
  made.push(dir)
  return dir
}

/**
 * Write an extension-shaped directory: a manifest plus one file that proves the
 * tree was copied rather than only the manifest.
 * @param root - the directory to fill.
 * @param name - the extension name in the manifest.
 * @param version - the manifest version.
 */
async function writeBundle(root: string, name: string, version: string): Promise<void> {
  await mkdir(join(root, 'icon'), { recursive: true })
  await writeFile(join(root, 'manifest.json'), JSON.stringify({ manifest_version: 3, name, version }), 'utf8')
  await writeFile(join(root, 'background.js'), 'console.log("background")\n', 'utf8')
  await writeFile(join(root, 'icon', 'logo.png'), 'png', 'utf8')
}

afterEach(async () => {
  await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('extensionTargetDir', () => {
  it('unpacks under the home directory by default', () => {
    const previous = process.env['DSH_BROWSER_USE_EXTENSION_DIR']
    delete process.env['DSH_BROWSER_USE_EXTENSION_DIR']
    try {
      expect(extensionTargetDir('C:\\Users\\someone')).toBe(
        join('C:\\Users\\someone', '.bsk', 'extension-fork'),
      )
    } finally {
      if (previous !== undefined) process.env['DSH_BROWSER_USE_EXTENSION_DIR'] = previous
    }
  })

  it('honours the directory override', () => {
    const previous = process.env['DSH_BROWSER_USE_EXTENSION_DIR']
    process.env['DSH_BROWSER_USE_EXTENSION_DIR'] = join(tmpdir(), 'elsewhere')
    try {
      expect(extensionTargetDir()).toBe(join(tmpdir(), 'elsewhere'))
    } finally {
      if (previous === undefined) delete process.env['DSH_BROWSER_USE_EXTENSION_DIR']
      else process.env['DSH_BROWSER_USE_EXTENSION_DIR'] = previous
    }
  })
})

describe('deployExtension', () => {
  it('copies the whole bundle into an empty target', async () => {
    const bundle = await tempDir('bundle')
    const target = join(await tempDir('target'), 'extension-fork')
    await writeBundle(bundle, 'BrowserSkill', '0.5.1')

    const result = await deployExtension({ bundle, target })

    expect(result).toEqual({ outcome: 'deployed', target, version: '0.5.1' })
    expect(JSON.parse(await readFile(join(target, 'manifest.json'), 'utf8'))).toMatchObject({ version: '0.5.1' })
    // A stray file would mean the tree was not copied, only the manifest.
    expect(await readFile(join(target, 'icon', 'logo.png'), 'utf8')).toBe('png')
  })

  it('reports a missing bundle instead of creating an empty target', async () => {
    const target = join(await tempDir('target'), 'extension-fork')

    const result = await deployExtension({ bundle: join(tmpdir(), 'dsh-browser-use-no-such-bundle'), target })

    expect(result.outcome).toBe('missing-bundle')
    await expect(readFile(join(target, 'manifest.json'), 'utf8')).rejects.toThrow()
  })

  it('leaves an up-to-date copy alone', async () => {
    const bundle = await tempDir('bundle')
    const target = await tempDir('target')
    await writeBundle(bundle, 'BrowserSkill', '0.5.1')
    await writeBundle(target, 'BrowserSkill', '0.5.1')
    // A marker the deploy would wipe: touching the directory restarts the
    // extension in the browser for no reason.
    await writeFile(join(target, 'marker'), 'kept', 'utf8')

    const result = await deployExtension({ bundle, target })

    expect(result.outcome).toBe('current')
    expect(await readFile(join(target, 'marker'), 'utf8')).toBe('kept')
  })

  it('replaces an older copy of the same extension', async () => {
    const bundle = await tempDir('bundle')
    const target = await tempDir('target')
    await writeBundle(bundle, 'BrowserSkill', '0.5.1')
    await writeBundle(target, 'BrowserSkill', '0.5.0')
    await writeFile(join(target, 'stale.js'), 'old', 'utf8')

    const result = await deployExtension({ bundle, target })

    expect(result).toEqual({ outcome: 'deployed', target, version: '0.5.1' })
    await expect(readFile(join(target, 'stale.js'), 'utf8')).rejects.toThrow()
  })

  it('refuses to overwrite a directory holding another extension', async () => {
    const bundle = await tempDir('bundle')
    const target = await tempDir('target')
    await writeBundle(bundle, 'BrowserSkill', '0.5.1')
    await writeBundle(target, 'SomebodyElsesExtension', '1.0.0')

    const result = await deployExtension({ bundle, target })

    expect(result.outcome).toBe('foreign-target')
    expect(JSON.parse(await readFile(join(target, 'manifest.json'), 'utf8'))).toMatchObject({
      name: 'SomebodyElsesExtension',
    })
  })
})
