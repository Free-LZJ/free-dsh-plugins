/**
 * The paragraph every agent reads: it is the only reason a model knows the tool
 * exists, so the spec checks what it says and where it sits in the prompt.
 *
 * @module @free-lzj/dsh-backlog/tests/policy
 */

import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { BACKLOG_POLICY, POLICY_SECTION, registerPolicy, type PromptSectionApi } from '../src/policy.ts'

/** One section registration a bench recorded. */
interface Section {
  readonly name: string
  readonly order: number
  readonly text: string
}

/** A stand-in prompt service that records what it was given. */
function bench(options: { readonly teamPolicyOrder?: number | undefined } = {}): {
  ctx: Context
  sections: Section[]
  disposed: number
  effects: number
} {
  const sections: Section[] = []
  const state = { disposed: 0, effects: 0 }
  const api: PromptSectionApi = {
    section: (definition) => {
      sections.push(definition)
      return () => { state.disposed += 1 }
    },
    getSectionOrder: (name) => (name === 'TEAM_POLICY' ? options.teamPolicyOrder : undefined),
  }
  const inner = {
    get: (name: string) => (name === 'systemPrompt' ? api : undefined),
    effect: (body: () => unknown) => {
      state.effects += 1
      return body()
    },
  }
  const ctx = {
    inject: (_deps: readonly string[], body: (scope: typeof inner) => unknown) => body(inner),
  } as unknown as Context
  return { ctx, sections, get disposed() { return state.disposed }, get effects() { return state.effects } }
}

describe('registerPolicy', () => {
  it('adds one section right after the team policy', () => {
    const suite = bench({ teamPolicyOrder: 500 })
    registerPolicy(suite.ctx)
    expect(suite.sections).toHaveLength(1)
    expect(suite.sections[0]?.name).toBe(POLICY_SECTION)
    expect(suite.sections[0]?.order).toBe(600)
    expect(suite.sections[0]?.text).toBe(BACKLOG_POLICY)
  })

  it('follows a host that orders its sections differently', () => {
    const suite = bench({ teamPolicyOrder: 1000 })
    registerPolicy(suite.ctx)
    expect(suite.sections[0]?.order).toBe(1100)
  })

  it('falls back to its own weight when the host reports none', () => {
    const suite = bench()
    registerPolicy(suite.ctx)
    expect(suite.sections[0]?.order).toBe(700)
  })

  it('does nothing when the composition has no prompt surface', () => {
    const suite = bench()
    const ctx = { inject: (_deps: readonly string[], body: (scope: object) => unknown) => body({ get: () => undefined, effect: () => undefined }) } as unknown as Context
    expect(() => registerPolicy(ctx)).not.toThrow()
    expect(suite.sections).toHaveLength(0)
  })

  it('removes the section with the fiber', () => {
    const suite = bench({ teamPolicyOrder: 500 })
    registerPolicy(suite.ctx)
    expect(suite.effects).toBe(1)
  })
})

describe('the paragraph', () => {
  it('names the three tools and the boundary of what this plugin does', () => {
    expect(BACKLOG_POLICY).toContain('backlog_add')
    expect(BACKLOG_POLICY).toContain('backlog_list')
    expect(BACKLOG_POLICY).toContain('backlog_close')
    // 最重要的一条：它不执行删除或命令。模型若以为它会动手，就会把「要人做的事」写成「已做完」。
    expect(BACKLOG_POLICY).toContain('不执行任何删除或命令')
    expect(BACKLOG_POLICY).toContain('todo_write')
    expect(BACKLOG_POLICY).toContain('workbench_notify')
  })
})
