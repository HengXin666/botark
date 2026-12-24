import { createServer, type Server } from 'node:http'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { MobileWorkspaceSnapshot } from '@shared/mobileSync'
import { RestApi } from './restApi'

const snap: MobileWorkspaceSnapshot = {
  version: 1, updatedAtMs: Date.now(), hostName: 'vps', selectedBotId: null,
  groups: [{ id: 'g1', name: 'G1', collapsed: false, localLocked: true }],
  bots: [{ id: 'bot1', platformId: 'hark', name: 'B1', groupId: 'g1', activeAccountId: 'h1', activeSessionId: 'p1', lastActivityAt: 1 }],
  accounts: { h1: { id: 'h1', platformId: 'hark', displayName: 'u@x.top', handle: 'u@x.top', status: 'online' } },
  messages: {},
  approvals: {},
  localLocks: ['u@x.top']
}

let server: Server
let base = ''
const api = new RestApi({
  version: 'test',
  getSnapshot: () => snap,
  invokeIpc: async () => ({ ok: true, data: { conversationId: 'p1', responseMessageId: 'm1' } }),
  apiToken: 'tok-local-lock-12345678',
  applyWorkspaceMetadata: async () => ({ ok: true })
} as never)

beforeAll(async () => {
  server = createServer((req, res) => { void api.handle(req, res, new URL(req.url || '/', 'http://x')).then(() => {}) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const a = server.address() as { port: number }
  base = `http://127.0.0.1:${a.port}`
})
afterAll(async () => { await new Promise<void>((r) => server.close(() => r())) })
afterEach(() => { delete process.env['BOTARK_WEB'] })

async function post(path: string, body: unknown) {
  const r = await fetch(base + path, { method: 'POST', headers: { authorization: 'Bearer tok-local-lock-12345678', 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: r.status, body: await r.json() }
}

describe('VPS local lock REST enforcement', () => {
  it('rejects sends and project creation with 403 account_locked_local_only on VPS runtime', async () => {
    process.env['BOTARK_WEB'] = '1'
    const m1 = await post('/api/v1/accounts/h1/projects/p1/messages', { text: 'hi' })
    expect(m1.status).toBe(403)
    expect(JSON.stringify(m1.body)).toContain('account_locked_local_only')
    const m2 = await post('/api/v1/bots/bot1/messages', { text: 'hi' })
    expect(m2.status).toBe(403)
    const cp = await post('/api/v1/accounts/h1/projects', { title: 'new' })
    expect(cp.status).toBe(403)
  })

  it('does not block local desktop runtime', async () => {
    const r = await post('/api/v1/accounts/h1/projects/p1/messages', { text: 'local ok', notify: false })
    expect(r.status).toBe(200)
  })
})
