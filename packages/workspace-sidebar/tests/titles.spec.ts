import { describe, expect, it } from 'vitest'
import { planTitleRequests, TITLE_FETCH_LIMIT } from '../src/client/titles.ts'

describe('title prefetch plan', () => {
  it('asks about nothing when the region shows nothing', () => {
    expect(planTitleRequests(new Set(), [])).toEqual([])
  })

  it('keeps the display order and records what it asked', () => {
    const asked = new Set<string>()
    const picked = planTitleRequests(asked, ['s-b', 's-a', 's-c'])
    expect(picked).toEqual(['s-b', 's-a', 's-c'])
    expect([...asked]).toEqual(['s-b', 's-a', 's-c'])
  })

  it('never asks twice about the same session', () => {
    const asked = new Set<string>(['s-a'])
    expect(planTitleRequests(asked, ['s-a', 's-b'])).toEqual(['s-b'])
    expect(planTitleRequests(asked, ['s-a', 's-b', 's-c'])).toEqual(['s-c'])
  })

  it('caps one pass at the fetch limit', () => {
    const ids = Array.from({ length: TITLE_FETCH_LIMIT + 7 }, (_, index) => `s-${index}`)
    expect(planTitleRequests(new Set(), ids)).toHaveLength(TITLE_FETCH_LIMIT)
  })

  it('skips empty ids, which would address no session', () => {
    expect(planTitleRequests(new Set(), ['', 's-a', ''])).toEqual(['s-a'])
  })

  it('asks about nothing when the limit is zero', () => {
    const asked = new Set<string>()
    expect(planTitleRequests(asked, ['s-a'], 0)).toEqual([])
    expect(asked.size).toBe(0)
  })
})
