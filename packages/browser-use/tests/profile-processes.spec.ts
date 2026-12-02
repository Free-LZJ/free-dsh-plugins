import { describe, expect, it } from 'vitest'
import { ownedBrowserProcessIds } from '../src/profiles/launch.ts'

describe('owned browser processes', () => {
  it('does not close the user browser when the managed profile is named chrome', () => {
    const profile = 'C:\\Users\\tester\\.bsk\\profiles\\chrome'
    const processes = [
      { ProcessId: 101, CommandLine: '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --profile-directory=Default' },
      { ProcessId: 102, CommandLine: `chrome.exe --user-data-dir=${profile}` },
      { ProcessId: 103, CommandLine: `chrome.exe --user-data-dir=${profile}-other` },
      { ProcessId: 104, CommandLine: `chrome.exe "https://example.invalid/?profile=${profile}"` },
      { ProcessId: 105, CommandLine: `chrome.exe "--app=https://example.invalid/ --user-data-dir=${profile}"` },
      { ProcessId: 106, CommandLine: null },
    ]
    expect(ownedBrowserProcessIds(processes, profile)).toEqual([102])
  })

  it.each([
    '--user-data-dir="C:\\Users\\Test User\\.bsk\\profiles\\work"',
    '"--user-data-dir=C:\\Users\\Test User\\.bsk\\profiles\\work"',
    '--user-data-dir "c:/users/test user/.bsk/profiles/work"',
  ])('recognizes full quoted arguments: %s', argument => {
    expect(ownedBrowserProcessIds({ ProcessId: 42, CommandLine: `chrome.exe ${argument} --no-first-run` },
      'C:\\Users\\Test User\\.bsk\\profiles\\work')).toEqual([42])
  })

  it('treats shell punctuation and wildcard characters as literal path text', () => {
    const profile = "C:\\Users\\tester\\.bsk\\profiles\\work'[x]"
    expect(ownedBrowserProcessIds([
      { ProcessId: 1, CommandLine: `chrome.exe --user-data-dir=${profile}` },
      { ProcessId: 2, CommandLine: "chrome.exe --user-data-dir=C:\\Users\\tester\\.bsk\\profiles\\work'x" },
    ], profile)).toEqual([1])
  })
})
