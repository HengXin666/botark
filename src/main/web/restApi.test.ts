import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { MobileWorkspaceSnapshot } from '@shared/mobileSync'
import type { MuseAccountStatusView } from '@shared/ipc'
import { HARK_CHANNELS, MUSE_CHANNELS } from '@shared/ipc'
import { RestApi, SSE_HISTORY_MAX } from './restApi'
import { decodeHistoryCursor } from '../hark/harkHistory'
import type { MessageCompletedInfo, WebhookService } from './webhookService'

const TOKEN = 'test-api-token-1234567890'

const snapshot = {
  version: 1,
  updatedAtMs: Date.now(),
  hostName: 'test',
  selectedBotId: 'bot1',
  groups: [],
  bots: [
    {
      id: 'bot1',
      platformId: 'hark',
      name: 'Hark One',
      groupId: 'g1',
      activeAccountId: 'h1',
      activeSessionId: 'p1',
      activeSessionKind: 'project',
      lastActivityAt: Date.now()
    }
  ],
  accounts: {
    h1: {
      id: 'h1',
      platformId: 'hark',
      displayName: 'Hark One',
      handle: 'one@example.com',
      status: 'online'
    }
  },
  messages: { bot1: [] },
  approvals: {}
} as unknown as MobileWorkspaceSnapshot

const calls: Array<{ channel: string; args: unknown[] }> = []
const appliedMetadata: unknown[] = []
const api = new RestApi({
  version: '1.0.0-test',
  getSnapshot: () => snapshot,
  invokeIpc: async (channel, args) => {
    calls.push({ channel, args })
    const request = args[0] as Record<string, unknown>
    if (channel === 'bothub:hark:rpc' && request.op === 'listConversations') {
      return {
        ok: true,
        data: {
          conversations: [
            { id: 'p1', kind: 'project', title: 'Alpha', favorite: false, archivedAt: null, activityAt: '2026-11-28T00:00:00.000Z' },

            { id: 'p2', kind: 'project', title: 'Beta', favorite: false, archivedAt: null, activityAt: 'Sat 2026-11-28 9:30 PM (UTC+08:00)' },
            { id: 'p3', kind: 'project', title: 'Old', favorite: false, archivedAt: '2026-11-01T00:00:00Z', activityAt: '2026-11-01T00:00:00Z' }
          ]
        }
      }
    }
    if (channel === 'bothub:hark:rpc' && request.op === 'conversationStatus') {
      return { ok: true, data: { statuses: { p2: 'working' } } }
    }
    if (channel === 'bothub:hark:rpc' && request.op === 'watchConversation') {
      return { ok: true, data: { watching: true } }
    }
    if (channel === 'bothub:hark:rpc' && request.op === 'call' && request.method === 'DELETE') {
      return String(request.path).endsWith('/gone') ? { ok: false, status: 404, message: 'not found' } : { ok: true, data: {} }
    }
    if (channel === 'bothub:hark:rpc' && request.op === 'conversationMessages' && request.conversationId === 'withMedia') {
      // Hark snapshot shape: harkIpc already maps artifacts to media (kind/path/name/mimeType)
      const media = [{ kind: 'image', path: '/api/files/s1/artifact?key=sessions%2Fs1%2Fuploads%2Fa.jpg', name: 'a.jpg', mimeType: 'image/jpeg' }]
      return { ok: true, data: { messages: [{ id: 'm9', role: 'assistant', content: '', createdAt: '2026-12-01T00:00:00Z', media }, { id: 'm10', role: 'user', content: 'hi', media: 'bad' }] } }
    }
    if (channel === 'bothub:hark:rpc' && request.op === 'conversationMessages' && request.conversationId === 'blocked') {
      return { ok: false, status: 403, message: 'Hark API error 403' }
    }
    if (channel === 'bothub:muse:proxy:get') {
      return { mode: 'socks5', host: '10.0.0.1', port: 1080, username: 'u', hasPassword: true }
    }
    if (channel === 'bothub:muse:proxy-pool:assign-next') {
      return { assigned: true, view: { mode: 'http', host: '10.0.0.2', port: 8080, hasPassword: true }, probed: 3, removed: 1 }
    }
    if (channel === 'bothub:hark:rpc' && request.op === 'conversationMessages' && request.conversationId === 'paged') {
      const before = request.before as { id: string; createdAt: string } | undefined
      if (!before) {
        return {
          ok: true,
          data: {
            older: { cursor: { id: 'm3', createdAt: '2026-11-03T00:00:00Z' }, hasMore: true },
            messages: ['m3', 'm4', 'm5'].map((id, i) => ({ id, role: 'assistant', content: id, createdAt: `2026-11-0${3 + i}T00:00:00Z` }))
          }
        }
      }
      return {
        ok: true,
        data: {
          older: { cursor: null, hasMore: false },
          messages: ['m1', 'm2'].map((id, i) => ({ id, role: 'user', content: `${id}<${before.id}`, createdAt: `2026-11-0${1 + i}T00:00:00Z` }))
        }
      }
    }
    if (channel === 'bothub:hark:rpc' && request.op === 'conversationMessages') {
      return { ok: true, data: { messages: [{ id: 'm1', role: 'user', content: 'hello', createdAt: '2026-11-28T00:00:00.000Z' }] } }
    }
    if (channel === 'bothub:hark:rpc' && request.op === 'mainConversation') {
      return { ok: true, data: { conversationId: 'p1' } }
    }
    if (channel === 'bothub:hark:rpc' && request.op === 'sendMessage') {
      return { ok: true, data: { responseMessageId: 'm2' } }
    }
    if (channel === 'bothub:hark:rpc' && request.op === 'call') {
      return { ok: true, data: { meters: { harkTokens: { dailyUsed: 10, dailyLimit: 100 } } } }
    }
    if (channel === HARK_CHANNELS.remoteList) {
      return [{ accountId: 'acc_hark_new', email: 'new@example.com', displayName: 'New', importedAt: 1 }]
    }
    if (channel === HARK_CHANNELS.remoteImport) {
      return { accountId: 'acc_hark_new', email: String(request.email), displayName: 'New', importedAt: 2 }
    }
    if (channel === MUSE_CHANNELS.remoteList) {
      return [{ accountId: 'acc_muse_new', email: 'muse@example.com', displayName: 'muse', status: 'waitlist', importedAt: 1 }]
    }
    if (channel === MUSE_CHANNELS.remoteImport) {
      return { accountId: 'acc_muse_new', email: String(request.email), displayName: 'muse', status: 'waitlist', importedAt: 2 }
    }
    return { ok: false, status: 404, message: 'not mocked' }
  },
  apiToken: TOKEN,
  applyWorkspaceMetadata: async (payload) => {
    appliedMetadata.push(payload)
    return { ok: true }
  }
})

