import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileWorkspaceSnapshot } from '@shared/mobileSync'
import { RestApi } from './restApi'
import { RunTracker, classifyRunFailure, quotaFromHarkSummary } from './runEvents'
import { WebhookStore } from './webhookStore'
import { WebhookService } from './webhookService'

const TOKEN = 'test-api-token-1234567890'
const snapshot = {
  version: 1,
  updatedAtMs: Date.now(),
  hostName: 'test',
  selectedBotId: 'bot1',
  groups: [],
  bots: [{ id: 'bot1', platformId: 'hark', name: 'Hark One', groupId: 'g1', activeAccountId: 'h1', activeSessionId: 'p1', activeSessionKind: 'project', lastActivityAt: Date.now() }],
  accounts: { h1: { id: 'h1', platformId: 'hark', displayName: 'Hark One', handle: 'one@example.com', status: 'online' } },
  messages: { bot1: [] },
  approvals: {}
} as unknown as MobileWorkspaceSnapshot

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

type Delivery = { url: string; headers: Record<string, string>; body: string; json: Record<string, any> }
type Poll = (api: RestApi, n: number) => Promise<Record<string, unknown>>

async function harness(poll: Poll, billing: unknown = null) {
  const dir = mkdtempSync(join(tmpdir(), 'botark-run-events-'))
  dirs.push(dir)
  const store = new WebhookStore(dir)
  const deliveries: Delivery[] = []
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = String(init?.body)
    deliveries.push({ url: String(url), headers: init?.headers as Record<string, string>, body, json: JSON.parse(body) })
    return new Response('', { status: 200 })
  }) as typeof fetch
  const service = new WebhookService(store, fakeFetch)
  let polls = 0
  let api!: RestApi
  api = new RestApi({
    version: '1.0.0-test',
    getSnapshot: () => snapshot,
    invokeIpc: async (channel, args) => {
      const request = args[0] as Record<string, unknown>
      if (channel !== 'bothub:hark:rpc') return { ok: false, status: 404, message: 'not mocked' }
      if (request.op === 'sendMessage') return { ok: true, data: { responseMessageId: 'r2' } }
      if (request.op === 'conversationMessages') return { ok: true, data: { messages: [] } }
      if (request.op === 'conversationStatus') return { ok: true, data: { statuses: {} } }
      if (request.op === 'pollReply') {
        polls += 1
        try {
          return { ok: true, data: await poll(api, polls) }
        } catch (error) {
          const e = error as { status?: number; message?: string }
          return { ok: false, status: e.status ?? 0, message: e.message }
        }
      }
      if (request.op === 'call' && request.path === '/billing/summary') return { ok: true, data: billing }
      return { ok: false, status: 404, message: 'not mocked' }
    },
    apiToken: TOKEN,
    webhooks: service,
    followIdleGraceMs: 0,
    followRetryMs: 2
  })
  const server = createServer((req, res) => void api.handle(req, res, new URL(req.url || '/', 'http://localhost')))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no address')
  const base = 'http://127.0.0.1:' + address.port
  const call = async (path: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    return { status: response.status, body: (await response.json()) as any }
  }
  const hook = async (path: string, events?: string[]) => (await call('/api/v1/webhooks', { url: 'https://example.com' + path, ...(events ? { events } : {}) })).body
  const settle = async (want: (d: Delivery[]) => boolean) => {
    await vi.waitFor(
      async () => {
        await service.pump()
        expect(want(deliveries)).toBe(true)
      },
      { timeout: 3000, interval: 20 }
    )
  }
  const close = async () => {
    service.close()
    api.dispose()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  return { api, call, hook, settle, close, deliveries, store }
}

