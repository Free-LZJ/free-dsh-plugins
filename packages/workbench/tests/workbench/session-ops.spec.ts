/**
 * 会话端口：两个入口共用的那一份。
 *
 * 这里钉住三件容易改坏的事：归属跟着会话目录走（不是工作台专属目录）、
 * 建会话时就用 workspaceId 定好归属所以不必重挂、建失败要把这次新建的空工作区撤掉。
 *
 * @module @free-lzj/dsh-workbench/tests/workbench/session-ops
 */

import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RunLedger } from '../../src/runs/ledger.ts'
import {
  createSessionOps,
  type ControllerAgentLike,
  type SessionControllerLike,
  type SessionOps,
  type WorkspaceLike,
  type WorkspaceRegistryLike,
} from '../../src/workbench/session-ops.ts'

const roots: string[] = []

/** One scratch directory, remembered for cleanup. */
function scratch(prefix = 'dsh-workbench-session-ops-'): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)))
  roots.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Everything a spec needs to look at. */
interface Harness {
  readonly calls: string[]
  readonly ops: SessionOps
  readonly runs: RunLedger
}

/** What the fake host should be able to do. */
interface HarnessOptions {
  /** Path of a workspace the registry already has; omit to make it create one. */
  readonly existingWorkspace?: string
  /** Give the registry a remove verb so rollback can be observed. */
  readonly remove?: boolean
  /** Hide new sessions; omit to use the port default (true). */
  readonly hidden?: boolean
  /** The workbench own workspace root. */
  readonly workspaceRoot?: string
  /** Make the host fail while creating the session. */
  readonly failCreate?: boolean
  /** Leave the session controller out, like a deployment without one. */
  readonly withoutController?: boolean
}

/** Build one port over fake host services. */
function harness(options: HarnessOptions = {}): Harness {
  const calls: string[] = []
  const runs = new RunLedger({ home: scratch('dsh-workbench-session-home-'), debounceMs: 0 })
  const workspace: WorkspaceLike = {
    id: 'ws-1',
    ...(options.existingWorkspace === undefined ? {} : { path: options.existingWorkspace }),
    async attachSession(sessionId) {
      calls.push('attach:' + sessionId)
    },
  }
  const registry: WorkspaceRegistryLike = {
    async resolveByPath(path) {
      calls.push('resolve-path:' + path)
      return options.existingWorkspace === undefined ? undefined : workspace
    },
    async create(path) {
      calls.push('workspace:' + path)
      return workspace
    },
    ...(options.remove === true
      ? { async remove(id: string) { calls.push('remove:' + id) } }
      : {}),
  }
  const agent: ControllerAgentLike = {
    session: { id: 'session-1' },
    status: 'idle',
    followup: () => calls.push('followup'),
  }
  const controller: SessionControllerLike = {
    async create(request) {
      calls.push('create:' + (request.workspaceId ?? request.cwd ?? ''))
      if (options.failCreate === true) throw new Error('建会话失败')
      return { sessionId: 'session-1' }
    },
    async rename(request) {
      calls.push('rename:' + request.sessionId)
    },
    async resolveAgent(sessionId) {
      calls.push('resolve:' + sessionId)
      return { agent }
    },
  }
  const services = new Map<string, unknown>()
  if (options.withoutController !== true) services.set('sessionController', controller)
  services.set('workspaceRegistry', registry)
  const ops = createSessionOps({
    ctx: { get: (name) => services.get(name) },
    log: (line) => calls.push('log:' + line),
    runs,
    options: {
      ...(options.hidden === undefined ? {} : { hidden: () => options.hidden === true }),
      ...(options.workspaceRoot === undefined ? {} : { workspace: () => options.workspaceRoot }),
      origin: { source: 'open_session' },
    },
  })
  return { calls, ops, runs }
}

