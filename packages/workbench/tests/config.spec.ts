/**
 * The Loader row's schema must accept channel ids that only a registry can know.
 *
 * @module @free-lzj/dsh-workbench/tests/config
 */

import { describe, expect, it } from 'vitest'
import { Config } from '../src/index.ts'

describe('workbench config', () => {
  it('accepts notification channels registered by another plugin', () => {
    expect(Config({ channels: ['inapp', 'team-alerts'] }).channels).toEqual(['inapp', 'team-alerts'])
  })
})
