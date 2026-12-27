import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { MobileWorkspaceSnapshot } from '@shared/mobileSync'
import { ChatLogStore } from '../chatLog/chatLogStore'
import { RestApi } from './restApi'

const TOKEN = 'test-api-token-1234567890'
const dir = mkdtempSync(join(tmpdir(), 'botark-chatlog-api-'))
const chatLog = new ChatLogStore(dir)
const now = Date.now()
chatLog.ingest([
  { id: 'm1', accountId: 'h1', platformId: 'hark', botId: 'bot1', sessionId: 'p1', role: 'user', text: 'one', createdAt: now - 2000 },
  { id: 'm2', accountId: 'h2', platformId: 'hark', botId: 'bot2', sessionId: 'p2', role: 'assistant', text: 'two', createdAt: now - 1000 },
  { id: 'm3', accountId: 'h1', platformId: 'hark', botId: 'bot1', sessionId: 'p1', role: 'assistant', text: 'three', createdAt: now }
])

const snapshot = {
  version: 1,
  updatedAtMs: now,
  hostName: 'test',
  selectedBotId: null,
  groups: [{ id: 'g1', name: '组一', collapsed: false }],
  bots: [
    {
      id: 'bot1',
      platformId: 'hark',
      name: 'Hark One',
      emoji: 'x',
      groupId: 'g1',
      activeAccountId: 'h1',
      lastActivityAt: now
    }
  ],
  accounts: {
    h1: { id: 'h1', platformId: 'hark', displayName: 'Hark One', handle: 'one@example.com', status: 'online' }
  },
  messages: { bot1: [] },
  approvals: {}
} as unknown as MobileWorkspaceSnapshot

const api = new RestApi({
  version: '1.0.0-test',
  getSnapshot: () => snapshot,
  apiToken: TOKEN,
  chatLog,
  invokeIpc: async (channel, args) => {
    const request = args[0] as Record<string, unknown>
    if (channel === 'bothub:hark:rpc' && request.op === 'listConversations') {
      return {
        ok: true,
        data: {
          conversations: [
            { id: 'p9', kind: 'project', title: 'Recent', favorite: false, archivedAt: null, activityAt: new Date(now).toISOString() }
          ]
        }
      }
    }
    if (channel === 'bothub:hark:rpc' && request.op === 'conversationMessages') {
      return {
        ok: true,
        data: {
          messages: [
            { id: 'm9', role: 'user', content: 'backfilled', createdAt: new Date(now - 500).toISOString() }
          ]
        }
      }
    }
    return { ok: true, data: {} }
  }
})

let server: Server
let base = ''
beforeAll(async () => {
  server = createServer((req, res) => {
    void api.handle(req, res, new URL(req.url ?? '/', 'http://127.0.0.1'))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
})
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  rmSync(dir, { recursive: true, force: true })
})

async function get(path: string, token = TOKEN): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(base + path, { headers: { Authorization: `Bearer ${token}` } })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

describe('GET /api/v1/chat-log', () => {
  it('requires auth', async () => {
    expect((await get('/api/v1/chat-log', 'wrong-token-1234567890')).status).toBe(401)
  })

  it('filters by time range and account, paginates with cursor', async () => {
    const all = await get('/api/v1/chat-log?limit=2')
    expect(all.status).toBe(200)
    expect(all.body['total']).toBe(3)
    expect(all.body['count']).toBe(2)
    expect(all.body['retentionDays']).toBe(7)
    const cursor = String(all.body['nextCursor'])
    const rest = await get('/api/v1/chat-log?limit=2&cursor=' + encodeURIComponent(cursor))
    expect((rest.body['messages'] as Array<{ id: string }>).map((m) => m.id)).toEqual(['m3'])

    const byAccount = await get('/api/v1/chat-log?accountId=h1')
    expect((byAccount.body['messages'] as Array<{ id: string }>).map((m) => m.id)).toEqual(['m1', 'm3'])
    const byRange = await get(
      `/api/v1/chat-log?from=${new Date(now - 1500).toISOString()}&to=${now - 500}`
    )
    expect((byRange.body['messages'] as Array<{ id: string }>).map((m) => m.id)).toEqual(['m2'])
    expect((await get('/api/v1/chat-log?from=nope')).status).toBe(400)
  })

  it('reports stats and backfills recent history', async () => {
    const stats = await get('/api/v1/chat-log/stats')
    expect(stats.body).toMatchObject({ total: 3, retentionDays: 7 })
    const res = await fetch(base + '/api/v1/chat-log/backfill', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}` }
    })
    const body = (await res.json()) as Record<string, unknown>
    expect(body).toMatchObject({ ok: true, accounts: 1, projects: 1, ingested: 1, errors: 0 })
    const after = await get('/api/v1/chat-log?accountId=h1&limit=10')
    expect((after.body['messages'] as Array<{ id: string }>).map((m) => m.id)).toEqual(['m1', 'm9', 'm3'])
  })
})
