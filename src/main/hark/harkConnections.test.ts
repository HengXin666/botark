import { beforeEach, describe, expect, it, vi } from 'vitest'
import { configureHarkConnections, releaseHarkConnections, withHarkConnection } from './harkConnections'

const live = new Set<string>()
const close = vi.fn(async (_accountId: string) => undefined)

beforeEach(() => {
  live.clear()
  close.mockClear()
  configureHarkConnections({ isLive: (id) => live.has(id), close })
})

describe('Hark connection release', () => {
  it('closes an unopened account after a one-off request', async () => {
    await withHarkConnection('acc-probe', async () => 'ok')
    expect(close).toHaveBeenCalledWith('acc-probe')
  })

  it('keeps sockets of an opened account', async () => {
    live.add('acc-open')
    await withHarkConnection('acc-open', async () => 'ok')
    expect(close).not.toHaveBeenCalled()
  })

  it('waits until the last concurrent request finishes', async () => {
    let finishSlow: () => void = () => undefined
    const slow = withHarkConnection('acc-busy', () => new Promise<void>((resolve) => (finishSlow = resolve)))
    await withHarkConnection('acc-busy', async () => 'fast')
    expect(close).not.toHaveBeenCalled()
    releaseHarkConnections('acc-busy')
    expect(close).not.toHaveBeenCalled()
    finishSlow()
    await slow
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('still closes when the request fails', async () => {
    await expect(withHarkConnection('acc-fail', async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    expect(close).toHaveBeenCalledWith('acc-fail')
  })
})