describe('createSession', () => {
  it('claims the workspace the session directory belongs to', async () => {
    const cwd = scratch()
    const { calls, ops, runs } = harness()
    const created = await ops.createSession({ cwd })
    expect(calls).toContain('resolve-path:' + cwd)
    expect(calls).toContain('workspace:' + cwd)
    expect(calls).toContain('create:ws-1')
    expect(created).toEqual({ sessionId: 'session-1', workspace: cwd, hidden: true })

    const row = runs.bySession('session-1')
    expect(row?.state).toBe('waiting')
    expect(row?.workspace).toBe('ws-1')
    expect(row?.cwd).toBe(cwd)
    expect(row?.hidden).toBe(true)
  })

  it('reuses a workspace the registry already has', async () => {
    const cwd = scratch()
    const { calls, ops } = harness({ existingWorkspace: cwd })
    await ops.createSession({ cwd })
    expect(calls).toContain('resolve-path:' + cwd)
    expect(calls).not.toContain('workspace:' + cwd)
    expect(calls).toContain('create:ws-1')
  })

  it('does not pin a workspace outside the workbench own root', async () => {
    const cwd = scratch()
    const { ops, runs } = harness({ workspaceRoot: scratch() })
    await ops.createSession({ cwd })
    expect(runs.bySession('session-1')?.hideWorkspace).toBeUndefined()
    expect(runs.hiddenWorkspaceIds()).toEqual([])
  })

  it('hides the workbench own workspace as a whole', async () => {
    const root = scratch('dsh-workbench-own-')
    const cwd = join(root, 'proj')
    const { ops, runs } = harness({ workspaceRoot: root })
    await ops.createSession({ cwd })
    expect(runs.bySession('session-1')?.hideWorkspace).toBe(true)
    expect(runs.hiddenWorkspaceIds()).toEqual(['ws-1'])
  })

  it('leaves the session in the sidebar when hiding is turned off', async () => {
    const cwd = scratch()
    const { ops, runs } = harness({ hidden: false })
    const created = await ops.createSession({ cwd })
    expect(created.hidden).toBe(false)
    expect(runs.bySession('session-1')?.hidden).toBeUndefined()
    expect(runs.hiddenSessionIds()).toEqual([])
  })

  it('removes the workspace it created when the session cannot be created', async () => {
    const cwd = scratch()
    const { calls, ops, runs } = harness({ remove: true, failCreate: true })
    await expect(ops.createSession({ cwd })).rejects.toThrow('建会话失败')
    expect(calls).toContain('remove:ws-1')
    expect(runs.list()).toEqual([])
  })

  it('says so when the deployment has no session controller', async () => {
    const { ops } = harness({ withoutController: true })
    await expect(ops.createSession({ cwd: scratch() })).rejects.toThrow('没有会话服务')
  })
})

describe('attachSession', () => {
  it('attaches to the session own directory, not the workbench own workspace', async () => {
    const cwd = scratch()
    const root = scratch()
    const { calls, ops } = harness({ existingWorkspace: cwd, workspaceRoot: root })
    await ops.attachSession(cwd, 'session-9')
    expect(calls).toContain('resolve-path:' + cwd)
    expect(calls).toContain('attach:session-9')
    expect(calls).not.toContain('workspace:' + root)
    expect(existsSync(cwd)).toBe(true)
  })

  it('does not attach again a session it already assigned while creating', async () => {
    const cwd = scratch()
    const { calls, ops } = harness({ existingWorkspace: cwd })
    await ops.createSession({ cwd })
    await ops.attachSession(cwd, 'session-1')
    expect(calls).not.toContain('attach:session-1')
  })

  it('trusts the ledger when this process did not create the session', async () => {
    const cwd = scratch()
    const { calls, ops, runs } = harness({ existingWorkspace: cwd })
    runs.record({
      kind: 'session',
      title: '上次启动的会话',
      sessionId: 'session-7',
      workspace: 'ws-1',
      origin: { source: 'session' },
    })
    await ops.attachSession(cwd, 'session-7')
    expect(calls).toContain('resolve-path:' + cwd)
    expect(calls).not.toContain('attach:session-7')
  })
})

describe('followup and rename', () => {
  it('moves the row to running once it has something to do', async () => {
    const cwd = scratch()
    const { calls, ops, runs } = harness()
    await ops.createSession({ cwd })
    expect(runs.bySession('session-1')?.state).toBe('waiting')
    await ops.followup('session-1', '开始吧', { kind: 'user' })
    expect(calls).toContain('followup')
    expect(runs.bySession('session-1')?.state).toBe('running')
  })

  it('renames the row it finds in the ledger, not only one it created', async () => {
    const { calls, ops, runs } = harness()
    runs.record({ kind: 'session', title: '旧标题', sessionId: 'session-stale', origin: { source: 'session' } })
    await ops.rename('session-stale', '新标题')
    expect(calls).toContain('rename:session-stale')
    expect(runs.bySession('session-stale')?.title).toBe('新标题')
  })
})
