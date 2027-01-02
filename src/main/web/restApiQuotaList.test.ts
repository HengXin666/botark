import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest'
import type { MobileWorkspaceSnapshot } from '@shared/mobileSync'
import { QUOTA_FRESH_MS, RestApi } from './restApi'

const TOKEN = 'test-api-token-1234567890'
const hark = (id: string) => ({ id, platformId: 'hark', displayName: id, handle: `${id}@example.com`, status: 'online' })
const snapshot = {
  version: 1,
  updatedAtMs: Date.now(),
  hostName: 'test',
  groups: [],
  bots: [],
  accounts: { fast: hark('fast'), hung: hark('hung') },
  messages: {},
  approvals: {}
} as unknown as MobileWorkspaceSnapshot

async function listQuota(ms: number): Promise<{ elapsed: number; body: any }> {
  const api = new RestApi({
    version: '1.0.0-test',
    getSnapshot: () => snapshot,
    apiToken: TOKEN,
    quotaListAccountMs: ms,
    // hung stands for a Hark account whose billing read sits on its 30 s request timeout
    invokeIpc: (_channel, args) => ((args[0] as { accountId: string }).accountId === 'hung' ? new Promise(() => undefined) : Promise.resolve({ ok: true, data: { dailyUsed: 1 } }))
  })
  const server = createServer((req, res) => void api.handle(req, res, new URL(req.url || '/', 'http://localhost')))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no address')
  try {
    const started = Date.now()
    const res = await fetch(`http://127.0.0.1:${address.port}/api/v1/quota`, { headers: { Authorization: 'Bearer ' + TOKEN } })
    return { elapsed: Date.now() - started, body: await res.json() }
  } finally {
    api.dispose()
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  }
}

describe('GET /quota with one hanging account (HX-AIOA#1810)', () => {
  it('returns the other accounts on time and marks the slow one quota_timeout', async () => {
    const { elapsed, body } = await listQuota(200)
    expect(elapsed).toBeLessThan(2_000)
    const byId = Object.fromEntries(body.quotas.map((q: { accountId: string }) => [q.accountId, q]))
    expect(byId.fast).toMatchObject({ platform: 'hark', quota: { dailyUsed: 1 } })
    expect(byId.hung).toMatchObject({ error: { code: 'quota_timeout' } })
  })
})

