/**
 * The Host half's one piece of real logic: turning a repository directory into a
 * checkout under `.agents/worktrees` without touching the original.
 *
 * These specs run real `git` against a throwaway repository (see
 * `support/git-repository.ts`), plus the two pure guards the route relies on.
 *
 * @module @free-lzj/dsh-worktree/tests/worktree
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createWorktree, listWorktrees, removeWorktree, worktreeName } from '../src/git.ts'
import { WORKTREE_PARENT } from '../src/protocol.ts'
import { isMutationRequest, isSameOrigin } from '../src/routes.ts'
import { cleanupRepositories, createManaged, git, repository, scratch } from './support/git-repository.ts'

afterEach(cleanupRepositories)

describe('createWorktree', () => {
  it('creates a checkout and branch under the repository, leaving the source alone', async () => {
    const repo = repository()
    const result = await createWorktree(repo, 'feature-a')

    expect(result.branch).toBe('feature-a')
    expect(result.path).toBe(join(repo, '.agents', 'worktrees', 'feature-a'))
    expect(existsSync(join(result.path, 'README.md'))).toBe(true)

    // The parent is ignored exactly once, the way the official runtime does it.
    expect(readFileSync(join(repo, '.agents', 'worktrees', '.gitignore'), 'utf8')).toBe('*\n')

    // The source checkout kept its own file and picked up no worktree contents.
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('hello\n')
    expect(git(repo, ['worktree', 'list', '--porcelain'])).toContain('worktrees/feature-a')
    expect(git(repo, ['branch', '--list', 'feature-a'])).toContain('feature-a')
  })

  it('reports the repository root it branched from', async () => {
    const repo = repository()
    mkdirSync(join(repo, 'nested'))
    const result = await createWorktree(join(repo, 'nested'), 'from-subdir')

    expect(result.repo).toBe(repo)
    expect(result.path).toBe(join(repo, '.agents', 'worktrees', 'from-subdir'))
  })

  it('names an unnamed worktree by its randomness, not by a clock', async () => {
    const repo = repository()
    const first = await createWorktree(repo)
    const second = await createWorktree(repo)

    expect(first.branch).toMatch(/^worktree-[0-9a-f]{8}$/)
    expect(second.branch).not.toBe(first.branch)
  })

  it('refuses a name that is not one clean path segment', async () => {
    const repo = repository()
    expect(() => worktreeName('../escape')).toThrow()
    expect(() => worktreeName('has space')).toThrow()
    await expect(createWorktree(repo, 'a/b')).rejects.toThrow()
  })

  // A stray `.git` at the top of a drive makes Git answer "this drive is a
  // repository" for every directory below it; branching from there used to fail
  // later with Git's "invalid reference: HEAD", which names neither cause nor
  // cure. The guard the list and remove paths already had now answers here too.
  it.skipIf(process.platform !== 'win32' || !existsSync(join(parse(tmpdir()).root, '.git')))(
    'refuses a directory whose only repository is the drive root',
    async () => {
      const plain = scratch()

      await expect(createWorktree(plain, 'no-repo')).rejects.toThrow(/不在 Git 仓库内/)
    },
  )

  it('refuses a name already taken', async () => {
    const repo = repository()
    await createWorktree(repo, 'taken')
    await expect(createWorktree(repo, 'taken')).rejects.toThrow(/已存在/)
  })

  it('refuses a directory that is not a repository', async () => {
    await expect(createWorktree(scratch(), 'x')).rejects.toThrow()
  })

  it('refuses a relative directory', async () => {
    await expect(createWorktree('.', 'x')).rejects.toThrow(/绝对路径/)
  })

  it('keeps an existing ignore file instead of rewriting it', async () => {
    const repo = repository()
    const parent = join(repo, ...WORKTREE_PARENT.split('/'))
    mkdirSync(parent, { recursive: true })
    writeFileSync(join(parent, '.gitignore'), 'mine\n', 'utf8')

    await createWorktree(repo, 'keep')
    expect(readFileSync(join(parent, '.gitignore'), 'utf8')).toBe('mine\n')
  })

  it('uses local HEAD when fetching fails even if a stale upstream ref exists', async () => {
    const repo = repository()
    git(repo, ['config', 'core.autocrlf', 'false'])
    const upstream = git(repo, ['rev-parse', 'HEAD']).trim()
    git(repo, ['remote', 'add', 'origin', join(repo, 'missing-remote')])
    git(repo, ['update-ref', 'refs/remotes/origin/main', upstream])
    git(repo, ['config', 'branch.main.remote', 'origin'])
    git(repo, ['config', 'branch.main.merge', 'refs/heads/main'])
    writeFileSync(join(repo, 'README.md'), 'local work\n')
    git(repo, ['add', 'README.md'])
    git(repo, ['commit', '-m', 'local work'])
    const local = git(repo, ['rev-parse', 'HEAD']).trim()

    const result = await createWorktree(repo, 'offline', { fetch: true })

    expect(local).not.toBe(upstream)
    expect(result.base).toBe('HEAD')
    expect(result.warning).toContain('已从本地 HEAD 创建')
    expect(git(result.path, ['rev-parse', 'HEAD']).trim()).toBe(local)
    expect(readFileSync(join(result.path, 'README.md'), 'utf8')).toBe('local work\n')
  })
})

describe('route guards', () => {
  /** @param headers - the request headers to present. */
  const request = (headers: Record<string, string>): IncomingMessage => ({ headers } as IncomingMessage)

  it('accepts the page this server sent and refuses another origin', () => {
    expect(isSameOrigin(request({}))).toBe(true)
    expect(isSameOrigin(request({ 'sec-fetch-site': 'same-origin' }))).toBe(true)
    expect(isSameOrigin(request({ 'sec-fetch-site': 'cross-site' }))).toBe(false)
    expect(isSameOrigin(request({ origin: 'https://evil.example' }))).toBe(false)
    expect(isSameOrigin(request({ origin: 'not a url' }))).toBe(false)
  })

  it('needs both the plugin header and a JSON body to mutate', () => {
    expect(isMutationRequest(request({}))).toBe(false)
    expect(isMutationRequest(request({ 'x-dsh-worktrees': '1' }))).toBe(false)
    expect(isMutationRequest(request({ 'x-dsh-worktrees': '1', 'content-type': 'text/plain' }))).toBe(false)
    expect(isMutationRequest(request({ 'x-dsh-worktrees': '1', 'content-type': 'application/json' }))).toBe(true)
  })
})

