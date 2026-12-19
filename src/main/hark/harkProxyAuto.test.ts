import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  loadProxyConfig: vi.fn(),
  probeHarkProxyNode: vi.fn(),
  assignOneUnusedProxy: vi.fn(),
  applyProxyToPartition: vi.fn(),
  closePartitionConnections: vi.fn()
}))

vi.mock('../proxy/accountProxy', () => ({
  loadProxyConfig: hoisted.loadProxyConfig,
  probeHarkProxyNode: hoisted.probeHarkProxyNode,
  assignOneUnusedProxy: hoisted.assignOneUnusedProxy,
  applyProxyToPartition: hoisted.applyProxyToPartition,
  closePartitionConnections: hoisted.closePartitionConnections
}))

import {
  ensureHarkAutoProxy,
  getHarkProxyAutoDiagnostics,
  isHarkEgressFailure,
  withHarkEgressRetry,
  noteHarkNetworkFailure,
  noteHarkNetworkSuccess,
  stopAllHarkAutoProxy
} from './harkProxyAuto'

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  vi.clearAllMocks()
  stopAllHarkAutoProxy()
  hoisted.loadProxyConfig.mockResolvedValue({ mode: 'http', host: '1.1.1.1', port: 8080 })
  hoisted.probeHarkProxyNode.mockResolvedValue({ ok: false, reachable: false, error: 'timed out' })
  hoisted.assignOneUnusedProxy.mockResolvedValue({
    assigned: true,
    view: { mode: 'http', host: '2.2.2.2', port: 8080, hasPassword: false },
    probed: 1,
    removed: 0
  })
  hoisted.applyProxyToPartition.mockResolvedValue(undefined)
  hoisted.closePartitionConnections.mockResolvedValue(undefined)
})

afterEach(() => {
  stopAllHarkAutoProxy()
})

describe('Hark proxy self-healing', () => {
  it('swaps after two consecutive network failures', async () => {
    ensureHarkAutoProxy('acc-hark')
    noteHarkNetworkFailure('acc-hark', 'send stream')
    noteHarkNetworkFailure('acc-hark', 'send stream')
    await flush()
    expect(hoisted.assignOneUnusedProxy).toHaveBeenCalledWith('acc-hark', 'hark')
    expect(hoisted.applyProxyToPartition).toHaveBeenCalledWith('acc-hark')
    expect(getHarkProxyAutoDiagnostics().find((x) => x.accountId === 'acc-hark')?.failures).toBe(0)
  })

  it('does not swap while the current exit is healthy', async () => {
    hoisted.probeHarkProxyNode.mockResolvedValue({ ok: true, reachable: true })
    ensureHarkAutoProxy('acc-healthy', true)
    await flush()
    expect(hoisted.assignOneUnusedProxy).not.toHaveBeenCalled()
  })

  it('swaps on a periodic probe failure', async () => {
    ensureHarkAutoProxy('acc-dead', true)
    await flush()
    expect(hoisted.assignOneUnusedProxy).toHaveBeenCalledWith('acc-dead', 'hark')
  })

  it('keeps the old proxy when no free Hark node exists', async () => {
    hoisted.assignOneUnusedProxy.mockResolvedValue({ assigned: false, probed: 2, removed: 0, blocked: 2 })
    ensureHarkAutoProxy('acc-blocked')
    noteHarkNetworkFailure('acc-blocked', 'status poll')
    noteHarkNetworkFailure('acc-blocked', 'status poll')
    await flush()
    expect(hoisted.assignOneUnusedProxy).toHaveBeenCalled()
    expect(hoisted.applyProxyToPartition).not.toHaveBeenCalled()
  })

  it('resets the failure counter after a success', async () => {
    ensureHarkAutoProxy('acc-reset')
    noteHarkNetworkFailure('acc-reset', 'stream')
    noteHarkNetworkSuccess('acc-reset')
    noteHarkNetworkFailure('acc-reset', 'stream')
    await flush()
    expect(hoisted.assignOneUnusedProxy).not.toHaveBeenCalled()
  })

  it('classifies upstream egress failures', () => {
    expect(isHarkEgressFailure(new Error('net::ERR_PROXY_CONNECTION_FAILED'))).toBe(true)
    expect(isHarkEgressFailure(Object.assign(new Error('timeout'), { name: 'TimeoutError' }))).toBe(true)
    expect(isHarkEgressFailure({ status: 403 })).toBe(true)
    expect(isHarkEgressFailure({ status: 429 })).toBe(true)
    expect(isHarkEgressFailure({ status: 503 })).toBe(true)
    expect(isHarkEgressFailure({ status: 401 })).toBe(false)
    expect(isHarkEgressFailure({ status: 404 })).toBe(false)
    expect(isHarkEgressFailure(Object.assign(new Error('x'), { name: 'ProxyConfigUnreadableError' }))).toBe(false)
  })

  it('read retry works without a live watcher and only once per read', async () => {
    const read = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockRejectedValueOnce(new Error('fetch failed'))
    await expect(withHarkEgressRetry('acc-read', 'messages', read)).rejects.toThrow('fetch failed')
    await expect(withHarkEgressRetry('acc-read', 'messages', read)).rejects.toThrow('fetch failed')
    // rotated once on the second failure, retried once, then gave up
    expect(hoisted.assignOneUnusedProxy).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('concurrent failing reads share one rotation and both retry', async () => {
    let release: (() => void) | undefined
    hoisted.assignOneUnusedProxy.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({ assigned: true, view: { mode: 'http', host: '3.3.3.3', port: 1, hasPassword: false }, probed: 1, removed: 0 })
        })
    )
    let calls = 0
    const read = vi.fn(async () => {
      calls += 1
      if (calls <= 3) throw new Error('fetch failed')
      return 'ok'
    })
    await expect(withHarkEgressRetry('acc-conc', 'messages', read)).rejects.toThrow()
    const a = withHarkEgressRetry('acc-conc', 'messages', read)
    const b = withHarkEgressRetry('acc-conc', 'quota', read)
    await flush()
    release?.()
    await expect(a).resolves.toBe('ok')
    await expect(b).resolves.toBe('ok')
    expect(hoisted.assignOneUnusedProxy).toHaveBeenCalledTimes(1)
  })
})