const typesAt = (deliveries: Delivery[], path: string) => deliveries.filter((d) => d.url.endsWith(path)).map((d) => d.json.type)
const done = (content: string) => ({ done: true, reply: { id: 'hark_r2', content }, messages: [] })
// The pollReply watch (harkIpcLive) tags its own thinking / text fragments with replyTo while it waits
const thinking = { type: 'activity', accountId: 'h1', conversationId: 'p1', busy: true, activityText: '想一想', replyTo: 'r2', messageId: 'hark_r2' }
const textDelta = (text: string) => ({ type: 'stream', accountId: 'h1', conversationId: 'bot1', sessionId: 'p1', messageId: 'hark_r2', text, done: false, replyTo: 'r2' })

describe('webhook registration with run events', () => {
  it('accepts run.started / run.failed and rejects unknown events', async () => {
    const h = await harness(async () => done('x'))
    try {
      const ok = await h.call('/api/v1/webhooks', { url: 'https://example.com/all', events: ['message.completed', 'run.started', 'run.failed'] })
      expect(ok.status).toBe(200)
      expect(ok.body.events).toEqual(['message.completed', 'run.started', 'run.failed'])
      const onlyRun = await h.call('/api/v1/webhooks', { url: 'https://example.com/run', events: ['run.failed'] })
      expect(onlyRun.status).toBe(200)
      const bad = await h.call('/api/v1/webhooks', { url: 'https://example.com/bad', events: ['run.started', 'run.bogus'] })
      expect(bad.status).toBe(400)
      expect(JSON.stringify(bad.body)).toContain('invalid_events')
      // Default stays message.completed only, so old registrations never see the new events
      const legacy = await h.call('/api/v1/webhooks', { url: 'https://example.com/legacy' })
      expect(legacy.body.events).toEqual(['message.completed'])
    } finally {
      await h.close()
    }
  })
})

describe('run.started', () => {
  it('fires once on the first upstream fragment, before message.completed, only to subscribers', async () => {
    const h = await harness(async (api, n) => {
      if (n === 1) {
        api.relayHarkEvent(thinking)
        api.relayHarkEvent(textDelta('第一'))
        api.relayHarkEvent(textDelta('第一段'))
        api.relayHarkEvent({ ...thinking, activityText: '再想想' })
        return done('第一段完')
      }
      return { done: false, reply: null, messages: [] }
    })
    try {
      const all = await h.hook('/all', ['message.completed', 'run.started', 'run.failed'])
      await h.hook('/legacy', ['message.completed'])
      const sent = await h.call('/api/v1/bots/bot1/messages', { text: '查一下' })
      expect(sent.status).toBe(200)
      expect(sent.body.messageId).toBe('r2')
      await h.settle((d) => typesAt(d, '/all').filter((t) => t === 'message.completed').length >= 2 && typesAt(d, '/legacy').length >= 2)
      expect(typesAt(h.deliveries, '/all')).toEqual(['run.started', 'message.completed', 'message.completed'])
      expect(typesAt(h.deliveries, '/legacy')).toEqual(['message.completed', 'message.completed'])
      const started = h.deliveries.find((d) => d.json.type === 'run.started')!
      expect(started.json).toMatchObject({ type: 'run.started', botId: 'bot1', accountId: 'h1', projectId: 'p1', replyTo: 'r2' })
      expect(started.json.id).toMatch(/^evt_/)
      expect(typeof started.json.createdAt).toBe('number')
      expect(typeof started.json.at).toBe('number')
      // Same headers and HMAC signing as message.completed
      const secret = all.secret as string
      const ts = started.headers['X-Webhook-Timestamp']!
      expect(started.headers['X-Webhook-Id']).toBe(all.id)
      expect(started.headers['X-Webhook-Event']).toBe('run.started')
      expect(started.headers['X-Webhook-Delivery']).toMatch(/^dlv_/)
      expect(started.headers['Content-Type']).toBe('application/json')
      expect(started.headers['X-Webhook-Signature']).toBe('sha256=' + createHmac('sha256', secret).update(ts + '.' + started.body).digest('hex'))
    } finally {
      await h.close()
    }
  })

  it('falls back to the first poll with output when no tagged fragment arrived', async () => {
    const h = await harness(async (_api, n) => (n === 1 ? done('好') : { done: false, reply: null, messages: [] }))
    try {
      await h.hook('/all', ['message.completed', 'run.started', 'run.failed'])
      await h.call('/api/v1/bots/bot1/messages', { text: '查一下' })
      await h.settle((d) => typesAt(d, '/all').length >= 3)
      expect(typesAt(h.deliveries, '/all')).toEqual(['run.started', 'message.completed', 'message.completed'])
    } finally {
      await h.close()
    }
  })

  it('sends nothing new for notify:false', async () => {
    const h = await harness(async (api) => {
      api.relayHarkEvent(thinking)
      return done('好')
    })
    try {
      await h.hook('/all', ['message.completed', 'run.started', 'run.failed'])
      await h.call('/api/v1/bots/bot1/messages', { text: '查一下', notify: false })
      await new Promise((resolve) => setTimeout(resolve, 150))
      await h.settle(() => true)
      expect(h.deliveries).toHaveLength(0)
    } finally {
      await h.close()
    }
  })
})

