import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/botark-mihomo-test', getAppPath: () => '/tmp' }
}))

const { buildMihomoConfig, LOAD_BALANCE_PORT, RELAY_PORT } = await import('./mihomoManager')

function node(i: number) {
  return {
    server: '10.0.0.' + i,
    port: 443,
    uuid: 'uuid-' + i,
    tls: true,
    servername: 'node-' + i + '.example',
    network: 'tcp' as const,
    wsPath: '/',
    wsHost: 'node-' + i + '.example'
  }
}

describe('buildMihomoConfig load balancing', () => {
  it('puts every upstream in one load-balance group behind exactly one listener', () => {
    const cfg = buildMihomoConfig({
      nodes: [node(1), node(2), node(3)],
      relays: [],
      controllerSocket: '/tmp/test.sock'
    })
    const listeners = cfg['listeners'] as Array<Record<string, unknown>>
    const groups = cfg['proxy-groups'] as Array<Record<string, unknown>>
    const proxies = cfg['proxies'] as Array<Record<string, unknown>>
    expect(proxies).toHaveLength(3)
    expect(listeners).toHaveLength(1)
    expect(listeners[0]).toMatchObject({ type: 'socks', port: LOAD_BALANCE_PORT, proxy: 'botark-load-balance' })
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ type: 'load-balance', strategy: 'round-robin' })
    expect(groups[0]['proxies']).toEqual(['n0', 'n1', 'n2'])
    // A dead upstream must be skipped quickly, not stay selectable for 5 minutes.
    expect(groups[0]['interval']).toBe(60)
    expect(new Set(listeners.map((l) => l['port'])).size).toBe(1)
  })

  it('collapses every mobile relay into one authenticated listener', () => {
    const relays = Array.from({ length: 20 }, (_, i) => ({ mode: 'socks5' as const, host: '127.0.0.1', port: 20000 + i }))
    const cfg = buildMihomoConfig({
      nodes: [node(1)],
      relays,
      auth: { username: 'u', password: 'p' },
      controllerSocket: '/tmp/test.sock'
    })
    const listeners = cfg['listeners'] as Array<Record<string, unknown>>
    expect(listeners).toHaveLength(2)
    expect(listeners.filter((l) => l['port'] === RELAY_PORT)).toHaveLength(1)
    expect(listeners.find((l) => l['port'] === RELAY_PORT)).toMatchObject({ listen: '0.0.0.0' })
  })

  it('adds no listener when there are no nodes', () => {
    const cfg = buildMihomoConfig({ nodes: [], relays: [], controllerSocket: '/tmp/test.sock' })
    expect(cfg['listeners']).toEqual([])
    expect(cfg['proxy-groups']).toEqual([])
  })
})
