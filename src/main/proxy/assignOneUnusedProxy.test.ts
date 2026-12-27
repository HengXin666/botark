import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'bothub-proxy-assign-'))
const setProxy = vi.fn(async (_cfg: unknown) => undefined)

// Deterministic probe: host '10.0.0.1' is dead, every other endpoint is live.
const probe = vi.hoisted(() => vi.fn())
const harkProbe = vi.hoisted(() => vi.fn())
const platformProbe = vi.hoisted(() => vi.fn())
vi.mock('./proxyProbe', () => ({
  probeProxyNode: probe,
  probeHarkProxyNode: harkProbe,
  probePlatformProxyNode: platformProbe,
  buildAccountProxyUrl: (cfg: { mode: string; host?: string; port?: number }) =>
    cfg.mode === 'direct' || !cfg.host || !cfg.port ? null : `${cfg.mode}://${cfg.host}:${cfg.port}`
}))
vi.mock('electron', () => ({
  app: { getPath: () => dir },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (plain: string) => Buffer.from('enc:' + plain),
    decryptStringAsync: async (buf: Buffer) => ({ result: buf.toString().slice(4) })
  },
  session: { fromPartition: () => ({ setProxy }) }
}))
vi.mock('../webContentsViewManager', () => ({ partitionForAccount: (id: string) => `persist:test-${id}` }))

const { assignOneUnusedProxy, purgeBlockedProxyPool, clearProxyCooldowns } = await import('./accountProxy')

const enc = (cfg: object) => Buffer.from('enc:' + JSON.stringify(cfg)).toString('base64')
const poolPath = () => join(dir, 'muse-proxy-pool.json')
const accountPath = () => join(dir, 'muse-account-proxy.json')
const readPool = () => JSON.parse(readFileSync(poolPath(), 'utf8')) as Array<{ id: string; enc: string; assignedAccountId?: string }>
const readAccounts = () => JSON.parse(readFileSync(accountPath(), 'utf8')) as Record<string, { enc: string }>

