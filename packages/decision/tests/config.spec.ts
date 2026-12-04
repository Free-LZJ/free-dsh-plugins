/**
 * Runtime configuration defaults and normalization.
 *
 * Rule-list parsing lives with the one-time flow migration now; this file only
 * covers the configuration the TaskEngine and connectors still read at runtime.
 *
 * @module @free-lzj/dsh-decision/tests/config
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_DECISION_CONFIG, normalizeDecisionConfig } from '../src/config.ts'

describe('normalizeDecisionConfig', () => {
  it('answers the documented defaults when nothing is given', () => {
    expect(normalizeDecisionConfig(undefined)).toEqual(DEFAULT_DECISION_CONFIG)
    expect(normalizeDecisionConfig({})).toEqual(DEFAULT_DECISION_CONFIG)
  })

  it('keeps a valid value and refuses an invalid one, field by field', () => {
    const config = normalizeDecisionConfig({
      enabled: false,
      dryRun: true,
      undoWindowSeconds: 30,
      runHistoryLimit: 10_000_000,
      runRetentionDays: 7,
    })
    expect(config).toMatchObject({ enabled: false, dryRun: true, undoWindowSeconds: 30, runRetentionDays: 7 })
    expect(config.runHistoryLimit).toBe(DEFAULT_DECISION_CONFIG.runHistoryLimit)
  })

  it('treats a non-object as empty rather than throwing', () => {
    expect(normalizeDecisionConfig('nonsense')).toEqual(DEFAULT_DECISION_CONFIG)
  })
})
