import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RestApi } from './restApi'
import { WebhookStore } from './webhookStore'
import { WebhookService } from './webhookService'

const TOKEN = 'test-api-token-1234567890'
const TOKEN_ID = 'env-bootstrap'
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function start(sent: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'botark-api-webhook-'))
  dirs.push(dir)
  const recordingFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    sent.push(String(init?.body || ''))
    return new Response('', { status: 200 })
  }) as typeof fetch
  const service = new WebhookService(new WebhookStore(dir), recordingFetch, { skipWhenLive: true })
  const api = new RestApi({
    version: '1.0.0-test',
    getSnapshot: () => null,
    invokeIpc: async () => ({}),
    apiToken: TOKEN,
    webhooks: service
  })
  const server = createServer((req, res) => {
    void api.handle(req, res, new URL(req.url || '/', 'http://localhost'))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no address')
  return { api, service, server, base: 'http://127.0.0.1:' + address.port }
}

async function json(base: string, path: string, init: RequestInit = {}) {
  const response = await fetch(base + path, {
    ...init,
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json', ...(init.headers || {}) }
  })
  return { status: response.status, body: (await response.json()) as any }
}

describe('webhook REST routes', () => {
  it('creates, lists and deletes a webhook without leaking its secret', async () => {
    const { service, server, base } = await start()
    try {
      const created = await json(base, '/api/v1/webhooks', { method: 'POST', body: JSON.stringify({ url: 'https://example.com/hook' }) })
      expect(created.status).toBe(200)
      expect(created.body.secret).toMatch(/^whsec_/)
      const listed = await json(base, '/api/v1/webhooks')
      expect(listed.status).toBe(200)
      expect(JSON.stringify(listed.body)).not.toContain(created.body.secret)
      const deleted = await json(base, '/api/v1/webhooks/' + created.body.id, { method: 'DELETE' })
      expect(deleted.status).toBe(200)
    } finally {
      service.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('issues an SSE ticket', async () => {
    const { service, server, base } = await start()
    try {
      const ticket = await json(base, '/api/v1/events/ticket', { method: 'POST' })
      expect(ticket.status).toBe(200)
      expect(ticket.body.ticket).toMatch(/^tk_/)
      expect(ticket.body.expiresAt).toBeGreaterThan(Date.now())
    } finally {
      service.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('skips callbacks for accounts a live SSE stream covers, delivers the rest and after close', async () => {
    const sent: string[] = []
    const { api, service, server, base } = await start(sent)
    const abort = new AbortController()
    const info = (accountId: string, messageId: string) => ({
      botId: 'bot1', accountId, projectId: 'p1', messageId, replyTo: 'r1', status: 'done' as const, preview: 'hi', toolCalls: 0
    })
    try {
      await json(base, '/api/v1/webhooks', { method: 'POST', body: JSON.stringify({ url: 'https://example.com/hook' }) })
      const stream = await fetch(base + '/api/v1/events?accounts=accA', { headers: { Authorization: 'Bearer ' + TOKEN }, signal: abort.signal })
      const reader = stream.body!.getReader()
      await reader.read()
      // Inside the 2 s grace the stream is not live yet
      expect(api.hasLiveSubscriber('accA')).toBe(false)
      await new Promise((resolve) => setTimeout(resolve, 2_100))
      expect(api.hasLiveSubscriber('accA')).toBe(true)
      expect(api.hasLiveSubscriber('accB')).toBe(false)

      await service.complete(TOKEN_ID, info('accA', 'm1'))
      await service.complete(TOKEN_ID, info('accB', 'm2'))
      await service.pump()
      expect(sent.map((body) => JSON.parse(body).messageId)).toEqual(['m2'])
      expect(service.skippedLiveCount()).toBe(1)
      const listed = await json(base, '/api/v1/webhooks')
      expect(listed.body).toMatchObject({ skippedLive: 1, skipWhenLive: true })

      abort.abort()
      await reader.cancel().catch(() => undefined)
      for (let i = 0; i < 50 && api.hasLiveSubscriber('accA'); i++) await new Promise((resolve) => setTimeout(resolve, 20))
      expect(api.hasLiveSubscriber('accA')).toBe(false)
      await service.complete(TOKEN_ID, info('accA', 'm3'))
      await service.pump()
      expect(sent.map((body) => JSON.parse(body).messageId)).toEqual(['m2', 'm3'])
    } finally {
      abort.abort()
      service.close()
      api.dispose()
      server.closeAllConnections?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 10_000)
})