describe('run.failed', () => {
  it('reports quota_limit with a quota snapshot and never run.started afterwards', async () => {
    const billing = { meters: { harkTokens: { dailyUsed: 100, dailyLimit: 100, dailyResetsAt: '2026-12-24T00:00:00Z', poolUsed: 10, poolLimit: 1000 } } }
    const h = await harness(async (api, n) => {
      if (n > 1) {
        api.relayHarkEvent(textDelta('late'))
        return { done: false, reply: null, messages: [] }
      }
      return { done: true, reply: { id: 'hark_r2', content: '', error: 'Usage limit reached', jobStatus: 'cost_capped' }, messages: [] }
    }, billing)
    try {
      await h.hook('/all', ['message.completed', 'run.started', 'run.failed'])
      await h.hook('/legacy', ['message.completed'])
      await h.call('/api/v1/bots/bot1/messages', { text: '查一下' })
      await h.settle((d) => typesAt(d, '/all').length >= 2 && typesAt(d, '/legacy').length >= 1)
      // A fragment that shows up after the failure must not produce run.started
      h.api.relayHarkEvent(textDelta('after'))
      await h.settle(() => true)
      expect(typesAt(h.deliveries, '/all')).toEqual(['run.failed', 'message.completed'])
      expect(typesAt(h.deliveries, '/legacy')).toEqual(['message.completed'])
      const failed = h.deliveries.find((d) => d.json.type === 'run.failed')!
      expect(failed.headers['X-Webhook-Event']).toBe('run.failed')
      expect(failed.json).toMatchObject({
        type: 'run.failed',
        botId: 'bot1',
        accountId: 'h1',
        projectId: 'p1',
        replyTo: 'r2',
        reason: 'quota_limit',
        error: 'Usage limit reached',
        quota: { used: 100, total: 100, resetAt: Date.parse('2026-12-24T00:00:00Z') }
      })
    } finally {
      await h.close()
    }
  })

  it('reports quota_limit for a cost_capped job with no output and no error text', async () => {
    const h = await harness(async () => ({ done: true, reply: { id: 'hark_r2', content: '', jobStatus: 'cost_capped' }, messages: [] }))
    try {
      await h.hook('/all', ['message.completed', 'run.started', 'run.failed'])
      await h.call('/api/v1/bots/bot1/messages', { text: '查一下' })
      await h.settle((d) => typesAt(d, '/all').length >= 2)
      expect(typesAt(h.deliveries, '/all')).toEqual(['run.failed', 'message.completed'])
      expect(h.deliveries[0]!.json.reason).toBe('quota_limit')
      expect(h.deliveries[0]!.json.quota).toBeUndefined()
      expect(h.deliveries[1]!.json.status).toBe('error')
    } finally {
      await h.close()
    }
  })

  it('reports upstream_unreachable when the sync connection never answered', async () => {
    const h = await harness(async () => ({ done: false, reply: null, timedOut: true, messages: [], unreachable: { error: 'fetch failed: connect ECONNREFUSED 127.0.0.1:7890' } }))
    try {
      await h.hook('/all', ['message.completed', 'run.started', 'run.failed'])
      await h.hook('/run', ['run.failed'])
      await h.call('/api/v1/bots/bot1/messages', { text: '查一下' })
      await h.settle((d) => typesAt(d, '/all').length >= 2 && typesAt(d, '/run').length >= 1)
      expect(typesAt(h.deliveries, '/all')).toEqual(['run.failed', 'message.completed'])
      expect(typesAt(h.deliveries, '/run')).toEqual(['run.failed'])
      expect(h.deliveries.find((d) => d.url.endsWith('/run'))!.json).toMatchObject({ reason: 'upstream_unreachable', replyTo: 'r2' })
    } finally {
      await h.close()
    }
  })

  it('keeps watching (no run.failed) once the run already started', async () => {
    const h = await harness(async (api, n) => {
      if (n === 1) {
        api.relayHarkEvent(thinking)
        return { done: false, reply: null, timedOut: true, messages: [], unreachable: { error: 'fetch failed' } }
      }
      return n === 2 ? done('好了') : { done: false, reply: null, messages: [] }
    })
    try {
      await h.hook('/all', ['message.completed', 'run.started', 'run.failed'])
      await h.call('/api/v1/bots/bot1/messages', { text: '查一下' })
      await h.settle((d) => typesAt(d, '/all').length >= 3)
      expect(typesAt(h.deliveries, '/all')).toEqual(['run.started', 'message.completed', 'message.completed'])
    } finally {
      await h.close()
    }
  })
})

