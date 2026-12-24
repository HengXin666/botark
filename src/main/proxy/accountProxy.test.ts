import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'bothub-proxy-'))
const setProxy = vi.fn(async (_cfg: unknown) => undefined)
let encryptionAvailable = true
const appListeners = new Map<string, (...args: unknown[]) => void>()
const fromPartition = vi.fn((_partition: string) => ({ setProxy }))

vi.mock('electron', () => ({
  app: {
    getPath: () => dir,
    on: (event: string, listener: (...args: unknown[]) => void) => appListeners.set(event, listener)
  },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => encryptionAvailable,
    decryptStringAsync: async () => {
      throw new Error('bad key')
    }
  },
  session: { fromPartition: (partition: string) => fromPartition(partition) }
}))
vi.mock('../webContentsViewManager', () => ({ partitionForAccount: (id: string) => `persist:test-${id}` }))

const { applyAllStoredProxies, applyProxyToPartition, loadProxyConfig, setForbidDirectEnabled, ProxyConfigUnreadableError, storedAccountForStoragePath } =
  await import('./accountProxy')
const { parseSubscription, subscriptionNodesToLines } = await import('./subscription')

afterAll(() => rmSync(dir, { recursive: true, force: true }))
beforeEach(() => {
  setProxy.mockClear()
  fromPartition.mockClear()
  encryptionAvailable = true
  writeFileSync(join(dir, 'muse-account-proxy.json'), JSON.stringify({ acc1: { enc: 'AAAA' } }))
})

describe('account proxy fails closed', () => {
  it('does not report direct when a stored proxy cannot be decrypted', async () => {
    await expect(loadProxyConfig('acc1')).rejects.toBeInstanceOf(ProxyConfigUnreadableError)
    encryptionAvailable = false
    await expect(loadProxyConfig('acc1')).rejects.toBeInstanceOf(ProxyConfigUnreadableError)
  })

  it('blocks the partition instead of going direct', async () => {
    await expect(applyProxyToPartition('acc1')).rejects.toBeInstanceOf(ProxyConfigUnreadableError)
    expect(setProxy).toHaveBeenCalledWith(expect.objectContaining({ proxyRules: 'http://127.0.0.1:9' }))
  })

  it('forbids direct by default and routes unconfigured accounts through the fallback proxy', async () => {
    await expect(loadProxyConfig('nobody')).resolves.toMatchObject({ mode: 'socks5', host: '127.0.0.1', port: 18800 })
    await applyProxyToPartition('nobody')
    expect(setProxy).toHaveBeenCalledWith(expect.objectContaining({ proxyRules: expect.stringContaining('socks5://127.0.0.1:18800') }))
  })

  it('allows direct system network stack only when forbidDirect is explicitly turned off', async () => {
    writeFileSync(join(dir, 'forbid-direct.json'), JSON.stringify({ forbidDirect: false }))
    await setForbidDirectEnabled(false, ['nobody2'])
    try {
      await expect(loadProxyConfig('nobody2')).resolves.toEqual({ mode: 'direct' })
      await applyProxyToPartition('nobody2')
      expect(setProxy).toHaveBeenCalledWith({ mode: 'system' })
    } finally {
      writeFileSync(join(dir, 'forbid-direct.json'), JSON.stringify({ forbidDirect: true }))
      await setForbidDirectEnabled(true)
    }
  })

  it('does not open every stored partition at startup', async () => {
    writeFileSync(
      join(dir, 'muse-account-proxy.json'),
      JSON.stringify(Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`acc${i}`, { enc: 'AAAA' }])))
    )
    await applyAllStoredProxies(vi.fn())
    expect(fromPartition).not.toHaveBeenCalled()
    expect(setProxy).not.toHaveBeenCalled()
    expect(appListeners.has('session-created')).toBe(true)
  })

  it('blocks a stored partition as soon as it is created, then keeps it blocked when unreadable', async () => {
    await applyAllStoredProxies(vi.fn())
    const onCreated = appListeners.get('session-created')!
    const created = { storagePath: join(dir, 'Partitions', 'test-acc1'), setProxy: vi.fn(async () => undefined) }
    onCreated(created)
    // Synchronously, before the creator can send a request.
    expect(created.setProxy).toHaveBeenCalledWith({ proxyRules: 'http://127.0.0.1:9', proxyBypassRules: '' })
    await new Promise((r) => setTimeout(r, 10))
    // The stored config is then applied; it cannot be decrypted, so it stays blocked.
    expect(fromPartition).toHaveBeenCalledWith('persist:test-acc1')
    expect(setProxy).toHaveBeenCalled()
    for (const [cfg] of setProxy.mock.calls) expect(cfg).toMatchObject({ proxyRules: 'http://127.0.0.1:9' })
  })

  it('ignores sessions without a stored proxy', async () => {
    await applyAllStoredProxies(vi.fn())
    const created = { storagePath: join(dir, 'Partitions', 'test-other'), setProxy: vi.fn(async () => undefined) }
    appListeners.get('session-created')!(created)
    appListeners.get('session-created')!({ storagePath: null, setProxy: created.setProxy })
    expect(created.setProxy).not.toHaveBeenCalled()
  })

  it('maps a partition directory back to its account', () => {
    expect(storedAccountForStoragePath('/u/Partitions/test-acc2/', ['acc1', 'acc2'])).toBe('acc2')
    expect(storedAccountForStoragePath('/u/Partitions/TEST-ACC1', ['acc1'])).toBe('acc1')
    expect(storedAccountForStoragePath('/u', ['acc1'])).toBeUndefined()
  })
})

