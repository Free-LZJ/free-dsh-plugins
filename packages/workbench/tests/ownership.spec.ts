import { describe, expect, it } from 'vitest'
import { isWorkbenchWorkspace } from '../src/workbench/ownership.ts'

describe('isWorkbenchWorkspace', () => {
  it('accepts the workbench root itself', () => {
    expect(isWorkbenchWorkspace('C:\\Users\\me\\.dsh\\workbench', 'C:\\Users\\me\\.dsh\\workbench')).toBe(true)
  })

  it('accepts a directory under the root', () => {
    expect(isWorkbenchWorkspace('C:\\Users\\me\\.dsh\\workbench\\runs\\a', 'C:\\Users\\me\\.dsh\\workbench')).toBe(true)
  })

  it('rejects a sibling whose name only shares the prefix', () => {
    expect(isWorkbenchWorkspace('C:\\Users\\me\\.dsh\\workbench-other', 'C:\\Users\\me\\.dsh\\workbench')).toBe(false)
  })

  it('rejects a path on another drive', () => {
    expect(isWorkbenchWorkspace('D:\\project\\app', 'C:\\Users\\me\\.dsh\\workbench')).toBe(false)
  })

  it('rejects a missing or empty root', () => {
    expect(isWorkbenchWorkspace('C:\\app', undefined)).toBe(false)
    expect(isWorkbenchWorkspace('C:\\app', '  ')).toBe(false)
    expect(isWorkbenchWorkspace(undefined, 'C:\\Users\\me\\.dsh\\workbench')).toBe(false)
  })

  it('ignores case on Windows paths', () => {
    expect(isWorkbenchWorkspace('c:\\users\\me\\.dsh\\WORKBENCH', 'C:\\Users\\me\\.dsh\\workbench')).toBe(true)
  })
})
