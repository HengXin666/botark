import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebhookError, WebhookStore } from './webhookStore'
import { WebhookService } from './webhookService'

const dirs: string[] = []
function store(): WebhookStore {
  const dir = mkdtempSync(join(tmpdir(), 'botark-webhook-'))
  dirs.push(dir)
  return new WebhookStore(dir)
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('webhook store', () => {
  it('creates a webhook with a one-time secret and never lists it', () => {
    const s = store()
    const created = s.create('key1', { url: 'https://example.com/hook', events: ['message.completed'] })
    expect(created.secret).toMatch(/^whsec_/)
    expect(created.view).toMatchObject({ url: 'https://example.com/hook', events: ['message.completed'] })
    expect(JSON.stringify(s.list('key1'))).not.toContain(created.secret)
  })

  it('rejects http and more than ten webhooks', () => {
    const s = store()
    expect(() => s.create('key1', { url: 'http://example.com/hook' })).toThrow(WebhookError)
    for (let i = 0; i < 10; i++) s.create('key1', { url: `https://example.com/hook${i}` })
    expect(() => s.create('key1', { url: 'https://example.com/overflow' })).toThrow(WebhookError)
  })

  it('rotates a secret and keeps the old one valid for 24h', () => {
    const s = store()
    const created = s.create('key1', { url: 'https://example.com/hook' })
    const rotated = s.update('key1', created.view.id, { rotateSecret: true })
    expect(rotated.secret).toBeTruthy()
    expect(rotated.secret).not.toBe(created.secret)
    const record = s.get('key1', created.view.id)
    expect(s.secretValues(record)).toEqual(expect.arrayContaining([created.secret, rotated.secret!]))
  })
})

describe('webhook service', () => {
  it('delivers message.completed with an HMAC signature', async () => {
    const s = store()
    const created = s.create('key1', { url: 'https://example.com/hook' })
    const calls: Array<{ url: string; init: RequestInit }> = []
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init || {} })
      return new Response('', { status: 200 })
    }) as typeof fetch
    const service = new WebhookService(s, fakeFetch)
    try {
      await service.complete('key1', {
        botId: 'bot1',
        accountId: 'a1',
        projectId: 'p1',
        messageId: 'm-reply',
        replyTo: 'm-sent',
        status: 'done',
        preview: '回复正文',
        toolCalls: 3
      })
      await service.pump()
      expect(calls).toHaveLength(1)
      const headers = calls[0]!.init.headers as Record<string, string>
      const body = String(calls[0]!.init.body)
      const timestamp = headers['X-Webhook-Timestamp']!
      const expected = 'sha256=' + createHmac('sha256', created.secret).update(timestamp + '.' + body).digest('hex')
      expect(headers['X-Webhook-Id']).toBe(created.view.id)
      expect(headers['X-Webhook-Event']).toBe('message.completed')
      expect(headers['X-Webhook-Signature']).toBe(expected)
      expect(JSON.parse(body)).toMatchObject({ messageId: 'm-reply', replyTo: 'm-sent', preview: '回复正文', toolCalls: 3 })
      expect(s.list('key1')[0]!.lastStatus).toBe('200')
    } finally {
      service.close()
    }
  })

  it('records a failed attempt and schedules a retry', async () => {
    vi.useFakeTimers()
    const s = store()
    s.create('key1', { url: 'https://example.com/hook' })
    const fakeFetch = (async () => new Response('', { status: 500 })) as typeof fetch
    const service = new WebhookService(s, fakeFetch)
    try {
      await service.complete('key1', {
        botId: 'bot1',
        accountId: 'a1',
        projectId: 'p1',
        messageId: 'm-reply',
        replyTo: 'm-sent',
        status: 'done',
        preview: 'x',
        toolCalls: 0
      })
      await service.pump()
      expect(s.pending().length).toBe(0)
      vi.advanceTimersByTime(60_001)
      expect(s.pending().length).toBe(1)
    } finally {
      service.close()
      vi.useRealTimers()
    }
  })
  it('gives each webhook its own delivery so both settle once', async () => {
    const s = store()
    s.create('key1', { url: 'https://example.com/a' })
    s.create('key1', { url: 'https://example.com/b' })
    const calls: string[] = []
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push(String(url) + ' ' + (init?.headers as Record<string, string>)['X-Webhook-Delivery'])
      return new Response('', { status: 200 })
    }) as typeof fetch
    const service = new WebhookService(s, fakeFetch)
    try {
      await service.complete('key1', {
        botId: 'bot1',
        accountId: 'a1',
        projectId: 'p1',
        messageId: 'm-reply',
        replyTo: 'm-sent',
        status: 'done',
        preview: 'x',
        toolCalls: 0
      })
      // complete() already kicked off a pump in the background; wait until both deliveries settle
      await vi.waitFor(async () => {
        await service.pump()
        expect(s.pending()).toHaveLength(0)
      })
      expect(calls).toHaveLength(2)
      expect(new Set(calls.map((c) => c.split(' ')[1])).size).toBe(2)
    } finally {
      service.close()
    }
  })

  it('skips every account-scoped event while a live subscriber covers the account, unless opted out', async () => {
    const run = (accountId: string) => ({ botId: 'bot1', accountId, projectId: 'p1', replyTo: 'r1' })
    for (const skipWhenLive of [true, false]) {
      const s = store()
      s.create('key1', { url: 'https://example.com/hook', events: ['message.completed', 'run.started', 'run.failed'] })
      const delivered: string[] = []
      const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body))
        delivered.push(body.type + ':' + body.accountId)
        return new Response('', { status: 200 })
      }) as typeof fetch
      const service = new WebhookService(s, fakeFetch, { skipWhenLive })
      service.setLiveCheck((accountId, keyId) => accountId === 'accA' && keyId === 'key1')
      try {
        await service.runStarted('key1', run('accA'))
        await service.runFailed('key1', { ...run('accA'), reason: 'other', error: 'x' })
        await service.complete('key1', { ...run('accA'), messageId: 'm1', status: 'done', preview: 'x', toolCalls: 0 })
        await service.runStarted('key1', run('accB'))
        await vi.waitFor(async () => {
          await service.pump()
          expect(s.pending()).toHaveLength(0)
        })
        if (skipWhenLive) {
          expect(delivered).toEqual(['run.started:accB'])
          expect(service.skippedLiveCount()).toBe(3)
        } else {
          expect(delivered.sort()).toEqual(['message.completed:accA', 'run.failed:accA', 'run.started:accA', 'run.started:accB'])
          expect(service.skippedLiveCount()).toBe(0)
        }
      } finally {
        service.close()
      }
    }
  })

  it('reads BOTARK_WEBHOOK_SKIP_WHEN_LIVE=0 as opt-out and defaults on', () => {
    const before = process.env['BOTARK_WEBHOOK_SKIP_WHEN_LIVE']
    try {
      delete process.env['BOTARK_WEBHOOK_SKIP_WHEN_LIVE']
      const on = new WebhookService(store())
      expect(on.skipWhenLive).toBe(true)
      on.close()
      process.env['BOTARK_WEBHOOK_SKIP_WHEN_LIVE'] = '0'
      const off = new WebhookService(store())
      expect(off.skipWhenLive).toBe(false)
      off.close()
    } finally {
      if (before === undefined) delete process.env['BOTARK_WEBHOOK_SKIP_WHEN_LIVE']
      else process.env['BOTARK_WEBHOOK_SKIP_WHEN_LIVE'] = before
    }
  })
})