describe('subscription parsing', () => {
  it('keeps an https proxy line as https mode', async () => {
    const { parseProxyLine } = await import('./proxySubscription')
    expect(parseProxyLine('https://userA:pwdA@203.0.113.12:443')).toMatchObject({
      mode: 'https',
      host: '203.0.113.12',
      port: 443,
      username: 'userA',
      password: 'pwdA'
    })
  })

  it('collects http/socks5 lines and skips protocol nodes', () => {
    const text = [
      'vless://11111111-1111-1111-1111-111111111111@203.0.113.10:443#a',
      'http://userA:pwdA@203.0.113.12:3129',
      'socks5://userB:pwdB@203.0.113.13:1080',
      '203.0.113.14:8080'
    ].join('\n')
    const r = parseSubscription(text)
    expect(r.format).toBe('uri-list')
    expect(r.nodes.length).toBe(3)
    expect(subscriptionNodesToLines(r.nodes).split('\n').length).toBe(3)
    expect(r.skipped).toBe(1)
  })

  it('sniffs base64-wrapped uri lists by content', () => {
    const inner = 'ss://x@203.0.113.21:8388#s1\nhttp://u:p@203.0.113.22:3129'
    const r = parseSubscription(Buffer.from(inner).toString('base64'))
    expect(r.format).toBe('base64-uri')
    expect(r.nodes.length).toBe(1)
    expect(r.skipped).toBe(1)
  })

  it('reads http/socks5 entries from clash yaml', () => {
    const text = 'proxies:\n  - name: h1\n    type: http\n    server: 203.0.113.31\n    port: 3129\n    username: u1\n    password: p1\n  - name: s1\n    type: socks5\n    server: 203.0.113.32\n    port: 1080\n'
    const r = parseSubscription(text)
    expect(r.format).toBe('clash-yaml')
    expect(r.nodes.length).toBe(2)
    expect(subscriptionNodesToLines(r.nodes)).toContain('http://')
  })

  it('builds host-only proxyRules for a credentialed node', async () => {
    await applyProxyToPartition('acc1', {
      mode: 'http',
      host: '203.0.113.12',
      port: 3129,
      username: 'userA',
      password: 'pwdA'
    })
    expect(setProxy).toHaveBeenCalledWith(expect.objectContaining({
      proxyRules: 'http://203.0.113.12:3129',
      proxyBypassRules: '<local>'
    }))
  })

  it('keeps the https scheme in proxyRules', async () => {
    await applyProxyToPartition('acc2', {
      mode: 'https',
      host: '203.0.113.13',
      port: 443
    })
    expect(setProxy).toHaveBeenCalledWith(expect.objectContaining({
      proxyRules: 'https://203.0.113.13:443',
      proxyBypassRules: '<local>'
    }))
  })

  it('maps clash https and tls:true http entries to https mode', () => {
    const text = 'proxies:\n  - name: h1\n    type: https\n    server: 203.0.113.41\n    port: 443\n  - name: h2\n    type: http\n    tls: true\n    server: 203.0.113.42\n    port: 8443\n'
    const r = parseSubscription(text)
    expect(r.format).toBe('clash-yaml')
    expect(r.nodes.map((n) => n.mode)).toEqual(['https', 'https'])
  })
})
describe('proxy selection', () => {
  it('rejects 良心云 hosts before probing', async () => {
    const { selectProxyNodes } = await import('./subscription')
    const report = await selectProxyNodes([
      { mode: 'http', host: 'aws-link1.lxyun.xyz', port: 443 },
      { mode: 'http', host: '203.0.113.10', port: 3129 }
    ])
    expect(report.nodes.map((n) => n.host)).toEqual(['203.0.113.10'])
    expect(report.rejected.some((r) => r.reason === 'blocked_source')).toBe(true)
  })

  it('keeps public http/socks5 endpoints and drops loopback and duplicates', async () => {
    const { selectProxyNodes } = await import('./subscription')
    const report = await selectProxyNodes([
      { mode: 'http', host: '203.0.113.10', port: 3129 },
      { mode: 'socks5', host: '127.0.0.1', port: 1080 },
      { mode: 'http', host: '192.168.1.5', port: 8080 },
      { mode: 'http', host: '203.0.113.10', port: 3129 },
      { mode: 'socks5h', host: '203.0.113.11', port: 1080 } as never
    ])
    expect(report.candidates).toBe(5)
    expect(report.kept).toBe(1)
    expect(report.nodes[0]?.host).toBe('203.0.113.10')
    expect(report.rejected.some((r) => r.reason === 'non_public_ip')).toBe(true)
  })
})
