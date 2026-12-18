import { createHmac, randomUUID } from 'node:crypto'
import { WEBHOOK_EVENT_COMPLETED, WebhookStore, type StoredWebhook, type WebhookView } from './webhookStore'

const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000]
const GIVE_UP_MS = 24 * 60 * 60_000
const TIMEOUT_MS = 10_000
const PREVIEW_MAX = 200

export type MessageCompletedInfo = {
  botId: string
  accountId: string
  projectId: string
  messageId: string
  replyTo: string
  status: 'done' | 'error' | 'interrupted'
  error?: string | null
  preview: string
  toolCalls: number
  // 回合结束标记: 这一回合不会再有回复 (只在首条之后的跟进结束时投一次)
  final?: boolean
}

export type DeliveryResult = { statusCode: number | null; durationMs: number; error?: string }

function signature(secret: string, timestamp: string, body: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(timestamp + '.' + body).digest('hex')
}

export class WebhookService {
  private pumping = false
  private readonly timer: NodeJS.Timeout

  constructor(
    private readonly store: WebhookStore,
    private readonly fetchImpl: typeof fetch = globalThis.fetch
  ) {
    this.timer = setInterval(() => void this.pump(), 1000)
    this.timer.unref?.()
  }

  close(): void {
    clearInterval(this.timer)
  }

  hasActive(keyId: string): boolean {
    return this.store.list(keyId).some((item) => item.disabledAt === undefined)
  }

  list(keyId: string) {
    return this.store.list(keyId)
  }

  create(keyId: string, input: Record<string, unknown>) {
    return this.store.create(keyId, input)
  }

  update(keyId: string, id: string, input: Record<string, unknown>) {
    return this.store.update(keyId, id, input)
  }

  remove(keyId: string, id: string): boolean {
    return this.store.remove(keyId, id)
  }

  async complete(keyId: string, info: MessageCompletedInfo): Promise<void> {
    const event = {
      id: 'evt_' + randomUUID(),
      type: WEBHOOK_EVENT_COMPLETED,
      createdAt: Date.now(),
      botId: info.botId,
      accountId: info.accountId,
      projectId: info.projectId,
      messageId: info.messageId,
      replyTo: info.replyTo,
      status: info.status,
      error: info.error ?? null,
      preview: String(info.preview || '').slice(0, PREVIEW_MAX),
      toolCalls: Math.max(0, Math.floor(info.toolCalls)),
      final: Boolean(info.final)
    }
    const body = JSON.stringify(event)
    const hooks = this.store.list(keyId).filter((hook) => hook.disabledAt === undefined && hook.events.includes(WEBHOOK_EVENT_COMPLETED))
    if (hooks.length === 0) return
    for (const hook of hooks) {
      // One delivery id per webhook so retries for several hooks never overwrite each other
      this.store.enqueue({
        id: 'dlv_' + randomUUID(),
        webhookId: hook.id,
        keyId,
        event: event.type,
        body,
        createdAt: event.createdAt,
        attempts: 0,
        nextAt: event.createdAt,
        status: 'pending'
      })
    }
    void this.pump()
  }

  async ping(keyId: string, id: string): Promise<DeliveryResult> {
    const hook = this.store.get(keyId, id)
    if (hook.disabledAt !== undefined) return { statusCode: null, durationMs: 0, error: '回调已停用' }
    const event = { id: 'evt_' + randomUUID(), type: 'webhook.ping', createdAt: Date.now() }
    return this.send(hook, event.id, event.type, JSON.stringify(event))
  }

  async pump(now = Date.now()): Promise<void> {
    if (this.pumping) return
    this.pumping = true
    try {
      for (const delivery of this.store.pending(now)) {
        let hook: StoredWebhook
        try {
          hook = this.store.get(delivery.keyId, delivery.webhookId)
        } catch {
          this.store.finish(delivery.id, 'failed')
          continue
        }
        if (hook.disabledAt !== undefined) {
          this.store.finish(delivery.id, 'failed')
          continue
        }
        const result = await this.send(hook, delivery.id, delivery.event, delivery.body)
        if (result.statusCode !== null && result.statusCode >= 200 && result.statusCode < 300) {
          this.store.finish(delivery.id, 'done')
          continue
        }
        const elapsed = Date.now() - delivery.createdAt
        const attempts = delivery.attempts + 1
        if (elapsed >= GIVE_UP_MS || attempts > BACKOFF_MS.length) {
          this.store.finish(delivery.id, 'failed')
          continue
        }
        this.store.retry(delivery.id, Date.now() + BACKOFF_MS[attempts - 1]!, attempts)
      }
    } finally {
      this.pumping = false
    }
  }

  private async send(hook: StoredWebhook, deliveryId: string, event: string, body: string): Promise<DeliveryResult> {
    const started = Date.now()
    const timestamp = String(Math.floor(started / 1000))
    const signatures = this.store.secretValues(hook).map((secret) => signature(secret, timestamp, body))
    try {
      const response = await this.fetchImpl(hook.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Id': hook.id,
          'X-Webhook-Event': event,
          'X-Webhook-Delivery': deliveryId,
          'X-Webhook-Timestamp': timestamp,
          'X-Webhook-Signature': signatures.join(', ')
        },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS)
      })
      const result = { statusCode: response.status, durationMs: Date.now() - started }
      const ok = response.status >= 200 && response.status < 300
      this.store.recordResult(hook.id, String(response.status), ok)
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.store.recordResult(hook.id, 'error', false)
      return { statusCode: null, durationMs: Date.now() - started, error: message }
    }
  }
}

export type { WebhookView }
