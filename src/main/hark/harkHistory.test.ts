import { describe, expect, it } from 'vitest'
import { decodeHistoryCursor, edgeOf, encodeHistoryCursor, slicePage, snapshotHistoryEdge } from './harkHistory'

describe('hark history paging', () => {
  it('reads hasMore / oldestCursor from the snapshot frame', () => {
    const frame = JSON.stringify({ type: 'snapshot', hasMore: true, oldestCursor: { id: 'm1', createdAt: '2026-11-01T00:00:00Z' }, data: {} })
    expect(snapshotHistoryEdge(frame)).toEqual({ cursor: { id: 'm1', createdAt: '2026-11-01T00:00:00Z' }, hasMore: true })
    expect(snapshotHistoryEdge(JSON.stringify({ type: 'snapshot', data: {} }))).toEqual({ cursor: null, hasMore: false })
    expect(snapshotHistoryEdge(JSON.stringify({ type: 'patches', data: [] }))).toBeNull()
    expect(snapshotHistoryEdge('not json')).toBeNull()
  })

  it('accepts both history edge shapes', () => {
    expect(edgeOf({ cursor: { id: 'a', createdAt: 5 }, hasMore: true })).toEqual({ cursor: { id: 'a', createdAt: '5' }, hasMore: true })
    expect(edgeOf(undefined, { nextCursor: { id: 'b', createdAt: 'x' }, hasMore: true })).toEqual({ cursor: { id: 'b', createdAt: 'x' }, hasMore: true })
  })

  it('round-trips the opaque cursor and rejects junk', () => {
    const raw = encodeHistoryCursor({ at: { id: 'msg_1', createdAt: '1794687714146' }, skip: 20 })
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(decodeHistoryCursor(raw)).toEqual({ at: { id: 'msg_1', createdAt: '1794687714146' }, skip: 20 })
    expect(decodeHistoryCursor(encodeHistoryCursor({ at: null, skip: 5 }))).toEqual({ at: null, skip: 5 })
    expect(decodeHistoryCursor(encodeHistoryCursor({ at: null, skip: 0 }))).toBeNull()
    expect(decodeHistoryCursor('a.b')).toBeNull()
    expect(decodeHistoryCursor(Buffer.from('{"id":"x"}').toString('base64url'))).toBeNull()
    expect(decodeHistoryCursor(null)).toBeNull()
  })

  it('serves a big page in slices, then follows Hark edge', () => {
    const msgs = ['a', 'b', 'c', 'd', 'e']
    const edge = { cursor: { id: 'z', createdAt: '0' }, hasMore: true }
    const first = slicePage(msgs, edge, 2)
    expect(first.messages).toEqual(['d', 'e'])
    const c1 = decodeHistoryCursor(first.nextBefore)!
    expect(c1).toEqual({ at: null, skip: 2 })
    const second = slicePage(msgs, edge, 2, c1)
    expect(second.messages).toEqual(['b', 'c'])
    const third = slicePage(msgs, edge, 2, decodeHistoryCursor(second.nextBefore)!)
    expect(third.messages).toEqual(['a'])
    expect(decodeHistoryCursor(third.nextBefore)).toEqual({ at: { id: 'z', createdAt: '0' }, skip: 0 })
    expect(slicePage(msgs, { cursor: null, hasMore: false }, 9)).toEqual({ messages: msgs, hasMore: false, nextBefore: null })
  })
})
