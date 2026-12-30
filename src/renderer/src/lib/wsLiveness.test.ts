import { describe, expect, it } from 'vitest'
import { isWsStale, webReconnectDelay, WS_PING_MS, WS_STALE_MS } from './wsLiveness'

describe('web bridge liveness (botark#110)', () => {
  it('backs off reconnects from 1.5s up to 30s', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 10].map(webReconnectDelay)).toEqual([1500, 1500, 3000, 6000, 12000, 24000, 30000, 30000])
  })

  it('flags a socket silent for longer than the stale window, with room for one missed pong', () => {
    expect(WS_STALE_MS).toBeGreaterThan(WS_PING_MS * 2)
    expect(isWsStale(0, WS_STALE_MS - 1)).toBe(false)
    expect(isWsStale(0, WS_STALE_MS)).toBe(true)
  })
})
