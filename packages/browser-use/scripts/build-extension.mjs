/**
 * Build the fork of the browser extension and stage it inside this package.
 *
 * `vendor/browser-skill` is not part of the pnpm workspace, so its wxt build is
 * not covered by the root `pnpm run build` — and the extension is not a lib
 * artifact either, it is a browser bundle a person loads by hand. Keeping the
 * staging step here means the published package ships exactly the fork that
 * matches the code in this repository, with no copy-paste step.
 *
 * Not part of `build`: this needs the vendor checkout's own dependencies
 * (`pnpm install` inside `vendor/browser-skill`), which a plugin user never has.
 */

import { spawnSync } from 'node:child_process'
import { cp, mkdir, rm } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(here, '..')
const vendorRoot = join(packageRoot, '..', '..', 'vendor', 'browser-skill')
const built = join(vendorRoot, 'apps', 'extension', 'dist', 'chrome-mv3')
const staged = join(packageRoot, 'extension')

/**
 * Run one shell command in the vendor checkout, failing the build on a non-zero exit.
 *
 * One string plus `shell`: on Windows the pnpm entry point is a `.cmd`, which
 * Node refuses to spawn without a shell, and passing arguments alongside a shell
 * is deprecated (they would be concatenated, not escaped).
 * @param command - the full command line.
 * @param cwd - the directory to run it in.
 */
function run(command, cwd) {
  const result = spawnSync(command, { cwd, stdio: 'inherit', shell: true })
  if (result.status !== 0) {
    throw new Error(`\`${command}\` failed with exit code ${result.status}`)
  }
}

run('pnpm --filter @browser-skill/extension build', vendorRoot)

// Replace rather than merge: a renamed or removed file must disappear here too,
// or "load unpacked" would keep serving a file this build no longer contains.
await rm(staged, { recursive: true, force: true })
await mkdir(staged, { recursive: true })
await cp(built, staged, { recursive: true })

console.log(`browser-use: extension staged at ${relative(packageRoot, staged)} from ${relative(vendorRoot, built)}`)
