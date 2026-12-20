import { describe, expect, it, vi } from 'vitest'
import { swapMuseEgress } from './museEgress'

function deps(mode: 'direct' | 'https', assigned = true) {
  const d = {
    loadProxyConfig: vi.fn(async () => ({ mode, host: mode === 'direct' ? undefined : 'exit.example', port: 443 })),
    assignOneUnusedProxy: vi.fn(async () => ({ assigned, probed: 4, removed: 0, blocked: 0 })),
    closePartitionConnections: vi.fn(async () => undefined),
    leaseThrough: vi.fn(async () => 'ok' as const)
  }
  return { d, load: async () => d as never }
}

describe('swapMuseEgress', () => {
  it('moves a proxied account to another pool exit and drops old sockets', async () => {
    const { d, load } = deps('https')
    await expect(swapMuseEgress('acc_muse_a', 'lease_rejected', load)).resolves.toBe(true)
    expect(d.assignOneUnusedProxy).toHaveBeenCalledWith('acc_muse_a', 'muse', [], expect.any(Function))
    // The pool check asks muse.ai for this account's lease through the candidate exit.
    const check = (d.assignOneUnusedProxy.mock.calls[0] as unknown[])[3] as (cfg: unknown) => Promise<string>
    await expect(check({ mode: 'https', host: 'cand.example', port: 443 })).resolves.toBe('ok')
    expect(d.leaseThrough).toHaveBeenCalledWith('acc_muse_a', { mode: 'https', host: 'cand.example', port: 443 })
    expect(d.closePartitionConnections).toHaveBeenCalledWith('acc_muse_a')
  })

  it('never gives a direct account a proxy', async () => {
    const { d, load } = deps('direct')
    await expect(swapMuseEgress('acc_muse_b', 'timeout', load)).resolves.toBe(false)
    expect(d.assignOneUnusedProxy).not.toHaveBeenCalled()
  })

  it('reports false when the pool has no working exit', async () => {
    const { load } = deps('https', false)
    await expect(swapMuseEgress('acc_muse_c', 'timeout', load)).resolves.toBe(false)
  })

  it('shares one swap between concurrent callers of the same account', async () => {
    const { d, load } = deps('https')
    const [a, b] = await Promise.all([swapMuseEgress('acc_muse_d', 'x', load), swapMuseEgress('acc_muse_d', 'y', load)])
    expect([a, b]).toEqual([true, true])
    expect(d.assignOneUnusedProxy).toHaveBeenCalledTimes(1)
  })
})
