import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RestApi } from './restApi'
import { WebhookStore } from './webhookStore'
import { WebhookService } from './webhookService'

const TOKEN = 'test-api-token-1234567890'
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function start() {
  const dir = mkdtempSync(join(tmpdir(), 'botark-api-webhook-'))
  dirs.push(dir)
  const service = new WebhookService(new WebhookStore(dir), (async () => new Response('', { status: 200 })) as typeof fetch)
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
})