beforeEach(() => {
  vi.restoreAllMocks()
  clearProxyCooldowns()
  probe.mockReset()
  harkProbe.mockReset()
  platformProbe.mockReset()
  platformProbe.mockImplementation(async (cfg: { host?: string }) => ({ ok: cfg.host !== '10.0.0.1', reachable: cfg.host !== '10.0.0.1' }))
  setProxy.mockClear()
  probe.mockImplementation(async (cfg: { host?: string }) => ({ ok: cfg.host !== '10.0.0.1' }))
  harkProbe.mockImplementation(async (cfg: { host?: string }) => ({
    ok: cfg.host === '10.0.0.8',
    reachable: cfg.host !== '10.0.0.1'
  }))
  writeFileSync(poolPath(), JSON.stringify([]))
  writeFileSync(accountPath(), JSON.stringify({}))
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('purgeBlockedProxyPool', () => {
  it('removes 良心云 endpoints from pool and account bindings', async () => {
    writeFileSync(poolPath(), JSON.stringify([
      { id: 'bad', enc: enc({ mode: 'http', host: 'aws-link1.lxyun.xyz', port: 443 }) },
      { id: 'good', enc: enc({ mode: 'http', host: '10.0.0.2', port: 8080 }) }
    ]))
    writeFileSync(accountPath(), JSON.stringify({
      acc1: { enc: enc({ mode: 'http', host: 'aws-link1.lxyun.xyz', port: 443 }) }
    }))
    const result = await purgeBlockedProxyPool()
    expect(result).toEqual({ pool: 1, accounts: 1 })
    expect(readPool().map((s) => s.id)).toEqual(['good'])
    expect(readAccounts()).toEqual({})
  })
})

describe('assignOneUnusedProxy', () => {
  it('binds a free live node, drops dead ones and writes the pool assignment', async () => {
    writeFileSync(poolPath(), JSON.stringify([
      { id: 'dead', enc: enc({ mode: 'http', host: '10.0.0.1', port: 8080 }) },
      { id: 'live', enc: enc({ mode: 'http', host: '10.0.0.2', port: 8080 }) },
      { id: 'busy', enc: enc({ mode: 'socks5', host: '10.0.0.3', port: 1080 }), assignedAccountId: 'other' }
    ]))
    const result = await assignOneUnusedProxy('acc1')
    expect(result).toMatchObject({ assigned: true, removed: 1 })
    if (!result.assigned) throw new Error('expected a successful assignment')
    expect(result.view).toMatchObject({ mode: 'http', host: '10.0.0.2', port: 8080 })
    // dead removed, chosen bound to acc1, other account's slot untouched
    expect(readPool().map((s) => [s.id, s.assignedAccountId])).toEqual([
      ['live', 'acc1'],
      ['busy', 'other']
    ])
    expect(readAccounts()['acc1']).toBeDefined()
    expect(setProxy).toHaveBeenCalled()
  })

  it('releases the account\'s old slot when swapping to a working node', async () => {
    writeFileSync(poolPath(), JSON.stringify([
      { id: 'old', enc: enc({ mode: 'http', host: '10.0.0.9', port: 8080 }), assignedAccountId: 'acc1' },
      { id: 'fresh', enc: enc({ mode: 'http', host: '10.0.0.8', port: 8080 }) }
    ]))
    const result = await assignOneUnusedProxy('acc1')
    expect(result.assigned).toBe(true)
    expect(readPool().map((s) => [s.id, s.assignedAccountId])).toEqual([
      ['old', undefined],
      ['fresh', 'acc1']
    ])
  })

  it('does not touch the account config when no free live node exists', async () => {
    writeFileSync(poolPath(), JSON.stringify([
      { id: 'dead', enc: enc({ mode: 'http', host: '10.0.0.1', port: 8080 }) },
      { id: 'busy', enc: enc({ mode: 'http', host: '10.0.0.5', port: 8080 }), assignedAccountId: 'acc1' }
    ]))
    writeFileSync(accountPath(), JSON.stringify({ acc1: { enc: enc({ mode: 'http', host: '10.0.0.5', port: 8080 }) } }))
    const result = await assignOneUnusedProxy('acc1')
    expect(result).toMatchObject({ assigned: false, removed: 1, probed: 1 })
    // only the dead slot is removed; the account keeps its proxy and its slot
    expect(readPool().map((s) => [s.id, s.assignedAccountId])).toEqual([['busy', 'acc1']])
    expect(readAccounts()['acc1']).toBeDefined()
    expect(setProxy).not.toHaveBeenCalled()
  })

  it('skips Hark-cloudflare-blocked nodes without deleting them', async () => {
    writeFileSync(poolPath(), JSON.stringify([
      { id: 'blocked', enc: enc({ mode: 'http', host: '10.0.0.2', port: 8080 }) },
      { id: 'hark-ok', enc: enc({ mode: 'http', host: '10.0.0.8', port: 8080 }) }
    ]))
    const result = await assignOneUnusedProxy('acc1', 'hark')
    expect(result).toMatchObject({ assigned: true, blocked: 1 })
    expect(harkProbe).toHaveBeenCalledTimes(2)
    // The blocked node stays in the pool for other platforms; only the usable
    // node is bound to this Hark account.
    expect(readPool().map((s) => [s.id, s.assignedAccountId])).toEqual([
      ['blocked', undefined],
      ['hark-ok', 'acc1']
    ])
  })

  it('reclaims a stale account slot when no free live node exists', async () => {
    writeFileSync(poolPath(), JSON.stringify([
      { id: 'stale', enc: enc({ mode: 'http', host: '10.0.0.8', port: 8080 }), assignedAccountId: 'old' },
      { id: 'other', enc: enc({ mode: 'http', host: '10.0.0.9', port: 8080 }), assignedAccountId: 'other' }
    ]))
    writeFileSync(accountPath(), JSON.stringify({
      old: { enc: enc({ mode: 'http', host: '10.0.0.8', port: 8080 }) }
    }))
    const result = await assignOneUnusedProxy('acc1', undefined, ['old'])
    expect(result).toMatchObject({ assigned: true, reclaimedFrom: 'old' })
    expect(readPool().map((s) => [s.id, s.assignedAccountId])).toEqual([
      ['stale', 'acc1'],
      ['other', 'other']
    ])
    expect(readAccounts()['old']).toBeUndefined()
    expect(readAccounts()['acc1']).toBeDefined()
  })

  it('reports no probe when the pool has no free slot at all', async () => {
    writeFileSync(poolPath(), JSON.stringify([
      { id: 'busy', enc: enc({ mode: 'http', host: '10.0.0.5', port: 8080 }), assignedAccountId: 'other' }
    ]))
    const result = await assignOneUnusedProxy('acc1')
    expect(result).toMatchObject({ assigned: false, probed: 0, removed: 0 })
    expect(probe).not.toHaveBeenCalled()
    expect(readPool().map((s) => s.id)).toEqual(['busy'])
  })

  it('Hark swap picks a random live node instead of always the first', async () => {
    harkProbe.mockImplementation(async () => ({ ok: true, reachable: true }))
    writeFileSync(poolPath(), JSON.stringify([
      { id: 'n1', enc: enc({ mode: 'http', host: '10.1.0.1', port: 8080 }) },
      { id: 'n2', enc: enc({ mode: 'http', host: '10.1.0.2', port: 8080 }) },
      { id: 'n3', enc: enc({ mode: 'http', host: '10.1.0.3', port: 8080 }) }
    ]))
    vi.spyOn(Math, 'random').mockReturnValue(0.999)
    const result = await assignOneUnusedProxy('acc1', 'hark')
    if (!result.assigned) throw new Error('expected a successful assignment')
    expect(result.view.host).toBe('10.1.0.3')
  })

  it('Hark swap cools down the failing old exit and blocked nodes', async () => {
    harkProbe.mockImplementation(async (cfg: { host?: string }) => ({
      ok: cfg.host !== '10.2.0.9',
      reachable: true
    }))
    writeFileSync(poolPath(), JSON.stringify([
      { id: 'old', enc: enc({ mode: 'http', host: '10.2.0.1', port: 8080 }), assignedAccountId: 'acc1' },
      { id: 'cf', enc: enc({ mode: 'http', host: '10.2.0.9', port: 8080 }) },
      { id: 'a', enc: enc({ mode: 'http', host: '10.2.0.2', port: 8080 }) }
    ]))
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const first = await assignOneUnusedProxy('acc1', 'hark')
    if (!first.assigned) throw new Error('expected a successful assignment')
    expect(first.view.host).toBe('10.2.0.2')
    // a 交给别人; 'old' 已经释放成空闲, 但在冷却里不能被再挑回来; 'cf' 被拦过也在冷却
    harkProbe.mockClear()
    writeFileSync(poolPath(), JSON.stringify([
      ...readPool().map((s) => (s.id === 'a' ? { ...s, assignedAccountId: 'other' } : s)),
      { id: 'b', enc: enc({ mode: 'http', host: '10.2.0.3', port: 8080 }) }
    ]))
    const second = await assignOneUnusedProxy('acc2', 'hark')
    if (!second.assigned) throw new Error('expected a successful assignment')
    expect(second.view.host).toBe('10.2.0.3')
    const probedHosts = harkProbe.mock.calls.map((c) => (c[0] as { host: string }).host)
    expect(probedHosts).not.toContain('10.2.0.1')
    expect(probedHosts).not.toContain('10.2.0.9')
  })

  it('never cools the shared load-balance slot (mihomo rotates per connection)', async () => {
    harkProbe.mockImplementation(async () => ({ ok: true, reachable: true }))
    writeFileSync(poolPath(), JSON.stringify([
      { id: 'px_mihomo_lb', enc: enc({ mode: 'socks5', host: '127.0.0.1', port: 18800 }), source: 'mihomo', shared: true }
    ]))
    writeFileSync(accountPath(), JSON.stringify({ acc1: { enc: enc({ mode: 'socks5', host: '127.0.0.1', port: 18800 }) } }))
    const first = await assignOneUnusedProxy('acc1', 'hark')
    const second = await assignOneUnusedProxy('acc1', 'hark')
    expect(first.assigned).toBe(true)
    expect(second.assigned).toBe(true)
    // 共享的负载均衡口不绑给任何账号, 也不进冷却 (第二次照样能挑到)
    expect(readPool().map((s) => [s.id, s.assignedAccountId])).toEqual([['px_mihomo_lb', undefined]])
  })

  it('takes the first accepted exit without waiting for the slowest dead candidate', async () => {
    writeFileSync(poolPath(), JSON.stringify([
      { id: 'fast', enc: enc({ mode: 'http', host: '10.3.0.2', port: 8080 }) },
      { id: 'hang-1', enc: enc({ mode: 'http', host: '10.3.0.3', port: 8080 }) },
      { id: 'hang-2', enc: enc({ mode: 'http', host: '10.3.0.4', port: 8080 }) },
      { id: 'refused', enc: enc({ mode: 'http', host: '10.3.0.1', port: 8080 }) }
    ]))
    const check = async (cfg: { host?: string }): Promise<'ok' | 'refused' | 'dead'> => {
      if (cfg.host === '10.3.0.2') return 'ok'
      if (cfg.host === '10.3.0.1') return 'refused'
      await new Promise((resolve) => setTimeout(resolve, 2000))
      return 'dead'
    }
    const started = Date.now()
    const result = await assignOneUnusedProxy('acc1', 'muse', [], check)
    expect(result.assigned).toBe(true)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('still probes the whole budget when every candidate is dead', async () => {
    writeFileSync(poolPath(), JSON.stringify(Array.from({ length: 10 }, (_, i) => ({
      id: 'dead-' + i,
      enc: enc({ mode: 'http', host: '10.4.0.' + (i + 1), port: 8080 })
    }))))
    const check = async (): Promise<'dead'> => 'dead'
    const result = await assignOneUnusedProxy('acc1', 'muse', [], check)
    expect(result).toMatchObject({ assigned: false, probed: 10, removed: 10 })
    expect(readPool()).toHaveLength(0)
  })

  it('finds a live exit after the first batch is all dead', async () => {
    writeFileSync(poolPath(), JSON.stringify(Array.from({ length: 10 }, (_, i) => ({
      id: 'tail-' + i,
      enc: enc({ mode: 'http', host: '10.5.0.' + (i + 1), port: 8080 })
    }))))
    const check = async (cfg: { host?: string }): Promise<'ok' | 'dead'> =>
      cfg.host === '10.5.0.10' ? 'ok' : 'dead'
    const result = await assignOneUnusedProxy('acc1', 'muse', [], check)
    expect(result.assigned).toBe(true)
  })

  it('stops checkExit probing at the request deadline and fans out wider than 6', async () => {
    writeFileSync(poolPath(), JSON.stringify(Array.from({ length: 20 }, (_, i) => ({
      id: 'slow-' + i,
      enc: enc({ mode: 'http', host: '10.6.0.' + (i + 1), port: 8080 })
    }))))
    let active = 0
    let maxActive = 0
    const check = async (): Promise<'refused'> => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 50))
      active -= 1
      return 'refused'
    }
    const started = Date.now()
    const result = await assignOneUnusedProxy('acc1', 'muse', [], check, {
      checkExitBatchSize: 20,
      checkExitDeadlineAt: Date.now() + 20
    })
    expect(result.assigned).toBe(false)
    expect(maxActive).toBeGreaterThan(6)
    expect(Date.now() - started).toBeLessThan(500)
    expect(result.probed).toBeLessThan(20)
  })
})
