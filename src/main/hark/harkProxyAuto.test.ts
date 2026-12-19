import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  loadProxyConfig: vi.fn(),
  probeHarkProxyNode: vi.fn(),
  assignOneUnusedProxy: vi.fn(),
  applyProxyToPartition: vi.fn()
}))

vi.mock('../proxy/accountProxy', () => ({
  loadProxyConfig: hoisted.loadProxyConfig,
  probeHarkProxyNode: hoisted.probeHarkProxyNode,
  assignOneUnusedProxy: hoisted.assignOneUnusedProxy,
  applyProxyToPartition: hoisted.applyProxyToPartition
}))

import {
  ensureHarkAutoProxy,
  getHarkProxyAutoDiagnostics,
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
})