let server: Server
let base: string

beforeAll(async () => {
  server = createServer((req, res) => {
    void api.handle(req, res, new URL(req.url || '/', 'http://localhost')).then((handled) => {
      if (!handled) {
        res.writeHead(404)
        res.end()
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no address')
  base = 'http://127.0.0.1:' + address.port
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

function auth(init: RequestInit = {}): RequestInit {
  return {
    ...init,
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json', ...(init.headers || {}) }
  }
}

async function json(path: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(base + path, init)
  return { status: response.status, body: await response.json() }
}

describe('env bootstrap token alongside managed keys', () => {
  it('authenticates the env token and managed keys, rejects others', async () => {
    const managed = 'bk_managed-test-key'
    const mixed = new RestApi({
      version: '1.0.0-test',
      getSnapshot: () => snapshot,
      invokeIpc: async () => ({ ok: true, data: {} }),
      apiToken: TOKEN,
      authenticateKey: (t: string) => (t === managed ? { id: 'key1', name: 'managed' } : null)
    } as never)
    const srv = createServer((req, res) => {
      void mixed.handle(req, res, new URL(req.url || '/', 'http://localhost'))
    })
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
    const addr = srv.address() as { port: number }
    const get = (token: string) =>
      fetch(`http://127.0.0.1:${addr.port}/api/v1/accounts`, {
        headers: { authorization: `Bearer ${token}` }
      })
    try {
      expect((await get(TOKEN)).status).toBe(200)
      expect((await get(managed)).status).toBe(200)
      expect((await get('bk_revoked-or-wrong')).status).toBe(401)
      expect((await get('wrong-env-token-123456')).status).toBe(401)
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  })
})

describe('rest api v1', () => {
  it('health is public and reports bearer auth', async () => {
    const { status, body } = await json('/api/v1/health')
    expect(status).toBe(200)
    expect(body).toMatchObject({ ok: true, api: 'v1', auth: 'bearer' })
  })

  it('returns 401 without a valid bearer token', async () => {
    const { status, body } = await json('/api/v1/accounts')
    expect(status).toBe(401)
    expect(body.error.code).toBe('unauthorized')
  })

  it('lists accounts and bots from the synced workspace', async () => {
    const accounts = await json('/api/v1/accounts', auth())
    expect(accounts.status).toBe(200)
    expect(accounts.body.accounts[0]).toMatchObject({ id: 'h1', platformId: 'hark', botId: 'bot1' })
    const bots = await json('/api/v1/bots', auth())
    expect(bots.body.bots[0]).toMatchObject({ id: 'bot1', activeAccountId: 'h1' })
  })

  it('imports and lists remote Hark accounts without returning the token', async () => {
    const imported = await json('/api/v1/accounts/import', auth({
      method: 'POST',
      body: JSON.stringify({ email: 'new@example.com', sessionToken: 'secret-token' })
    }))
    expect(imported.status).toBe(200)
    expect(imported.body.account).toMatchObject({ accountId: 'acc_hark_new', email: 'new@example.com' })
    expect(JSON.stringify(imported.body)).not.toContain('secret-token')

    const listed = await json('/api/v1/accounts/imports', auth())
    expect(listed.status).toBe(200)
    expect(listed.body.accounts[0]).toMatchObject({ accountId: 'acc_hark_new' })
  })

  it('imports and lists remote Muse accounts without echoing cookies', async () => {
    const imported = await json('/api/v1/accounts/muse-import', auth({
      method: 'POST',
      body: JSON.stringify({
        email: 'muse@example.com',
        inboxUrl: 'http://127.0.0.1:28550/inbox/x?token=t',
        cookies: [{ name: 'hatch_sess', value: 'secret-hatch-sess' }]
      })
    }))
    expect(imported.status).toBe(200)
    expect(imported.body.account).toMatchObject({ accountId: 'acc_muse_new', email: 'muse@example.com' })
    expect(JSON.stringify(imported.body)).not.toContain('secret-hatch-sess')

    const listed = await json('/api/v1/accounts/muse-imports', auth())
    expect(listed.status).toBe(200)
    expect(listed.body.accounts[0]).toMatchObject({ accountId: 'acc_muse_new' })
  })


  it('sends to a Loai bot through chat.stream instead of returning 501', async () => {
    const loaiSnapshot = {
      ...snapshot,
      bots: [
        {
          id: 'bot-loai',
          platformId: 'meta-muse',
          name: 'Loai One',
          groupId: 'g1',
          activeAccountId: 'l1',
          activeSessionId: 'sess-1',
          lastActivityAt: Date.now()
        }
      ],
      accounts: {
        l1: {
          id: 'l1',
          platformId: 'meta-muse',
          displayName: 'Loai One',
          handle: 'loai@example.com',
          status: 'online'
        }
      }
    } as unknown as MobileWorkspaceSnapshot
    const seen: Array<{ channel: string; args: unknown[] }> = []
    const sendApi = new RestApi({
      version: '1.0.0-test',
      getSnapshot: () => loaiSnapshot,
      invokeIpc: async (channel, args) => {
        seen.push({ channel, args })
        if (channel === MUSE_CHANNELS.ensure) return { signedIn: true, ready: true, phase: 'ready' }
        if (channel === MUSE_CHANNELS.rpc) {
          return { session_id: 'sess-1', message_id: 'm-user', text: '收到', assistant_message_id: 'm-bot' }
        }
        return { ok: false, status: 404, message: 'not mocked' }
      },
      apiToken: TOKEN
    })
    const srv = createServer((req, res) => {
      void sendApi.handle(req, res, new URL(req.url || '/', 'http://localhost'))
    })
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
    const addr = srv.address() as { port: number }
    try {
      const response = await fetch(`http://127.0.0.1:${addr.port}/api/v1/bots/bot-loai/messages`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '接入说明' })
      })
      expect(response.status).toBe(200)
      const body = (await response.json()) as Record<string, unknown>
      expect(body).toMatchObject({ ok: true, accepted: true, accountId: 'l1', botId: 'bot-loai', sessionId: 'sess-1' })
      expect(String(body['messageId'])).toMatch(/^loai_/)
      // chat.stream runs in the background; give it a tick to fire
      await new Promise((resolve) => setTimeout(resolve, 50))
      const rpc = seen.find((row) => row.channel === MUSE_CHANNELS.rpc)
      expect(rpc?.args[0]).toMatchObject({
        accountId: 'l1',
        method: 'chat.stream',
        conversationId: 'bot-loai',
        params: { session_id: 'sess-1', items: [{ type: 'text', text: '接入说明' }] }
      })
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  })

  it('lists Loai sessions as projects instead of returning 501', async () => {
    const loaiSnapshot = {
      ...snapshot,
      bots: [],
      accounts: {
        l1: {
          id: 'l1',
          platformId: 'meta-muse',
          displayName: 'Loai One',
          handle: 'loai@example.com',
          status: 'online'
        }
      }
    } as unknown as MobileWorkspaceSnapshot
    const listApi = new RestApi({
      version: '1.0.0-test',
      getSnapshot: () => loaiSnapshot,
      invokeIpc: async (channel) => {
        if (channel === MUSE_CHANNELS.ensure) return { signedIn: true, ready: true, phase: 'ready' }
        if (channel === MUSE_CHANNELS.listSessions) {
          return [
            { id: 'sess-2', title: '旧会话', pinned: false, archived: false, updatedAtMs: 1000, createdAtMs: 900, preview: 'a' },
            { id: 'sess-1', title: '主会话', pinned: true, archived: false, updatedAtMs: 2000, createdAtMs: 800, preview: 'b' },
            { id: 'sess-x', title: '已归档', pinned: false, archived: true, updatedAtMs: 3000, createdAtMs: 700, preview: null }
          ]
        }
        if (channel === MUSE_CHANNELS.loadSessionHistory) {
          return [{ id: 'm1', role: 'bot', text: '收到', createdAt: 123 }]
        }
        return { ok: false, status: 404, message: 'not mocked' }
      },
      apiToken: TOKEN
    })
    const srv = createServer((req, res) => {
      void listApi.handle(req, res, new URL(req.url || '/', 'http://localhost'))
    })
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
    const addr = srv.address() as { port: number }
    try {
      const headers = { Authorization: 'Bearer ' + TOKEN }
      const list = await fetch(`http://127.0.0.1:${addr.port}/api/v1/accounts/l1/projects`, { headers })
      expect(list.status).toBe(200)
      const body = (await list.json()) as { projects: Array<Record<string, unknown>> }
      expect(body.projects.map((row) => row['id'])).toEqual(['sess-1', 'sess-2'])
      expect(body.projects[0]).toMatchObject({ kind: 'project', title: '主会话', favorite: true })
      const history = await fetch(`http://127.0.0.1:${addr.port}/api/v1/accounts/l1/projects/sess-1/messages`, { headers })
      expect(history.status).toBe(200)
      const historyBody = (await history.json()) as { messages: Array<Record<string, unknown>> }
      expect(historyBody.messages).toEqual([{ id: 'm1', role: 'bot', text: '收到', createdAt: 123 }])
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  })

  it('connects a Loai account session through the ensure IPC', async () => {
    const loaiSnapshot = {
      ...snapshot,
      bots: [
        {
          id: 'bot-loai',
          platformId: 'meta-muse',
          name: 'Loai One',
          groupId: 'g1',
          activeAccountId: 'l1',
          lastActivityAt: Date.now()
        }
      ],
      accounts: {
        l1: {
          id: 'l1',
          platformId: 'meta-muse',
          displayName: 'Loai One',
          handle: 'loai@example.com',
          status: 'offline'
        }
      }
    } as unknown as MobileWorkspaceSnapshot
    const seen: Array<{ channel: string; args: unknown[] }> = []
    const applied: Array<[string, MuseAccountStatusView]> = []
    const connectApi = new RestApi({
      version: '1.0.0-test',
      getSnapshot: () => loaiSnapshot,
      invokeIpc: async (channel, args) => {
        seen.push({ channel, args })
        return { signedIn: true, ready: false, phase: 'connecting', pendingApprovals: 2 }
      },
      applyAccountStatus: (accountId, view) => applied.push([accountId, view]),
      apiToken: TOKEN
    })
    const srv = createServer((req, res) => {
      void connectApi.handle(req, res, new URL(req.url || '/', 'http://localhost'))
    })
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
    const addr = srv.address() as { port: number }
    try {
      const response = await fetch(`http://127.0.0.1:${addr.port}/api/v1/accounts/l1/connect`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
        body: '{}'
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({
        ok: true,
        accountId: 'l1',
        signedIn: true,
        phase: 'connecting',
        pendingApprovals: 2
      })
      expect(seen).toEqual([
        { channel: MUSE_CHANNELS.ensure, args: [{ botId: 'bot-loai', accountId: 'l1' }] }
      ])
      expect(applied).toEqual([['l1', { status: 'busy', detail: undefined }]])
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  })

  it('reports per-field counters from the workspace metadata patch', async () => {
    const muted = new RestApi({
      version: '1.0.0-test',
      getSnapshot: () => snapshot,
      invokeIpc: async () => ({ ok: false, status: 500 }),
      apiToken: TOKEN,
      applyWorkspaceMetadata: async () => ({ ok: true, botsMatched: 3, botsUpdated: 2, botsCreated: 1 })
    })
    const muteServer = createServer((req, res) => {
      void muted.handle(req, res, new URL(req.url || '/', 'http://localhost')).then((handled) => {
        if (!handled) {
          res.writeHead(404)
          res.end()
        }
      })
    })
    await new Promise<void>((resolve) => muteServer.listen(0, '127.0.0.1', resolve))
    const address = muteServer.address()
    if (!address || typeof address === 'string') throw new Error('no address')
    try {
      const response = await fetch('http://127.0.0.1:' + address.port + '/api/v1/workspace/metadata', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ groups: [], bots: [] })
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ ok: true, botsMatched: 3, botsUpdated: 2, botsCreated: 1 })
    } finally {
      muted.dispose()
      await new Promise<void>((resolve) => muteServer.close(() => resolve()))
    }
  })

  it('answers 409 stale_rev when the metadata writer is behind (botark#75)', async () => {
    const stale = new RestApi({
      version: '1.0.0-test',
      getSnapshot: () => snapshot,
      invokeIpc: async () => ({ ok: false, status: 500 }),
      apiToken: TOKEN,
      applyWorkspaceMetadata: async () => ({ ok: false, code: 'stale_rev', groupsRev: 7 })
    })
    const staleServer = createServer((req, res) => {
      void stale.handle(req, res, new URL(req.url || '/', 'http://localhost')).then((handled) => {
        if (!handled) {
          res.writeHead(404)
          res.end()
        }
      })
    })
    await new Promise<void>((resolve) => staleServer.listen(0, '127.0.0.1', resolve))
    const address = staleServer.address()
    if (!address || typeof address === 'string') throw new Error('no address')
    try {
      const response = await fetch('http://127.0.0.1:' + address.port + '/api/v1/workspace/metadata', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ groups: [], bots: [], baseRev: 6 })
      })
      expect(response.status).toBe(409)
      const body = (await response.json()) as { error: { code: string; message: string } }
      expect(body.error.code).toBe('stale_rev')
      expect(body.error.message).toContain('groupsRev 7')
    } finally {
      stale.dispose()
      await new Promise<void>((resolve) => staleServer.close(() => resolve()))
    }
  })

  it('answers the group tree and its revision without the rest of the workspace', async () => {
    const res = await json('/api/v1/workspace/groups', auth())
    expect(res.status).toBe(200)
    expect(res.body.groupsRev).toBe(0)
    expect(res.body.groups).toEqual(snapshot.groups)
    expect(res.body).not.toHaveProperty('messages')
  })

  it('applies a workspace metadata patch through the admin REST API', async () => {
    const payload = {
      groups: [{ id: 'grp_pro1', name: 'Pro1' }],
      bots: [{ matchHandle: 'one@example.com', name: 'Hark Pro1', groupId: 'grp_pro1' }]
    }
    const result = await json('/api/v1/workspace/metadata', auth({ method: 'POST', body: JSON.stringify(payload) }))
    expect(result.status).toBe(200)
    expect(result.body).toMatchObject({ ok: true })
    expect(appliedMetadata.at(-1)).toEqual(payload)

    const invalid = await json('/api/v1/workspace/metadata', auth({ method: 'POST', body: JSON.stringify({ groups: [] }) }))
    expect(invalid.status).toBe(400)
    expect(invalid.body.error.code).toBe('invalid_workspace_metadata')
  })

  it('lists projects newest first with live status and drops archived ones', async () => {
    const res = await json('/api/v1/accounts/h1/projects', auth())
    expect(res.body.projects.map((p: { id: string }) => p.id)).toEqual(['p2', 'p1'])
    expect(res.body.projects[0]).toMatchObject({ status: 'working' })
    expect(res.body.projects[0].activityMs).toBeGreaterThan(res.body.projects[1].activityMs)
    expect(res.body.projects[1].status).toBeUndefined()
  })

  it('deletes a project, treating an already gone one as deleted', async () => {
    const del = await json('/api/v1/accounts/h1/projects/p2', auth({ method: 'DELETE' }))
    expect(del.status).toBe(200)
    expect(del.body).toMatchObject({ deleted: true, projectId: 'p2' })
    const call = calls.filter((c) => c.channel === 'bothub:hark:rpc' && (c.args[0] as any).method === 'DELETE').pop()
    expect((call!.args[0] as any).path).toBe('/conversations/p2')
    const gone = await json('/api/v1/accounts/h1/projects/gone', auth({ method: 'DELETE' }))
    expect(gone.status).toBe(200)
  })

  it('watches the working project when no projectId is given', async () => {
    const res = await json('/api/v1/accounts/h1/watch', auth({ method: 'POST', body: '{}' }))
    expect(res.body).toMatchObject({ watching: true, projectId: 'p2' })
  })

  it('explains a Hark 403 as a blocked egress IP', async () => {
    const res = await json('/api/v1/accounts/h1/projects/blocked/messages', auth())
    expect(res.status).toBe(403)
    expect(JSON.stringify(res.body)).toContain('hark_forbidden')
  })

  it('lists Hark projects and project messages', async () => {
    const projects = await json('/api/v1/accounts/h1/projects', auth())
    expect(projects.status).toBe(200)
    expect(projects.body.projects.find((p: { id: string }) => p.id === 'p1')).toMatchObject({ id: 'p1', title: 'Alpha' })
    const messages = await json('/api/v1/accounts/h1/projects/p1/messages', auth())
    expect(messages.body.messages[0]).toMatchObject({ id: 'm1', role: 'user', text: 'hello' })
  })

  it('keeps Hark message attachments on project messages', async () => {
    const res = await json('/api/v1/accounts/h1/projects/withMedia/messages', auth())
    expect(res.status).toBe(200)
    expect(res.body.messages[0]).toMatchObject({
      id: 'm9',
      role: 'assistant',
      text: '',
      media: [{ kind: 'image', path: '/api/files/s1/artifact?key=sessions%2Fs1%2Fuploads%2Fa.jpg', name: 'a.jpg', mimeType: 'image/jpeg' }]
    })
    expect(res.body.messages[1].media).toBeUndefined()
  })

  it('pages older Hark messages with before / nextBefore', async () => {
    const latest = await json('/api/v1/accounts/h1/projects/paged/messages?limit=2', auth())
    expect(latest.body.messages.map((m: { id: string }) => m.id)).toEqual(['m4', 'm5'])
    expect(latest.body.hasMore).toBe(true)
    expect(decodeHistoryCursor(latest.body.nextBefore)).toEqual({ at: null, skip: 2 })
    const rest = await json('/api/v1/accounts/h1/projects/paged/messages?limit=2&before=' + latest.body.nextBefore, auth())
    expect(rest.body.messages.map((m: { id: string }) => m.id)).toEqual(['m3'])
    expect(decodeHistoryCursor(rest.body.nextBefore)).toEqual({ at: { id: 'm3', createdAt: '2026-11-03T00:00:00Z' }, skip: 0 })

    const older = await json('/api/v1/accounts/h1/projects/paged/messages?before=' + rest.body.nextBefore, auth())
    expect(older.body.messages.map((m: { text: string }) => m.text)).toEqual(['m1<m3', 'm2<m3'])
    expect(older.body).toMatchObject({ hasMore: false, nextBefore: null })
    const bad = await json('/api/v1/accounts/h1/projects/paged/messages?before=not*valid', auth())
    expect(bad.status).toBe(400)
  })

  it('pages local bot messages with before=<message id>', async () => {
    snapshot.messages.bot1 = ['a', 'b', 'c'].map((id) => ({ id, role: 'user', text: id })) as never
    const page = await json('/api/v1/bots/bot1/messages?limit=1&before=c', auth())
    expect(page.body).toMatchObject({ messages: [{ id: 'b' }], hasMore: true, nextBefore: 'b' })
    snapshot.messages.bot1 = []
  })

  it('sends a Hark message through the captured IPC handler', async () => {
    const result = await json('/api/v1/bots/bot1/messages', auth({
      method: 'POST',
      body: JSON.stringify({ text: 'hello from API' })
    }))
    expect(result.status).toBe(200)
    expect(result.body).toMatchObject({ ok: true, accepted: true, accountId: 'h1', projectId: 'p1', messageId: 'm2' })
    expect(calls.some((call) => call.channel === 'bothub:hark:rpc' && (call.args[0] as any).op === 'sendMessage')).toBe(true)
  })

  it('sends images as Hark attachments, resolving a new conversation first', async () => {
    const png = { name: 'a.png', mimeType: 'image/png', data: Buffer.from('png-bytes').toString('base64') }
    const bot = snapshot.bots[0] as unknown as Record<string, unknown>
    bot.activeSessionId = ''
    calls.length = 0
    const sent = await json('/api/v1/bots/bot1/messages', auth({ method: 'POST', body: JSON.stringify({ media: [png] }) }))
    bot.activeSessionId = 'p1'
    expect(sent.status).toBe(200)
    const ops = calls.map((call) => (call.args[0] as Record<string, unknown>).op)
    expect(ops.indexOf('mainConversation')).toBeLessThan(ops.indexOf('sendMessage'))
    const request = calls.find((call) => (call.args[0] as any).op === 'sendMessage')!.args[0]
    expect(request).toMatchObject({ conversationId: 'p1', text: '', attachments: [{ name: 'a.png', mimeType: 'image/png', dataBase64: png.data }] })
  })

  it.each([
    ['empty text and media', { text: ' ', media: [] }, 'text_required'],
    ['non-image media', { media: [{ name: 'a.pdf', mimeType: 'application/pdf', data: 'AAAA' }] }, 'media_not_image'],
    ['more than 9 images', { media: Array.from({ length: 10 }, () => ({ name: 'a.png', mimeType: 'image/png', data: 'AAAA' })) }, 'too_many_media'],
    ['an image over 10MB', { media: [{ name: 'a.png', mimeType: 'image/png', data: 'A'.repeat(14_000_004) }] }, 'media_too_large'],
    ['bad base64', { media: [{ name: 'a.png', mimeType: 'image/png', data: 'not base64!' }] }, 'invalid_media']
  ])('rejects %s with 400', async (_label, body, code) => {
    const res = await json('/api/v1/accounts/h1/projects/p1/messages', auth({ method: 'POST', body: JSON.stringify(body) }))
    expect(res).toMatchObject({ status: 400, body: { error: { code } } })
  })

  it('reads and rotates an account proxy without credentials', async () => {
    const view = await json('/api/v1/accounts/h1/proxy', auth())
    expect(view.status).toBe(200)
    expect(view.body.proxy).toEqual({ mode: 'socks5', host: '10.0.0.1', port: 1080 })
    const rotated = await json('/api/v1/accounts/h1/proxy/rotate', { ...auth(), method: 'POST' })
    expect(rotated.status).toBe(200)
    expect(rotated.body).toMatchObject({ proxy: { mode: 'http', host: '10.0.0.2', port: 8080 }, probed: 3, removed: 1 })
    expect(JSON.stringify(rotated.body)).not.toContain('hasPassword')
    expect(calls.find((call) => call.channel === 'bothub:muse:proxy-pool:assign-next')!.args).toEqual(['h1', 'hark'])
  })

  it('returns Hark quota and unsupported platforms cleanly', async () => {
    const quota = await json('/api/v1/accounts/h1/quota', auth())
    expect(quota.status).toBe(200)
    expect(quota.body.quota).toMatchObject({ meters: { harkTokens: { dailyUsed: 10 } } })
  })

  it('caps the SSE replay buffer', () => {
    let emit: (event: unknown) => void = () => undefined
    const capped = new RestApi({
      version: '1.0.0-test',
      getSnapshot: () => snapshot,
      invokeIpc: async () => ({ ok: false, status: 500 }),
      apiToken: TOKEN,
      subscribeEvents: (listener) => {
        emit = listener
        return () => undefined
      }
    })
    for (let i = 0; i < SSE_HISTORY_MAX * 3; i++) emit({ type: 'status', accountId: 'h1', status: 'online', i })
    const history = (capped as unknown as { sseHistory: unknown[] }).sseHistory
    expect(history.length).toBe(SSE_HISTORY_MAX)
    capped.dispose()
  })

  it('streams workspace events over SSE', async () => {
    let emit: (event: unknown) => void = () => undefined
    const sseApi = new RestApi({
      version: '1.0.0-test',
      getSnapshot: () => snapshot,
      invokeIpc: async () => ({ ok: false, status: 500 }),
      apiToken: TOKEN,
      subscribeEvents: (listener) => {
        emit = listener
        return () => undefined
      }
    })
    const sseServer = createServer((req, res) => {
      void sseApi.handle(req, res, new URL(req.url || '/', 'http://localhost')).then((handled) => {
        if (!handled) {
          res.writeHead(404)
          res.end()
        }
      })
    })
    await new Promise<void>((resolve) => sseServer.listen(0, '127.0.0.1', resolve))
    const address = sseServer.address()
    if (!address || typeof address === 'string') throw new Error('no address')
    const controller = new AbortController()
    try {
      const response = await fetch('http://127.0.0.1:' + address.port + '/api/v1/events', {
        headers: { Authorization: 'Bearer ' + TOKEN },
        signal: controller.signal
      })
      expect(response.status).toBe(200)
      const reader = response.body?.getReader()
      if (!reader) throw new Error('no body')
      const first = await reader.read()
      expect(new TextDecoder().decode(first.value)).toContain('event: snapshot')
      emit({ type: 'status', accountId: 'h1', status: 'online' })
      const second = await reader.read()
      expect(new TextDecoder().decode(second.value)).toContain('event: status')
      // Snapshot bursts collapse into one event without message bodies
      emit({ type: 'snapshot', snapshot: { ...snapshot, updatedAtMs: 1 } })
      emit({ type: 'snapshot', snapshot: { ...snapshot, updatedAtMs: 2 } })
      const third = new TextDecoder().decode((await reader.read()).value)
      expect(third).toContain('event: snapshot')
      const data = JSON.parse(third.split('data: ')[1]!.trim())
      expect(data.snapshot.updatedAtMs).toBe(2)
      expect(data.snapshot.messages).toEqual({})
    } finally {
      controller.abort()
      await new Promise<void>((resolve) => sseServer.close(() => resolve()))
    }
  })

  it('relays Hark activity and streaming reply text onto the SSE stream', async () => {
    const relayApi = new RestApi({
      version: '1.0.0-test',
      getSnapshot: () => snapshot,
      invokeIpc: async () => ({ ok: false, status: 500 }),
      apiToken: TOKEN
    })
    const relayServer = createServer((req, res) => {
      void relayApi.handle(req, res, new URL(req.url || '/', 'http://localhost'))
    })
    await new Promise<void>((resolve) => relayServer.listen(0, '127.0.0.1', resolve))
    const address = relayServer.address()
    if (!address || typeof address === 'string') throw new Error('no address')
    const controller = new AbortController()
    try {
      const response = await fetch('http://127.0.0.1:' + address.port + '/api/v1/events', {
        headers: { Authorization: 'Bearer ' + TOKEN },
        signal: controller.signal
      })
      const reader = response.body!.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      const next = async (type: string): Promise<Record<string, unknown>> => {
        for (;;) {
          const at = buffer.indexOf('event: ' + type + '\n')
          if (at >= 0) {
            const end = buffer.indexOf('\n\n', at)
            if (end > at) {
              const block = buffer.slice(at, end)
              buffer = buffer.slice(end + 2)
              return JSON.parse(block.split('data: ')[1]!) as Record<string, unknown>
            }
          }
          const chunk = await reader.read()
          if (chunk.done) throw new Error('stream ended')
          buffer += decoder.decode(chunk.value, { stream: true })
        }
      }
      await next('snapshot')
      // idle for an account never seen busy is dropped; repeats are dropped
      relayApi.relayHarkEvent({ type: 'activity', accountId: 'h1', conversationId: 'p1', busy: false })
      relayApi.relayHarkEvent({ type: 'activity', accountId: 'h1', conversationId: 'p1', busy: true, activityText: 'Searching the web' })
      relayApi.relayHarkEvent({ type: 'activity', accountId: 'h1', conversationId: 'p1', busy: true, activityText: 'Searching the web' })
      relayApi.relayHarkEvent({ type: 'activity', accountId: 'h1', conversationId: 'p1', busy: true, activityText: 'Running browser' })
      expect(await next('activity')).toMatchObject({ accountId: 'h1', projectId: 'p1', busy: true, text: 'Searching the web' })
      expect(await next('activity')).toMatchObject({ projectId: 'p1', busy: true, text: 'Running browser' })
      relayApi.relayHarkEvent({ type: 'stream', accountId: 'h1', sessionId: 'p1', messageId: 'hark_m1', text: 'Hel', done: false })
      relayApi.relayHarkEvent({ type: 'stream', accountId: 'h1', sessionId: 'p1', messageId: 'hark_m1', text: 'Hel', done: false })
      relayApi.relayHarkEvent({ type: 'stream', accountId: 'h1', sessionId: 'p1', messageId: 'hark_m1', text: 'Hello', done: true })
      expect(await next('message_delta')).toMatchObject({ projectId: 'p1', messageId: 'hark_m1', text: 'Hel', full: true, done: false })
      const last = await next('message_delta')
      expect(last).toMatchObject({ text: 'Hello', done: true })
      expect(typeof last['seq']).toBe('number')
      // the settled reply clears the status line
      expect(await next('activity')).toMatchObject({ projectId: 'p1', busy: false })
      // Hark can re-report the last line as busy after the turn ended: dropped until something new happens
      relayApi.relayHarkEvent({ type: 'activity', accountId: 'h1', conversationId: 'p1', busy: true, activityText: 'Running browser' })
      relayApi.relayHarkEvent({ type: 'activity', accountId: 'h1', conversationId: 'p1', busy: true })
      relayApi.relayHarkEvent({ type: 'activity', accountId: 'h1', conversationId: 'p1', busy: true, activityText: 'Thinking' })
      expect(await next('activity')).toMatchObject({ projectId: 'p1', busy: true, text: 'Thinking' })
      expect(buffer).not.toContain('event: ')
    } finally {
      controller.abort()
      relayApi.dispose()
      await new Promise<void>((resolve) => relayServer.close(() => resolve()))
    }
  })
})

// HX-AIOA#2403: Loai 回合终态 — webhook complete 带 final, /projects 报在途 working / 收齐后 idle
describe('Loai turn final state', () => {
  const loaiSnapshot = {
    ...snapshot,
    bots: [
      { id: 'bot-loai', platformId: 'meta-muse', name: 'Loai One', groupId: 'g1', activeAccountId: 'l1', activeSessionId: 'sess-1', lastActivityAt: Date.now() }
    ],
    accounts: { l1: { id: 'l1', platformId: 'meta-muse', displayName: 'Loai One', handle: 'loai@example.com', status: 'online' } }
  } as unknown as MobileWorkspaceSnapshot

  async function loaiHarness(stream: (params: Record<string, unknown>) => Promise<unknown>) {
    const completes: MessageCompletedInfo[] = []
    const webhooks = {
      setLiveCheck: () => undefined,
      hasActive: () => true,
      complete: async (_keyId: string, info: MessageCompletedInfo) => {
        completes.push(info)
      },
      runStarted: async () => undefined,
      runFailed: async () => undefined
    } as unknown as WebhookService
    const sessions = [
      { id: 'sess-1', title: '主会话', pinned: false, archived: false, updatedAtMs: 2000, createdAtMs: 800, preview: 'b' },
      { id: 'sess-2', title: '别处会话', pinned: false, archived: false, updatedAtMs: 1000, createdAtMs: 700, preview: 'a' }
    ]
    const api = new RestApi({
      version: '1.0.0-test',
      getSnapshot: () => loaiSnapshot,
      invokeIpc: async (channel, args) => {
        if (channel === MUSE_CHANNELS.ensure) return { signedIn: true, ready: true, phase: 'ready' }
        if (channel === MUSE_CHANNELS.listSessions) return sessions
        if (channel === MUSE_CHANNELS.rpc) {
          const params = (args[0] as Record<string, unknown>)['params'] as Record<string, unknown>
          return stream(params)
        }
        return { ok: false, status: 404, message: 'not mocked' }
      },
      apiToken: TOKEN,
      webhooks
    })
    const srv = createServer((req, res) => {
      void api.handle(req, res, new URL(req.url || '/', 'http://localhost'))
    })
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
    const base = 'http://127.0.0.1:' + (srv.address() as { port: number }).port
    const headers = { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }
    const send = async (body: Record<string, unknown>) => {
      const response = await fetch(base + '/api/v1/bots/bot-loai/messages', { method: 'POST', headers, body: JSON.stringify(body) })
      expect(response.status).toBe(200)
      return (await response.json()) as Record<string, unknown>
    }
    const projects = async () => {
      const response = await fetch(base + '/api/v1/accounts/l1/projects', { headers })
      expect(response.status).toBe(200)
      const body = (await response.json()) as { projects: Array<Record<string, unknown>> }
      return Object.fromEntries(body.projects.map((row) => [String(row['id']), row]))
    }
    const newProject = async () => {
      const response = await fetch(base + '/api/v1/accounts/l1/projects', { method: 'POST', headers, body: JSON.stringify({ title: 'x' }) })
      return String(((await response.json()) as { project: { id: string } }).project.id)
    }
    const close = () => new Promise<void>((resolve) => srv.close(() => resolve()))
    return { completes, sessions, send, projects, newProject, close }
  }

  function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<T>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }

  it('reports working while a send is in flight, then idle with final: true once the reply is in', async () => {
    const reply = deferred<unknown>()
    const h = await loaiHarness(() => reply.promise)
    try {
      expect((await h.projects())['sess-1']).not.toHaveProperty('status')
      await h.send({ projectId: 'sess-1', text: '干活' })
      const during = await h.projects()
      expect(during['sess-1']).toMatchObject({ status: 'working' })
      // 别处的会话本进程不知道, 不伪造 idle
      expect(during['sess-2']).not.toHaveProperty('status')
      expect(h.completes).toEqual([])
      reply.resolve({ session_id: 'sess-1', text: '做完了', assistant_message_id: 'm-bot' })
      await vi.waitFor(() => expect(h.completes).toHaveLength(1))
      expect(h.completes[0]).toMatchObject({ status: 'done', final: true, projectId: 'sess-1', messageId: 'm-bot', error: null })
      const after = await h.projects()
      expect(after['sess-1']).toMatchObject({ status: 'idle' })
      expect(after['sess-2']).not.toHaveProperty('status')
    } finally {
      await h.close()
    }
  })

  it('reports a loai_new_ alias as working, then maps it to the created session as idle', async () => {
    const reply = deferred<unknown>()
    const h = await loaiHarness(() => reply.promise)
    try {
      const alias = await h.newProject()
      expect(alias).toMatch(/^loai_new_/)
      // 发出的别名常驻一行 (HX-AIOA#2403); 还没发过消息, 不带 status
      const fresh = (await h.projects())[alias]
      expect(fresh).toMatchObject({ id: alias, aliasOf: null })
      expect(fresh).not.toHaveProperty('status')
      await h.send({ projectId: alias, text: '新会话' })
      const during = await h.projects()
      expect(during[alias]).toMatchObject({ id: alias, status: 'working', aliasOf: null })
      h.sessions.push({ id: 'sess-new', title: '新会话', pinned: false, archived: false, updatedAtMs: 3000, createdAtMs: 3000, preview: 'c' })
      reply.resolve({ session_id: 'sess-new', text: '好', assistant_message_id: 'm-new' })
      await vi.waitFor(() => expect(h.completes).toHaveLength(1))
      expect(h.completes[0]).toMatchObject({ status: 'done', final: true, projectId: 'sess-new' })
      const after = await h.projects()
      expect(after['sess-new']).toMatchObject({ status: 'idle' })
      expect(after[alias]).toMatchObject({ id: alias, status: 'idle', aliasOf: 'sess-new', title: '新会话' })
    } finally {
      await h.close()
    }
  })

  it('stays working while a second send on the same session is still in flight', async () => {
    const first = deferred<unknown>()
    const second = deferred<unknown>()
    const queue = [first, second]
    const h = await loaiHarness(() => queue.shift()!.promise)
    try {
      await h.send({ projectId: 'sess-1', text: '一' })
      await h.send({ projectId: 'sess-1', text: '二' })
      first.resolve({ session_id: 'sess-1', text: '一好' })
      await vi.waitFor(() => expect(h.completes).toHaveLength(1))
      expect((await h.projects())['sess-1']).toMatchObject({ status: 'working' })
      second.resolve({ session_id: 'sess-1', text: '二好' })
      await vi.waitFor(() => expect(h.completes).toHaveLength(2))
      expect((await h.projects())['sess-1']).toMatchObject({ status: 'idle' })
    } finally {
      await h.close()
    }
  })

  it('ends a send that never got a reply with interrupted + final, without faking idle', async () => {
    const h = await loaiHarness(async () => ({ session_id: 'sess-1' }))
    try {
      await h.send({ projectId: 'sess-1', text: '在吗' })
      await vi.waitFor(() => expect(h.completes).toHaveLength(1))
      expect(h.completes[0]).toMatchObject({ status: 'interrupted', final: true, projectId: 'sess-1' })
      expect(String(h.completes[0]!.error)).toContain('没有回复')
      expect((await h.projects())['sess-1']).not.toHaveProperty('status')
    } finally {
      await h.close()
    }
  })

  it('ends a failed send with error + final and drops working', async () => {
    const reply = deferred<unknown>()
    const h = await loaiHarness(() => reply.promise)
    try {
      await h.send({ projectId: 'sess-1', text: '在吗' })
      expect((await h.projects())['sess-1']).toMatchObject({ status: 'working' })
      reply.reject(new Error('Muse native client not ready'))
      await vi.waitFor(() => expect(h.completes).toHaveLength(1))
      expect(h.completes[0]).toMatchObject({ status: 'error', final: true, error: 'Muse native client not ready' })
      expect((await h.projects())['sess-1']).not.toHaveProperty('status')
    } finally {
      await h.close()
    }
  })
})
