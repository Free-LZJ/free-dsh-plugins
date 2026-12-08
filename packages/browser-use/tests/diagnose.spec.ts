/**
 * `bsk` writes a precise diagnosis and no remedy. These pin the three failures a
 * person actually hits, so the menu never shows an untranslated transport error.
 *
 * The `kind` matters as much as the wording: the tool receipt adds the extension
 * loading steps for the extension/runtime kinds only, and a page-level failure
 * must stay out of that path.
 */

import { describe, expect, it } from 'vitest'
import { explainBsk } from '../src/diagnose.ts'

describe('explainBsk', () => {
  it('names a missing executable', () => {
    const { kind, reason, action } = explainBsk('browser: spawn bsk ENOENT')
    expect(kind).toBe('bsk-missing')
    expect(reason).toContain('找不到')
    expect(action).toContain('bsk --version')
  })

  it('names the daemon that cannot start', () => {
    const { kind, reason, action } = explainBsk(
      'browser: error: ensure daemon is running: daemon process still belongs to a Job Object after breakaway',
    )
    expect(kind).toBe('daemon')
    expect(reason).toContain('daemon')
    expect(action).toContain('bsk status')
  })

  it('separates "no browser attached" from "not installed"', () => {
    const { kind, reason, action } = explainBsk('browser: no browser connected to this session')
    expect(kind).toBe('extension')
    expect(reason).toContain('没有浏览器')
    expect(action).toContain('browsers connected')
  })

  it('reads the JSON receipt as a detached extension, not a dead daemon', () => {
    const { kind, reason } = explainBsk(JSON.stringify({
      code: 'no_browser_connected',
      message: 'no browser is connected to the daemon',
      hint: 'open the browser-skill extension in your browser and wait for the popup to show "connected"',
      exit_code: 1,
    }))
    // The message says "daemon" but the cause is the extension side.
    expect(kind).toBe('extension')
    expect(reason).not.toContain('daemon')
  })

  it('reads several online browsers as a choice, not a missing extension', () => {
    const { kind, reason, action } = explainBsk(JSON.stringify({
      code: 'multiple_browsers_online',
      message: 'more than one browser is online — pass --browser <id-or-label>',
      hint: "pass browser=<instance_id-or-label> on bsk_session(action='open'|'start')",
      exit_code: 1,
    }))
    expect(kind).toBe('multiple-browsers')
    expect(reason).toContain('同时在线')
    // Not the extension repair: both browsers are connected and healthy.
    expect(reason).not.toContain('没有浏览器')
    expect(action).toContain('browser=')
  })

  it('falls back to a check rather than guessing', () => {
    const { kind, reason, action } = explainBsk('browser: something unexpected')
    expect(kind).toBe('unknown')
    expect(reason).toContain('没能列出')
    expect(action).toContain('bsk status')
  })
})
