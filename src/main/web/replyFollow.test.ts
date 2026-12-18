import { describe, expect, it } from 'vitest'
import { rawId, seenIds, settledAfter } from './replyFollow'

const u = (id: string) => ({ id, role: 'user', content: 'q' })
const a = (id: string, content = 'r') => ({ id, role: 'assistant', content })

describe('settledAfter', () => {
  it('collects replies after the cursor up to the settled one', () => {
    const list = [u('s'), a('r1'), a('r2'), a('r3'), a('r4')]
    const r = settledAfter(list, 'hark_r1', 'hark_r3')
    expect(r.replies.map((m) => m.id)).toEqual(['r2', 'r3'])
    expect(r.user).toBe(false)
  })
  it('stops at the next user message', () => {
    const r = settledAfter([u('s'), a('r1'), a('r2'), u('s2'), a('x')], 'r1', 'x')
    expect(r.replies.map((m) => m.id)).toEqual(['r2'])
    expect(r.user).toBe(true)
  })
  it('skips empty messages and reports a lost cursor', () => {
    expect(settledAfter([u('s'), a('r1'), a('r2', ''), a('r3')], 'r1', 'r3').replies.map((m) => m.id)).toEqual(['r3'])
    expect(settledAfter([a('r1')], 'zz', 'r1').lost).toBe(true)
  })
  it('settles nothing without a done reply', () => {
    expect(settledAfter([u('s'), a('r1'), a('r2')], 'r1', null).replies).toEqual([])
  })
})

describe('ids', () => {
  it('lists both id spellings', () => {
    expect(rawId('hark_x')).toBe('x')
    expect(seenIds([a('x')])).toEqual(['x', 'hark_x'])
  })
})