describe('run event helpers', () => {
  it('classifies upstream failures', () => {
    expect(classifyRunFailure({ status: 502, message: 'fetch failed' })).toBe('upstream_unreachable')
    expect(classifyRunFailure({ status: 0, message: 'connect ETIMEDOUT' })).toBe('upstream_unreachable')
    expect(classifyRunFailure({ status: 403, code: 'hark_forbidden', message: 'Hark 拒绝了请求 (403)' })).toBe('upstream_unreachable')
    expect(classifyRunFailure({ status: 401, message: 'Hark API error 401' })).toBe('auth')
    expect(classifyRunFailure({ status: 403, message: 'forbidden' })).toBe('auth')
    expect(classifyRunFailure({ message: 'Session expired, please sign in' })).toBe('auth')
    expect(classifyRunFailure({ message: 'You have reached your usage limit' })).toBe('quota_limit')
    expect(classifyRunFailure({ status: 429, message: 'quota exceeded' })).toBe('quota_limit')
    expect(classifyRunFailure({ jobStatus: 'cost_capped' })).toBe('quota_limit')
    expect(classifyRunFailure({ status: 400, message: 'bad things' })).toBe('other')
    expect(classifyRunFailure({ jobStatus: 'failed', message: 'Hark job failed' })).toBe('other')
  })

  it('reads the exhausted meter from a Hark billing summary', () => {
    expect(quotaFromHarkSummary({ meters: { harkTokens: { dailyUsed: 5, dailyLimit: 10, poolUsed: 900, poolLimit: 900, poolResetsAt: 1790000000 } } })).toEqual({
      used: 900,
      total: 900,
      resetAt: 1790000000000
    })
    expect(quotaFromHarkSummary({ meters: {} })).toBeNull()
    expect(quotaFromHarkSummary(null)).toBeNull()
  })

  it('settles each replyTo once: start and fail are mutually exclusive', () => {
    const t = new RunTracker()
    const run = { keyId: 'k', replyTo: 'r1', botId: 'b', accountId: 'a', projectId: 'p' }
    t.track(run)
    expect(t.start('hark_r1')).toEqual(run)
    expect(t.start('r1')).toBeNull()
    expect(t.fail('r1')).toBeNull()
    t.track({ ...run, replyTo: 'r2' })
    expect(t.fail('r2')).toMatchObject({ replyTo: 'r2' })
    expect(t.start('r2')).toBeNull()
    expect(t.start('unknown')).toBeNull()
  })
})