describe('listWorktrees', () => {
  it('lists the repository checkout first, then its linked checkouts', async () => {
    const repo = repository()
    await createWorktree(repo, 'listed-a')

    const { repo: resolved, worktrees } = await listWorktrees(repo)

    expect(resolved).toBe(repo)
    expect(worktrees).toHaveLength(2)
    const [main, linked] = worktrees
    expect(main).toMatchObject({ path: repo, main: true })
    expect(linked).toMatchObject({
      path: join(repo, '.agents', 'worktrees', 'listed-a'),
      branch: 'listed-a',
      main: false,
      locked: false,
    })
    // The commit the checkout sits on is reported, so the list can show it.
    expect(linked?.head).toMatch(/^[0-9a-f]{7,}$/)
  })

  it('marks a lock Git holds', async () => {
    const repo = repository()
    const created = await createWorktree(repo, 'locked-one')
    git(repo, ['worktree', 'lock', created.path])

    const { worktrees } = await listWorktrees(repo)
    expect(worktrees.find(entry => entry.path === created.path)?.locked).toBe(true)
  })

  // The page has to be able to warn before the press, so the list carries the
  // amount of work each row would lose.
  it('reports how much uncommitted work each linked checkout holds', async () => {
    const repo = repository()
    const clean = createManaged(repo, 'clean-one')
    const dirty = createManaged(repo, 'dirty-one')
    writeFileSync(join(dirty, 'README.md'), 'edited\n', 'utf8')
    writeFileSync(join(dirty, 'added.txt'), 'new\n', 'utf8')

    const { worktrees } = await listWorktrees(repo)

    expect(worktrees.find(entry => entry.path === clean)?.dirty).toBe(0)
    expect(worktrees.find(entry => entry.path === dirty)?.dirty).toBe(2)
    // The repository's own checkout cannot be removed, so it is not inspected.
    expect(worktrees[0]?.dirty).toBeUndefined()
  })
})

