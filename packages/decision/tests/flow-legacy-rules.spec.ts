/**
 * The private v1 rule-list reader used by the one-time flow migration.
 *
 * These tests stay close to the migration input: old versions, malformed entries,
 * duplicate ids and the removed `mode` switch must all have one predictable answer
 * before the reader disappears with the migration.
 *
 * @module @free-lzj/dsh-decision/tests/flow-legacy-rules
 */

import { describe, expect, it } from 'vitest'
import type { RuleVocabulary } from '../src/config.ts'
import { parseLegacyRules } from '../src/flow/legacy-rules.ts'

interface Spec {
  readonly kind: string
  readonly pattern?: string
  readonly mode?: string
}

const vocabulary: RuleVocabulary<Spec, Spec> = {
  normalizeCondition: (input) => {
    if (typeof input !== 'object' || input === null) return undefined
    const record = input as { kind?: unknown; pattern?: unknown }
    if (typeof record.kind !== 'string') return undefined
    return { kind: record.kind, ...(typeof record.pattern === 'string' ? { pattern: record.pattern } : {}) }
  },
  normalizeAction: (input) => {
    if (typeof input !== 'object' || input === null) return undefined
    const record = input as { kind?: unknown; mode?: unknown }
    if (typeof record.kind !== 'string') return undefined
    return { kind: record.kind, ...(typeof record.mode === 'string' ? { mode: record.mode } : {}) }
  },
}

describe('parseLegacyRules', () => {
  it('reads bare arrays and versioned rule-list files alike', () => {
    const bare = parseLegacyRules('- name: A\n  when: []\n  then: [{ kind: archive }]\n', vocabulary)
    const wrapped = parseLegacyRules(
      'version: 1\nrules:\n  - name: A\n    when: []\n    then: [{ kind: archive }]\n',
      vocabulary,
    )
    expect(bare.ok && bare.rules.map(rule => rule.name)).toEqual(['A'])
    expect(wrapped.ok && wrapped.rules.map(rule => rule.name)).toEqual(['A'])
  })

  it('refuses an unknown version and points at broken YAML', () => {
    const version = parseLegacyRules('version: 2\nrules: []\n', vocabulary)
    const syntax = parseLegacyRules('rules:\n  - name: [unclosed\n', vocabulary)
    expect(version.ok).toBe(false)
    if (!version.ok) expect(version.error.message).toContain('不认识的规则文件版本')
    expect(syntax.ok).toBe(false)
    if (!syntax.ok) expect(typeof syntax.error.line).toBe('number')
  })

  it('runs the connector validator before migration', () => {
    const parsed = parseLegacyRules(
      '- name: A\n  when: [{ kind: regex, pattern: "(" }]\n  then: [{ kind: archive }]\n',
      {
        ...vocabulary,
        validate: rules => (rules[0]?.when[0]?.pattern === '(' ? { message: '正则写错了' } : undefined),
      },
    )
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.error.message).toBe('正则写错了')
  })

  it('drops malformed entries, keeps a usable order, and reports duplicate ids', () => {
    const parsed = parseLegacyRules(
      [
        '- id: same',
        '  name: 后执行',
        '  priority: 20',
        '  when: []',
        '  then: [{ kind: archive }]',
        '- id: same',
        '  name: 先执行',
        '  priority: 10',
        '  when: []',
        '  then: [{ kind: archive }]',
        '- name: 缺动作',
        '  when: []',
        '  then: []',
      ].join('\n'),
      vocabulary,
    )
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.rules.map(rule => [rule.name, rule.id])).toEqual([
      ['先执行', 'same-2'],
      ['后执行', 'same'],
    ])
    expect(parsed.dropped.some(note => note.includes('id "same" 与前面重复'))).toBe(true)
    expect(parsed.dropped.some(note => note.includes('then 是空的'))).toBe(true)
  })

  it('treats legacy mode: off actions as absent and reports the count', () => {
    const parsed = parseLegacyRules(
      [
        'rules:',
        '  - name: 两条动作',
        '    when: []',
        '    then:',
        '      - kind: keep',
        '      - kind: skipped',
        '        mode: off',
      ].join('\n'),
      vocabulary,
    )
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.rules[0]?.then.map(action => action.kind)).toEqual(['keep'])
    expect(parsed.legacyModes).toBe(1)
  })
})
