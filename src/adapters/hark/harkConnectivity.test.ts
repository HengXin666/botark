import { describe, expect, it, vi } from 'vitest'
import {
  classifyHarkError,
  classifyHarkProbe,
  HARK_SIGNED_OUT_DETAIL,
  resolveHarkConnectivity,
  type HarkProbeStatus
} from './harkConnectivity'

const signedIn: HarkProbeStatus = { signedIn: true, handle: 'a@b.c', displayName: 'A' }
const signedOut: HarkProbeStatus = { signedIn: false }
const cloudflare: HarkProbeStatus = {
  signedIn: false,
  unavailable: true,
  error: { status: 403, code: 'hark_cloudflare_403', message: 'Hark 403: 当前代理出口被 Cloudflare 拦截' }
}
const timeout: HarkProbeStatus = {
  signedIn: false,
  unavailable: true,
  error: { message: 'Hark GET /api/auth/get-session timed out' }
}

function harness(probes: HarkProbeStatus[], rotations: boolean[] = []) {
  const probe = vi.fn(async () => {
    const next = probes.shift()
    if (!next) throw new Error('no more probes')
    return next
  })
  const rotate = vi.fn(async () => rotations.shift() ?? false)
  const sleep = vi.fn(async (_ms: number) => undefined)
  return { deps: { probe, rotate, sleep }, probe, rotate, sleep }
}

describe('classifyHarkProbe', () => {
  it('sorts probe answers into ok / signedOut / egress / transient', () => {
    expect(classifyHarkProbe(signedIn)).toBe('ok')
    expect(classifyHarkProbe(signedOut)).toBe('signedOut')
    expect(classifyHarkProbe(cloudflare)).toBe('egress')
    expect(classifyHarkProbe(timeout)).toBe('transient')
    expect(classifyHarkProbe({ signedIn: false, unavailable: true, error: { status: 401, message: 'x' } })).toBe(
      'signedOut'
    )
    expect(
      classifyHarkProbe({ signedIn: false, unavailable: true, error: { message: 'net::ERR_TUNNEL_CONNECTION_FAILED' } })
    ).toBe('egress')
  })

  it('classifies send errors the same way', () => {
    expect(classifyHarkError(new Error('Hark API error 403: <html>cloudflare'))).toBe('egress')
    expect(classifyHarkError(new Error('fetch failed'))).toBe('transient')
    expect(classifyHarkError(Object.assign(new Error('nope'), { code: 'not-connected' }))).toBe('signedOut')
  })
})

describe('resolveHarkConnectivity', () => {
  it('a single transient failure does not make the account offline', async () => {
    const h = harness([timeout, signedIn])
    const result = await resolveHarkConnectivity(h.deps)
    expect(result.status).toBe('online')
    expect(h.rotate).not.toHaveBeenCalled()
    expect(h.probe).toHaveBeenCalledTimes(2)
  })

  it('a Cloudflare 403 swaps the exit, then the account is online', async () => {
    const h = harness([cloudflare, signedIn], [true])
    const result = await resolveHarkConnectivity(h.deps)
    expect(result).toMatchObject({ status: 'online', rotations: 1 })
    expect(h.rotate).toHaveBeenCalledTimes(1)
  })

  it('stays offline with a reason once swaps are exhausted, with backoff between them', async () => {
    const h = harness([cloudflare, cloudflare, cloudflare, cloudflare], [true, true, true])
    const result = await resolveHarkConnectivity(h.deps, {
      transientRetries: 1,
      maxRotations: 3,
      backoffMs: [100, 200, 400]
    })
    expect(result).toMatchObject({ status: 'offline', reason: 'exhausted', rotations: 3 })
    if (result.status === 'offline') expect(result.detail).toContain('已自动换 3 次 IP')
    expect(h.rotate).toHaveBeenCalledTimes(3)
    expect(h.sleep.mock.calls.map((call) => call[0])).toEqual([100, 200, 400])
  })

  it('reports offline when the pool has no exit to swap to', async () => {
    const h = harness([cloudflare], [false])
    const result = await resolveHarkConnectivity(h.deps)
    expect(result).toMatchObject({ status: 'offline', reason: 'rotationFailed', rotations: 0 })
    if (result.status === 'offline') expect(result.detail).toContain('自动换 IP 失败')
  })

  it('repeated transient failures are treated as an exit problem', async () => {
    const h = harness([timeout, timeout, signedIn], [true])
    const result = await resolveHarkConnectivity(h.deps)
    expect(result).toMatchObject({ status: 'online', rotations: 1 })
  })

  it('a signed-out account goes offline without swapping proxies', async () => {
    const h = harness([signedOut])
    const result = await resolveHarkConnectivity(h.deps)
    expect(result).toMatchObject({ status: 'offline', reason: 'signedOut', detail: HARK_SIGNED_OUT_DETAIL })
    expect(h.rotate).not.toHaveBeenCalled()
  })

  it('a probe that throws counts as transient, not signed out', async () => {
    const h = harness([signedIn])
    h.probe.mockRejectedValueOnce(new Error('ipc closed'))
    const result = await resolveHarkConnectivity(h.deps)
    expect(result.status).toBe('online')
    expect(h.rotate).not.toHaveBeenCalled()
  })
})
