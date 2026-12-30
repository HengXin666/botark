import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startWsHeartbeat } from './wsHeartbeat'

class FakeSocket extends EventEmitter {
  readyState = 1
  pings = 0
  terminated = false
  ping(): void {
    this.pings++
  }
  terminate(): void {
    this.terminated = true
    this.readyState = 3
  }
}

describe('startWsHeartbeat (botark#110)', () => {
  afterEach(() => vi.useRealTimers())

  it('pings every interval and keeps a socket that answers', () => {
    vi.useFakeTimers()
    const ws = new FakeSocket()
    const stop = startWsHeartbeat(ws as never, 1000)
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(1000)
      ws.emit('pong')
    }
    expect(ws.pings).toBe(5)
    expect(ws.terminated).toBe(false)
    stop()
  })

  it('treats any inbound message as liveness', () => {
    vi.useFakeTimers()
    const ws = new FakeSocket()
    startWsHeartbeat(ws as never, 1000)
    vi.advanceTimersByTime(1000)
    ws.emit('message', Buffer.from('{}'))
    vi.advanceTimersByTime(1000)
    expect(ws.terminated).toBe(false)
  })

  it('terminates a half-open socket that misses a pong', () => {
    vi.useFakeTimers()
    const ws = new FakeSocket()
    startWsHeartbeat(ws as never, 1000)
    vi.advanceTimersByTime(1000)
    expect(ws.pings).toBe(1)
    vi.advanceTimersByTime(1000)
    expect(ws.terminated).toBe(true)
    vi.advanceTimersByTime(5000)
    expect(ws.pings).toBe(1)
  })

  it('stops cleanly and detaches its listeners', () => {
    vi.useFakeTimers()
    const ws = new FakeSocket()
    const stop = startWsHeartbeat(ws as never, 1000)
    stop()
    vi.advanceTimersByTime(5000)
    expect(ws.pings).toBe(0)
    expect(ws.listenerCount('pong')).toBe(0)
    expect(ws.listenerCount('message')).toBe(0)
  })
})
