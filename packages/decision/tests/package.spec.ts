import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, realpath, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

it('the shipped single-file library opens an existing SQLite store without build-directory chunks', async () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-decision-payload-')))
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { files: string[]; dependencies: Record<string, string> }
  expect(manifest.files).toContain('lib/index.js')
  await mkdir(join(dir, 'lib'))
  await mkdir(join(dir, 'node_modules'))
  await copyFile(join(root, 'lib/index.js'), join(dir, 'lib/index.js'))
  await copyFile(join(root, 'package.json'), join(dir, 'package.json'))
  for (const name of Object.keys(manifest.dependencies)) {
    const target = await realpath(join(root, 'node_modules', name))
    await symlink(target, join(dir, 'node_modules', name), process.platform === 'win32' ? 'junction' : 'dir')
  }
  const script = `
    import assert from 'node:assert/strict';
    import { mkdirSync } from 'node:fs';
    import { DatabaseSync } from 'node:sqlite';
    import { TaskEngine, openTaskStore } from './lib/index.js';
    mkdirSync('state');
    const store = await openTaskStore({ dir: 'state', file: 'state/tasks.json', log() {} });
    assert.equal(store.kind, 'sqlite');
    await store.store.create({ id: 'kept', key: 'kept', connector: 'fake', triggerId: 'fake:a', title: 'kept',
      at: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', phase: { phase: 'queued' },
      handling: { kind: 'unseen' }, nodes: [], event: { type: 'fake.a', source: 'fake', payload: {} }, vars: {} });
    const engine = new TaskEngine({ home: 'state' });
    await engine.start();
    assert.equal(engine.view().tasks[0].id, 'kept');
    engine.stop();
  `
  await expect(promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], { cwd: dir, windowsHide: true })).resolves.toBeDefined()
})