describe('per-account quota cache (stale-while-revalidate)', () => {
  type Harness = { get: (path: string) => Promise<any>; reads: () => number; advance: (ms: number) => void; close: () => Promise<void> }
  // reply(n) answers the n-th upstream read (1-based); a thrown error / rejected promise stands for a failed read
  async function harness(reply: (n: number) => Promise<unknown>): Promise<Harness> {
    let now = 1_000_000
    let reads = 0
    const api = new RestApi({
      version: '1.0.0-test',
      getSnapshot: () => snapshot,
      apiToken: TOKEN,
      quotaNow: () => now,
      invokeIpc: () => reply(++reads)
    })
    const server = createServer((req, res) => void api.handle(req, res, new URL(req.url || '/', 'http://localhost')))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no address')
    return {
      get: async (path) => {
        const res = await fetch(`http://127.0.0.1:${address.port}${path}`, { headers: { Authorization: 'Bearer ' + TOKEN } })
        return { status: res.status, ...((await res.json()) as Record<string, unknown>) }
      },
      reads: () => reads,
      advance: (ms) => {
        now += ms
      },
      close: async () => {
        api.dispose()
        server.closeAllConnections()
        await new Promise<void>((r) => server.close(() => r()))
      }
    }
  }
  const ok = (n: number) => Promise.resolve({ ok: true, data: { dailyUsed: n } })
  const settle = () => new Promise((r) => setTimeout(r, 20))

  it('serves a fresh hit without reading upstream', async () => {
    const h = await harness(ok)
    try {
      const first = await h.get('/api/v1/accounts/fast/quota')
      expect(first).toMatchObject({ status: 200, quota: { dailyUsed: 1 }, cachedAt: 1_000_000, stale: false })
      h.advance(QUOTA_FRESH_MS - 1)
      const second = await h.get('/api/v1/accounts/fast/quota')
      expect(second).toMatchObject({ quota: { dailyUsed: 1 }, cachedAt: 1_000_000, stale: false })
      expect(h.reads()).toBe(1)
    } finally {
      await h.close()
    }
  })

  it('serves the stale value at once and refreshes it in the background once', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    const h = await harness(async (n) => {
      if (n > 1) await gate
      return { ok: true, data: { dailyUsed: n } }
    })
    try {
      await h.get('/api/v1/accounts/fast/quota')
      h.advance(QUOTA_FRESH_MS + 1)
      const [a, b] = await Promise.all([h.get('/api/v1/accounts/fast/quota'), h.get('/api/v1/accounts/fast/quota')])
      for (const r of [a, b]) expect(r).toMatchObject({ quota: { dailyUsed: 1 }, cachedAt: 1_000_000, stale: true })
      expect(h.reads()).toBe(2)
      release()
      await settle()
      expect(h.reads()).toBe(2)
      const after = await h.get('/api/v1/accounts/fast/quota')
      expect(after).toMatchObject({ quota: { dailyUsed: 2 }, cachedAt: 1_000_000 + QUOTA_FRESH_MS + 1, stale: false })
      expect(h.reads()).toBe(2)
    } finally {
      await h.close()
    }
  })

  it('reads upstream once for concurrent cold requests of one account', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    const h = await harness(async (n) => {
      await gate
      return { ok: true, data: { dailyUsed: n } }
    })
    try {
      const pending = Promise.all([1, 2, 3].map(() => h.get('/api/v1/accounts/fast/quota')))
      await settle()
      release()
      const results = await pending
      for (const r of results) expect(r).toMatchObject({ status: 200, quota: { dailyUsed: 1 } })
      expect(h.reads()).toBe(1)
    } finally {
      await h.close()
    }
  })

  it('keeps the good cache when a refresh fails, and a cold failure still errors', async () => {
    const h = await harness((n) => (n === 1 ? ok(1) : Promise.reject(new Error('upstream down'))))
    try {
      await h.get('/api/v1/accounts/fast/quota')
      h.advance(QUOTA_FRESH_MS + 1)
      expect(await h.get('/api/v1/accounts/fast/quota')).toMatchObject({ quota: { dailyUsed: 1 }, stale: true })
      await settle()
      expect(h.reads()).toBe(2)
      expect(await h.get('/api/v1/accounts/fast/quota')).toMatchObject({ quota: { dailyUsed: 1 }, cachedAt: 1_000_000, stale: true })
      const forced = await h.get('/api/v1/accounts/fast/quota?fresh=1')
      expect(forced.ok).toBe(false)
      expect(await h.get('/api/v1/accounts/fast/quota')).toMatchObject({ quota: { dailyUsed: 1 }, cachedAt: 1_000_000 })
      const cold = await h.get('/api/v1/accounts/hung/quota')
      expect(cold.ok).toBe(false)
    } finally {
      await h.close()
    }
  })

  it('fresh=1 reads upstream even inside the fresh window', async () => {
    const h = await harness(ok)
    try {
      await h.get('/api/v1/accounts/fast/quota')
      h.advance(1_000)
      const forced = await h.get('/api/v1/accounts/fast/quota?fresh=1')
      expect(forced).toMatchObject({ quota: { dailyUsed: 2 }, cachedAt: 1_001_000, stale: false })
      expect(h.reads()).toBe(2)
      const list = await h.get('/api/v1/quota?fresh=1')
      expect(h.reads()).toBe(4)
      expect(list.quotas.every((q: { cachedAt?: number }) => typeof q.cachedAt === 'number')).toBe(true)
    } finally {
      await h.close()
    }
  })

  it('GET /quota answers cached accounts at once even past the deadline', async () => {
    let hang = false
    const h = await harness((n) => (hang ? new Promise(() => undefined) : ok(n)))
    try {
      await h.get('/api/v1/quota')
      hang = true
      h.advance(QUOTA_FRESH_MS + 1)
      const started = Date.now()
      const list = await h.get('/api/v1/quota')
      expect(Date.now() - started).toBeLessThan(1_000)
      for (const q of list.quotas) expect(q).toMatchObject({ stale: true, cachedAt: 1_000_000 })
    } finally {
      await h.close()
    }
  })
})