describe('removeWorktree', () => {
  it('removes a checkout and the branch that came with it', async () => {
    const repo = repository()
    const created = await createWorktree(repo, 'disposable')

    await removeWorktree(repo, created.path, true)

    expect(existsSync(created.path)).toBe(false)
    expect(git(repo, ['branch', '--list', 'disposable']).trim()).toBe('')
    expect(git(repo, ['worktree', 'list', '--porcelain'])).not.toContain('worktrees/disposable')
  })

  it.skipIf(process.platform !== 'win32')(
    'matches a checkout case-insensitively on Windows',
    async () => {
      const repo = repository()
      const created = createManaged(repo, 'CaseTree')

      await removeWorktree(repo, created.toLowerCase(), false)

      expect(existsSync(created)).toBe(false)
    },
  )

  it.skipIf(process.platform === 'win32')(
    'does not treat a missing case variant as the same checkout on POSIX',
    async () => {
      const repo = repository()
      const created = createManaged(repo, 'CaseOnly')
      const wrongCase = created.toLowerCase()

      const answer = await removeWorktree(repo, wrongCase, false)

      expect(answer).toMatchObject({ removed: wrongCase, alreadyGone: true })
      expect(existsSync(created)).toBe(true)
      expect(git(repo, ['branch', '--list', 'CaseOnly'])).toContain('CaseOnly')
    },
  )

  it('refuses the repository checkout itself', async () => {
    const repo = repository()
    await expect(removeWorktree(repo, repo, false)).rejects.toThrow(/主检出/)
  })

  // Checkouts made by the official runtime, by Codex, or by hand sit anywhere
  // on disk; the list has to be able to clear them, not only `.agents/worktrees`.
  it('removes a checkout that lives beside the repository', async () => {
    const repo = repository()
    const outside = join(scratch(), 'beside')
    git(repo, ['worktree', 'add', '-b', 'beside', outside, 'HEAD'])

    await removeWorktree(repo, outside, true)

    expect(existsSync(outside)).toBe(false)
    expect(git(repo, ['branch', '--list', 'beside']).trim()).toBe('')
  })

  it('answers "already gone" for a checkout that no longer exists', async () => {
    const repo = repository()
    // A page loaded before someone deleted the checkout by hand still offers the
    // row; Git has nothing to remove, so the removal is already done.
    const missing = join(repo, '.agents', 'worktrees', 'nope')
    const answer = await removeWorktree(repo, missing, false)
    expect(answer).toMatchObject({ removed: missing, alreadyGone: true })
  })

  it('refuses a directory that exists but is not a checkout of this repository', async () => {
    const repo = repository()
    // Outside the managed parent on purpose: a leftover there belongs to this
    // plugin (see below), while an unrelated directory is the user's.
    const outsider = join(repo, 'outsider')
    mkdirSync(outsider, { recursive: true })
    await expect(removeWorktree(repo, outsider, false)).rejects.toThrow(/不是这个仓库/)
    expect(existsSync(outsider)).toBe(true)
  })

  // Git drops the worktree registration before it deletes the files, so a
  // deletion that stops partway leaves a directory no `git worktree` entry
  // answers for. The list was built from Git alone, which made that leftover
  // invisible — and therefore undeletable from the page.
  it('lists a leftover directory Git no longer registers, and clears it', async () => {
    const repo = repository()
    const leftover = join(repo, '.agents', 'worktrees', 'leftover')
    mkdirSync(leftover, { recursive: true })
    writeFileSync(join(leftover, 'stray.txt'), 'leftover\n', 'utf8')

    const { worktrees } = await listWorktrees(repo)
    expect(worktrees.find(entry => entry.orphan === true)).toMatchObject({ path: leftover })

    const answer = await removeWorktree(repo, leftover, true)

    expect(answer).toMatchObject({ removed: leftover, orphan: true })
    expect(existsSync(leftover)).toBe(false)
  })

  // The reported bug: a checkout holding `node_modules` has paths past Windows'
  // MAX_PATH, and Git deletes half of it before giving up.
  it.skipIf(process.platform !== 'win32')(
    'removes a checkout holding paths past the Windows MAX_PATH limit',
    async () => {
      const repo = repository()
      const created = createManaged(repo, 'long-paths')
      // Node's filesystem layer reaches these paths; Git's own deletion is what
      // the plugin has to survive.
      let deep = join(created, 'deep')
      const segments: string[] = []
      while (deep.length < 300) {
        const segment = `segment-${String(segments.length).padStart(3, '0')}-padding`
        segments.push(segment)
        deep = join(deep, segment)
      }
      mkdirSync(deep, { recursive: true })
      writeFileSync(join(deep, 'file.txt'), 'deep\n', 'utf8')

      await removeWorktree(repo, created, true, true)

      expect(existsSync(created)).toBe(false)
      expect(git(repo, ['branch', '--list', 'long-paths']).trim()).toBe('')
    },
  )

  it('keeps an unmerged branch, saying the checkout is already gone', async () => {
    const repo = repository()
    const created = await createWorktree(repo, 'unmerged')
    // One commit on the branch makes it unmerged, so `git branch -d` refuses.
    writeFileSync(join(created.path, 'work.txt'), 'branch work\n', 'utf8')
    git(created.path, ['add', 'work.txt'])
    git(created.path, ['commit', '-m', 'branch work'])

    await expect(removeWorktree(repo, created.path, true)).rejects.toThrow(/分支/)
    expect(existsSync(created.path)).toBe(false)
    expect(git(repo, ['branch', '--list', 'unmerged'])).toContain('unmerged')
  })

  // The row disappears once the checkout does, so the dialog that met an
  // unmerged branch had nothing left to read the branch from and the branch was
  // stranded with no way back. The retry names it in the request instead.
  it('finishes the branch when a retry names it after the checkout is gone', async () => {
    const repo = repository()
    const created = await createWorktree(repo, 'unmerged-retry')
    writeFileSync(join(created.path, 'work.txt'), 'branch work\n', 'utf8')
    git(created.path, ['add', 'work.txt'])
    git(created.path, ['commit', '-m', 'branch work'])

    await expect(removeWorktree(repo, created.path, true)).rejects.toThrow(/分支/)

    const answer = await removeWorktree(repo, created.path, true, true, 'unmerged-retry')

    expect(answer).toMatchObject({ removed: created.path, alreadyGone: true, branch: 'unmerged-retry' })
    expect(git(repo, ['branch', '--list', 'unmerged-retry']).trim()).toBe('')
  })

  it('refuses a checkout Git holds a lock on', async () => {
    const repo = repository()
    const created = await createWorktree(repo, 'locked-remove')
    git(repo, ['worktree', 'lock', created.path])

    await expect(removeWorktree(repo, created.path, false)).rejects.toThrow(/锁定/)
    expect(existsSync(created.path)).toBe(true)
  })

  // The bug users reported as "nothing happens": the refused removal never
  // reached them, so this pins both the refusal and the fact that forcing is
  // what gets a checkout with local work out of the list.
  it('refuses a checkout that holds uncommitted work and leaves it in place', async () => {
    const repo = repository()
    const created = createManaged(repo, 'dirty-remove')
    writeFileSync(join(created, 'README.md'), 'edited\n', 'utf8')

    await expect(removeWorktree(repo, created, true)).rejects.toThrow(/--force|删除工作树失败/)

    expect(existsSync(created)).toBe(true)
    expect(git(repo, ['branch', '--list', 'dirty-remove'])).toContain('dirty-remove')
  })

  it('removes it anyway when forced, discarding the changes', async () => {
    const repo = repository()
    const created = createManaged(repo, 'dirty-forced')
    writeFileSync(join(created, 'README.md'), 'edited\n', 'utf8')

    await removeWorktree(repo, created, true, true)

    expect(existsSync(created)).toBe(false)
    expect(git(repo, ['branch', '--list', 'dirty-forced']).trim()).toBe('')
  })

  it('forces away a checkout that also sits on an unmerged commit', async () => {
    const repo = repository()
    const created = createManaged(repo, 'both-dirty')
    writeFileSync(join(created, 'work.txt'), 'committed\n', 'utf8')
    git(created, ['add', 'work.txt'])
    git(created, ['commit', '-m', 'work'])
    writeFileSync(join(created, 'README.md'), 'edited\n', 'utf8')

    await removeWorktree(repo, created, true, true)

    expect(existsSync(created)).toBe(false)
    expect(git(repo, ['branch', '--list', 'both-dirty']).trim()).toBe('')
  })
})
