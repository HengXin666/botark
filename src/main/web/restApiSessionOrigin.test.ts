import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { MobileWorkspaceSnapshot } from '@shared/mobileSync'
import { MUSE_CHANNELS } from '@shared/ipc'
import { RestApi } from './restApi'
import { SessionOriginStore } from './sessionOriginStore'

const TOKEN = 'test-api-token-1234567890'
const MANAGED = 'bk_agent-key-for-origin-test'

const snapshot = {
  version: 1,
  updatedAtMs: Date.now(),
  hostName: 'test',
  selectedBotId: 'bot1',
  groups: [],
  bots: [
    { id: 'bot1', platformId: 'hark', name: 'Hark One', groupId: 'g1', activeAccountId: 'h1', activeSessionId: 'p1', activeSessionKind: 'project', lastActivityAt: Date.now() },
    { id: 'loai1', platformId: 'meta-muse', name: 'Loai', groupId: 'g1', activeAccountId: 'm1', lastActivityAt: Date.now() }
  ],
  accounts: {
    h1: { id: 'h1', platformId: 'hark', displayName: 'Hark One', handle: 'one@example.com', status: 'online' },
    m1: { id: 'm1', platformId: 'meta-muse', displayName: 'Loai', handle: 'loai@example.com', status: 'online' }
  },
  messages: { bot1: [] },
  approvals: {}
} as unknown as MobileWorkspaceSnapshot

const origins = new SessionOriginStore()
const api = new RestApi({
  version: '1.0.0-test',
  getSnapshot: () => snapshot,
  invokeIpc: async (channel, args) => {
    const request = args[0] as Record<string, unknown>
    if (channel === 'bothub:hark:rpc' && request.op === 'createProject') return { ok: true, data: { conversationId: 'p-new', title: 'Agent 任务' } }
    if (channel === 'bothub:hark:rpc' && request.op === 'sendMessage') return { ok: true, data: { responseMessageId: 'm2' } }
    if (channel === 'bothub:hark:rpc' && request.op === 'conversationMessages') return { ok: true, data: { messages: [] } }
    if (channel === 'bothub:hark:rpc' && request.op === 'pollReply') return { ok: true, data: { done: true, messages: [] } }
    if (channel === 'bothub:hark:rpc' && request.op === 'conversationStatus') return { ok: true, data: { statuses: {} } }
    if (channel === MUSE_CHANNELS.ensure) return { signedIn: true }
    if (channel === MUSE_CHANNELS.rpc) return { text: '好的', session_id: 'loai-real' }
    return { ok: false, status: 404, message: 'not mocked' }
  },
  apiToken: TOKEN,
  authenticateKey: (token) => (token === MANAGED ? { id: 'key_agent', name: 'hxoad 云端插件' } : null),
  sessionOrigins: origins,
  followIdleGraceMs: 0,
  followRetryMs: 2,
  followErrorMaxMs: 20
})

let server: Server
let base = ''

beforeAll(async () => {
  server = createServer((req, res) => void api.handle(req, res, new URL(req.url || '/', 'http://localhost')))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no address')
  base = 'http://127.0.0.1:' + address.port
})

afterAll(async () => {
  api.dispose()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

async function post(path: string, body: unknown, token = TOKEN): Promise<{ status: number; body: any }> {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  return { status: response.status, body: await response.json() }
}

describe('REST records API-driven session origins', () => {
  it('marks a Hark project created through POST /accounts/{id}/projects', async () => {
    const created = await post('/api/v1/accounts/h1/projects', { title: 'Agent 任务' }, MANAGED)
    expect(created.status).toBe(200)
    expect(origins.get('h1', 'p-new')).toMatchObject({ origin: 'api', via: 'project', keyId: 'key_agent', keyName: 'hxoad 云端插件', lastUiAt: 0 })
  })

  it('marks the target session of a REST send, keeping the first via', async () => {
    const sent = await post('/api/v1/bots/bot1/messages', { text: '你好' })
    expect(sent.status).toBe(200)
    expect(origins.get('h1', 'p1')).toMatchObject({ via: 'message', keyId: 'env-bootstrap' })
    await post('/api/v1/accounts/h1/projects/p-new/messages', { text: '继续' }, MANAGED)
    expect(origins.get('h1', 'p-new')).toMatchObject({ via: 'project', keyName: 'hxoad 云端插件' })
  })

  it('does not mark sessions on read-only routes or failed sends', async () => {
    await fetch(base + '/api/v1/accounts/h1/projects/p9/messages', { headers: { Authorization: 'Bearer ' + TOKEN } })
    expect(origins.get('h1', 'p9')).toBeNull()
    const bad = await post('/api/v1/accounts/h1/projects/p9/messages', { text: ' ' })
    expect(bad.status).toBe(400)
    expect(origins.get('h1', 'p9')).toBeNull()
  })

  it('maps a Loai placeholder project to the real session once the first reply lands', async () => {
    const created = await post('/api/v1/accounts/m1/projects', { title: 'loai' })
    const alias = created.body.project.id as string
    expect(alias.startsWith('loai_new_')).toBe(true)
    // the placeholder itself is never recorded
    expect(origins.list().some((entry) => entry.sessionId === alias)).toBe(false)
    const sent = await post('/api/v1/accounts/m1/projects/' + alias + '/messages', { text: 'hi' })
    expect(sent.status).toBe(200)
    for (let i = 0; i < 50 && !origins.get('m1', 'loai-real'); i++) await new Promise((resolve) => setTimeout(resolve, 10))
    expect(origins.get('m1', 'loai-real')).toMatchObject({ origin: 'api', via: 'project', keyId: 'env-bootstrap' })
  })
})
