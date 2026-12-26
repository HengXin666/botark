import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest'
import type { MobileWorkspaceSnapshot } from '@shared/mobileSync'
import { RestApi } from './restApi'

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
