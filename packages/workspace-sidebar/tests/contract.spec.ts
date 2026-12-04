import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { WorkspaceBrowserInjected as DshWorkspaceBrowserInjected } from '@deepseek-ai/dsh-client-ui-workspace/client'
import { NS, SIDEBAR_PRIORITY } from '../src/protocol.ts'

type PackageJson = {
  peerDependencies: Record<string, string>
  devDependencies: Record<string, string>
  dsh: {
    client: {
      platform: string
      inject: string[]
    }
  }
}

const SUPPORTED_DSH_VERSION = '0.2.2-rc.5'
const CLIENT_INJECTS = [
  '@deepseek-ai/dsh-api-session-controller',
  '@deepseek-ai/dsh-api-workspace-controller',
  '@deepseek-ai/dsh-client-locale',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-layout',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-renderer',
  '@deepseek-ai/dsh-client-ui-session',
  '@deepseek-ai/dsh-client-ui-sidebar',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-workspace',
].sort()
const PEER_PACKAGES = [...CLIENT_INJECTS, '@deepseek-ai/dsh-host-webserver'].sort()

type DshApiKey = keyof Pick<
  DshWorkspaceBrowserInjected,
  | 'settleWorkspaceAction'
  | 'requestSearch'
  | 'requestAddWorkspace'
  | 'closeAddWorkspace'
  | 'setDirectoryBusy'
  | 'startSession'
  | 'open'
  | 'searchSessions'
  | 'searchResultLimit'
  | 'requestSessionRename'
  | 'notifyArchivedNotOpenable'
  | 'renameWorkspace'
  | 'deleteWorkspace'
  | 'insertWorkspaceBefore'
  | 'unarchiveSession'
  | 'createWorkspace'
>

const REQUIRED_DSH_API: readonly DshApiKey[] = [
  'settleWorkspaceAction',
  'requestSearch',
  'requestAddWorkspace',
  'closeAddWorkspace',
  'setDirectoryBusy',
  'startSession',
  'open',
  'searchSessions',
  'searchResultLimit',
  'requestSessionRename',
  'notifyArchivedNotOpenable',
  'renameWorkspace',
  'deleteWorkspace',
  'insertWorkspaceBefore',
  'unarchiveSession',
  'createWorkspace',
]

const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as PackageJson

describe('DSH integration contract', () => {
  it('pins every declared DSH runtime package to the supported release', () => {
    const peers = Object.entries(pkg.peerDependencies)
      .filter(([name]) => name.startsWith('@deepseek-ai/dsh-'))
      .sort(([left], [right]) => left.localeCompare(right))

    expect(peers.map(([name]) => name)).toEqual(PEER_PACKAGES)
    for (const [name, range] of peers) expect(range, name).toBe(SUPPORTED_DSH_VERSION)

    for (const [name, range] of Object.entries(pkg.devDependencies)) {
      if (name.startsWith('@deepseek-ai/dsh-')) expect(range, name).toBe(SUPPORTED_DSH_VERSION)
    }
  })

  it('declares the browser modules and sidebar slot this implementation consumes', () => {
    expect(pkg.dsh.client.platform).toBe('web')
    expect([...pkg.dsh.client.inject].sort()).toEqual(CLIENT_INJECTS)
    expect(NS).toBe('workspace-sidebar')
    expect(SIDEBAR_PRIORITY).toBe(-1)
    expect(pkg.dsh.client.inject).toContain('@deepseek-ai/dsh-client-ui-workspace')
    expect(pkg.dsh.client.inject).toContain('@deepseek-ai/dsh-client-ui-slots')
  })

  it('keeps every injected workspace action in the consumed API contract', () => {
    expect(REQUIRED_DSH_API).toEqual([
      'settleWorkspaceAction',
      'requestSearch',
      'requestAddWorkspace',
      'closeAddWorkspace',
      'setDirectoryBusy',
      'startSession',
      'open',
      'searchSessions',
      'searchResultLimit',
      'requestSessionRename',
      'notifyArchivedNotOpenable',
      'renameWorkspace',
      'deleteWorkspace',
      'insertWorkspaceBefore',
      'unarchiveSession',
      'createWorkspace',
    ])
  })
})
