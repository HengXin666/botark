import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '@/types'
import { mergeOlderMessages, messageHistoryFromEdge } from './messageHistory'

function message(id: string, createdAt: number, text = id): ChatMessage {
  return { id, botId: 'bot', accountId: 'acc', role: 'user', text, createdAt }
}

describe('message history edge', () => {
  it('accepts the normalised Hark older edge', () => {
    expect(
      messageHistoryFromEdge({ cursor: { id: 'm1', createdAt: '2026-12-01T00:00:00Z' }, hasMore: true })
    ).toEqual({
      cursor: { id: 'm1', createdAt: '2026-12-01T00:00:00Z' },
      hasMore: true,
      loading: false
    })
  })

  it('accepts numeric createdAt and rejects an unusable cursor', () => {
    expect(messageHistoryFromEdge({ cursor: { id: 'm2', createdAt: 1790000000000 }, hasMore: true })).toEqual({
      cursor: { id: 'm2', createdAt: '1790000000000' },
      hasMore: true,
      loading: false
    })
    expect(messageHistoryFromEdge({ cursor: null, hasMore: true })).toEqual({
      cursor: null,
      hasMore: false,
      loading: false
    })
    expect(messageHistoryFromEdge(undefined)).toEqual({ cursor: null, hasMore: false, loading: false })
  })
})

describe('mergeOlderMessages', () => {
  it('prepends older messages in timeline order', () => {
    const existing = [message('c', 300), message('d', 400)]
    expect(mergeOlderMessages(existing, [message('a', 100), message('b', 200)]).map((m) => m.id)).toEqual([
      'a',
      'b',
      'c',
      'd'
    ])
  })

  it('drops the overlapping boundary message and keeps the existing identity', () => {
    const existing = [message('b', 200, 'already here'), message('c', 300)]
    const merged = mergeOlderMessages(existing, [message('a', 100), message('b', 200, 'page copy')])
    expect(merged.map((m) => m.id)).toEqual(['a', 'b', 'c'])
    expect(merged[1]?.text).toBe('already here')
  })

  it('returns the original array when a page has nothing new', () => {
    const existing = [message('b', 200)]
    expect(mergeOlderMessages(existing, [message('b', 200)])).toBe(existing)
    expect(mergeOlderMessages(existing, [])).toBe(existing)
  })
})
