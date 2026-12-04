// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { WorkspaceBrowserInjected as DshWorkspaceBrowserInjected } from '@deepseek-ai/dsh-client-ui-workspace/client'
import '@deepseek-ai/dsh-client-locale/client'
import '@deepseek-ai/dsh-client-ui-renderer/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import { SIDEBAR_PRIORITY } from '../src/protocol.ts'
import { WorkspaceBrowser } from '../src/client/workspace/WorkspaceBrowser.tsx'
import type { WorkspaceActionRequest, WorkspaceBrowserInjected, WorkspaceShortcutState } from '../src/client/workspace/contract.ts'

function clientModule<T>(id: string): T {
  const table = (globalThis as unknown as { __DSH_TEST_MODULES__: { get(id: string): unknown } }).__DSH_TEST_MODULES__
  const found = table.get(id)
  if (found === undefined) throw new Error(`module table has no ${id}`)
  return found as T
}

const renderer = clientModule<typeof import('@deepseek-ai/dsh-client-ui-renderer/client')>('@deepseek-ai/dsh-client-ui-renderer')
const localeModule = clientModule<typeof import('@deepseek-ai/dsh-client-locale/client')>('@deepseek-ai/dsh-client-locale')
type Slots = InstanceType<typeof renderer.SlotRegistry>
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function bench(): Promise<{ ctx: Context; slots: Slots }> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(renderer.SlotRegistry).await()
  const locale = new localeModule.LocaleRuntime(ctx)
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  const slots = ctx.get('slots') as Slots
  slots.register({
    name: 'root',
    children: { 'sidebar.workspaces': { kind: 'single', scope: 'root' } },
  } as never, () => null)
  return { ctx, slots }
}

function hostBrowser(slots: Slots) {
  const shortcuts = createSnapshotStore<WorkspaceShortcutState>({
    searchRequest: 0, addRequested: false, directoryBusy: false, renameTarget: null,
  })
  const actionRequest = createSnapshotStore<WorkspaceActionRequest | null>(null)
  const face = {
    hooks: { workspaceShortcuts: shortcuts, workspaceActionRequest: actionRequest },
    requestSessionRename: (sessionId: string, currentTitle: string) => {
      shortcuts.set({ ...shortcuts.getSnapshot(), renameTarget: { sessionId, currentTitle } })
    },
    requestSearch: () => { shortcuts.set({ ...shortcuts.getSnapshot(), searchRequest: shortcuts.getSnapshot().searchRequest + 1 }) },
    settleWorkspaceAction: () => { actionRequest.set(null) },
    renameWorkspace: vi.fn(async () => undefined),
    deleteWorkspace: vi.fn(async () => undefined),
  } as unknown as DshWorkspaceBrowserInjected
  const children = { 'sidebar.workspaces.session.row.action': { kind: 'list', scope: 'root' } } as const
  const stop = slots.register({
    name: 'sidebar.workspaces', locale: 'workspace', children, inject: () => face,
  } as never, () => null)
  return { face, shortcuts, actionRequest, children, stop }
}

function workspaceFace(slots: Slots): WorkspaceBrowserInjected {
  const entry = slots.entries('sidebar.workspaces').find(candidate => candidate.component === WorkspaceBrowser)
  if (entry?.inject === undefined) throw new Error('workspace browser did not mount')
  return entry.inject() as unknown as WorkspaceBrowserInjected
}

describe('侧边栏沿用宿主动作状态', () => {
  it('双击改名、菜单请求和快捷键共用宿主的源，保留子槽权限', async () => {
    const { ctx, slots } = await bench()
    const original = hostBrowser(slots)
    await ctx.plugin({ inject, apply }).await()
    await vi.waitFor(() => expect(slots.entries('sidebar.workspaces')).toHaveLength(2))
    const mounted = slots.entries('sidebar.workspaces').find(entry => entry.component === WorkspaceBrowser)
    expect(mounted?.options.priority).toBe(SIDEBAR_PRIORITY)
    const face = workspaceFace(slots)
    expect(face.requestSessionRename).toBe(original.face.requestSessionRename)
    face.requestSessionRename('s1' as never, 'Old title')
    expect(original.shortcuts.getSnapshot().renameTarget).toEqual({ sessionId: 's1', currentTitle: 'Old title' })
    expect(face.hooks.workspaceShortcuts).toBe(original.face.hooks.workspaceShortcuts)
    original.face.requestSearch()
    expect(face.hooks.workspaceShortcuts.getSnapshot().searchRequest).toBe(1)

    const request: WorkspaceActionRequest = { action: 'delete', workspaceId: 'w1' as never, displayTitle: 'Repo', storedTitle: 'Repo' }
    original.actionRequest.set(request)
    expect(face.hooks.workspaceActionRequest.getSnapshot()).toBe(request)
    expect(face.renameWorkspace).toBe(original.face.renameWorkspace)
    expect(face.deleteWorkspace).toBe(original.face.deleteWorkspace)
    face.settleWorkspaceAction()
    expect(original.actionRequest.getSnapshot()).toBeNull()
    expect(slots.entries('sidebar.workspaces')[0]?.children).toBe(original.children)
  })

  it('等待官方入口出现，热重载后使用新一代动作', async () => {
    const { ctx, slots } = await bench()
    await ctx.plugin({ inject, apply }).await()
    expect(slots.entries('sidebar.workspaces')).toHaveLength(0)
    const first = hostBrowser(slots)
    await vi.waitFor(() => expect(slots.entries('sidebar.workspaces')).toHaveLength(2))
    expect(workspaceFace(slots).requestSessionRename).toBe(first.face.requestSessionRename)
    first.stop()
    await vi.waitFor(() => expect(slots.entries('sidebar.workspaces')).toHaveLength(0))
    const next = hostBrowser(slots)
    await vi.waitFor(() => expect(slots.entries('sidebar.workspaces')).toHaveLength(2))
    expect(workspaceFace(slots).requestSessionRename).toBe(next.face.requestSessionRename)
  })

  it('插件卸载后恢复官方入口，不销毁共享状态', async () => {
    const { ctx, slots } = await bench()
    const original = hostBrowser(slots)
    const plugin = ctx.plugin({ inject, apply })
    await plugin.await()
    await vi.waitFor(() => expect(slots.entries('sidebar.workspaces')).toHaveLength(2))
    workspaceFace(slots).requestSessionRename('s1' as never, 'Title')
    await plugin.dispose()
    expect(slots.entries('sidebar.workspaces')).toHaveLength(1)
    expect(original.shortcuts.getSnapshot().renameTarget?.sessionId).toBe('s1')
  })
})
