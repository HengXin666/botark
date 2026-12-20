import { describe, expect, it, vi } from 'vitest'
import { MuseControlPlane, MuseControlPlaneError, type FetchFn } from './controlPlane'
import { MuseGatewayError, MuseNativeGateway } from './gateway'

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/** muse.ai as seen through an exit it refuses: wake ok, every lease `503 lease_rejected`. */
function rejectingExit(): { fetch: FetchFn; leases: () => number } {
  let leases = 0
  const fetch: FetchFn = async (url) => {
    if (url.endsWith('/api/hatch/lease-vm')) {
      leases++
      return json(503, { error: 'VM lease unavailable', code: 'lease_rejected', upstreamStatus: 200 })
    }
    return json(200, { status: 'wake_requested' })
  }
  return { fetch, leases: () => leases }
}

describe('Muse control plane egress failures', () => {
  it('reports a refused exit as egress after one lease request', async () => {
    const exit = rejectingExit()
    const error = await new MuseControlPlane(exit.fetch).credentials().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(MuseControlPlaneError)
    expect((error as MuseControlPlaneError).code).toBe('egress')
    expect(exit.leases()).toBe(1)
  })

  it('reports an unreachable exit as egress', async () => {
    const fetch: FetchFn = async () => {
      throw new TypeError('net::ERR_TUNNEL_CONNECTION_FAILED')
    }
    const error = await new MuseControlPlane(fetch).leaseVm().catch((e: unknown) => e)
    expect((error as MuseControlPlaneError).code).toBe('egress')
  })

  it('keeps a plain 503 without lease_rejected as an http error', async () => {
    const fetch: FetchFn = async () => json(503, { error: 'busy' })
    const error = await new MuseControlPlane(fetch).leaseVm().catch((e: unknown) => e)
    expect((error as MuseControlPlaneError).code).toBe('http')
  })
})

describe('Muse gateway egress recovery', () => {
  it('swaps the exit and retries before giving up', async () => {
    const exit = rejectingExit()
    const recoverEgress = vi.fn(async () => true)
    const gateway = new MuseNativeGateway({ fetch: exit.fetch, recoverEgress })
    const error = await gateway.connect().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(MuseGatewayError)
    expect((error as MuseGatewayError).code).toBe('egress')
    expect(recoverEgress).toHaveBeenCalledTimes(6)
    expect(exit.leases()).toBe(7)
  })

  it('stops at once when no other exit is available', async () => {
    const exit = rejectingExit()
    const recoverEgress = vi.fn(async () => false)
    const error = await new MuseNativeGateway({ fetch: exit.fetch, recoverEgress }).connect().catch((e: unknown) => e)
    expect((error as MuseGatewayError).code).toBe('egress')
    expect(recoverEgress).toHaveBeenCalledTimes(1)
    expect(exit.leases()).toBe(1)
  })
})
