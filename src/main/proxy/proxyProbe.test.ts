import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('./proxyTransport', () => ({ proxyFetch: hoisted.fetch }))

const { buildAccountProxyUrl, probeHarkProxyNode, probePlatformProxyNode } = await import('./proxyProbe')

const cfg = { mode: 'http' as const, host: '203.0.113.9', port: 8080 }

beforeEach(() => hoisted.fetch.mockReset())

describe('buildAccountProxyUrl', () => {
  it('preserves the https proxy scheme', () => {
    expect(buildAccountProxyUrl({ mode: 'https', host: '203.0.113.9', port: 443 }))
      .toBe('https://203.0.113.9:443')
  })

  it('keeps http and socks schemes', () => {
    expect(buildAccountProxyUrl({ mode: 'http', host: '203.0.113.9', port: 8080 }))
      .toBe('http://203.0.113.9:8080')
    expect(buildAccountProxyUrl({ mode: 'socks5h', host: '203.0.113.9', port: 1080 }))
      .toBe('socks5h://203.0.113.9:1080')
  })
})

describe('probeHarkProxyNode', () => {
  it('accepts a proxy whose Hark auth endpoint answers ok', async () => {
    hoisted.fetch.mockResolvedValue(new Response('{"ok":true}', { status: 200 }))
    await expect(probeHarkProxyNode(cfg, 1000)).resolves.toMatchObject({ ok: true, reachable: true, status: 200 })
    expect(hoisted.fetch).toHaveBeenCalledWith(
      'http://203.0.113.9:8080',
      'https://app.hark.com/api/auth/ok',
      expect.objectContaining({ method: 'GET', redirect: 'manual' })
    )
  })

  it('keeps a live but Cloudflare-blocked node out of dead-node cleanup', async () => {
    hoisted.fetch.mockResolvedValue(
      new Response('<!DOCTYPE html><title>Just a moment...</title>', { status: 403 })
    )
    await expect(probeHarkProxyNode(cfg, 1000)).resolves.toMatchObject({
      ok: false,
      reachable: true,
      status: 403,
      cloudflare: true
    })
  })

})

describe('probePlatformProxyNode', () => {
  it('probes the platform home, not Hark', async () => {
    hoisted.fetch.mockResolvedValue(new Response('<html>ok</html>', { status: 200 }))
    await expect(probePlatformProxyNode(cfg, 1000)).resolves.toMatchObject({ ok: true, reachable: true })
    expect(hoisted.fetch).toHaveBeenCalledWith('http://203.0.113.9:8080', expect.stringMatching(/^https:\/\//), expect.anything())
  })
})
