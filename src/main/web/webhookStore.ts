import { randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readJsonFile, writeJsonAtomic } from '../jsonFile'

export const WEBHOOK_EVENT_COMPLETED = 'message.completed'
export const WEBHOOK_EVENT_RUN_STARTED = 'run.started'
export const WEBHOOK_EVENT_RUN_FAILED = 'run.failed'
/** Events a webhook may subscribe to; a webhook only receives the ones in its own `events`. */
export const WEBHOOK_EVENTS: readonly string[] = [WEBHOOK_EVENT_COMPLETED, WEBHOOK_EVENT_RUN_STARTED, WEBHOOK_EVENT_RUN_FAILED]
export const WEBHOOK_MAX_PER_KEY = 10
export const WEBHOOK_MAX_URL = 2048

export type WebhookView = {
  id: string
  url: string
  events: string[]
  createdAt: number
  lastDeliveryAt?: number
  lastStatus?: string
  disabledAt?: number
}

type SecretHistory = { secret: string; untilMs: number }

export type StoredWebhook = WebhookView & {
  keyId: string
  secret: string
  secretHistory: SecretHistory[]
  failingSince?: number
}

export type StoredDelivery = {
  id: string
  webhookId: string
  keyId: string
  event: string
  body: string
  createdAt: number
  attempts: number
  nextAt: number
  // skipped_live: not sent because a live SSE client already covered the account
  status: 'pending' | 'done' | 'failed' | 'skipped_live'
}

type WebhookFile = { version: 1; webhooks: StoredWebhook[]; deliveries: StoredDelivery[] }

export class WebhookError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'WebhookError'
  }
}

const STORE_VERSION = 1
const MAX_DELIVERY_AGE = 7 * 24 * 60 * 60_000
const SECRET_TTL = 24 * 60 * 60_000
const SECRET_MIN = 16
const SECRET_MAX = 256

function emptyStore(): WebhookFile {
  return { version: STORE_VERSION, webhooks: [], deliveries: [] }
}

function validFile(raw: unknown): raw is WebhookFile {
  const value = raw as Partial<WebhookFile> | null
  return Boolean(value && value.version === STORE_VERSION && Array.isArray(value.webhooks) && Array.isArray(value.deliveries))
}

function normalizeUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new WebhookError(400, 'invalid_url', 'url 不能为空')
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new WebhookError(400, 'invalid_url', 'url 不是合法地址')
  }
  if (url.protocol !== 'https:') throw new WebhookError(400, 'invalid_url', 'url 只支持 https')
  if (url.username || url.password) throw new WebhookError(400, 'invalid_url', 'url 不能带账号密码')
  if (url.toString().length > WEBHOOK_MAX_URL) throw new WebhookError(400, 'invalid_url', 'url 过长')
  return url.toString()
}

function normalizeEvents(value: unknown): string[] {
  if (value === undefined) return [WEBHOOK_EVENT_COMPLETED]
  if (!Array.isArray(value) || value.length === 0) throw new WebhookError(400, 'invalid_events', 'events 必须是非空数组')
  const events = [...new Set(value.map((item) => String(item)))]
  if (events.some((event) => !WEBHOOK_EVENTS.includes(event))) {
    throw new WebhookError(400, 'invalid_events', '只支持 ' + WEBHOOK_EVENTS.join(', '))
  }
  return events
}

function makeSecret(): string {
  return 'whsec_' + randomBytes(32).toString('base64url')
}

function checkSecret(value: unknown): string {
  if (typeof value !== 'string' || value.length < SECRET_MIN || value.length > SECRET_MAX) {
    throw new WebhookError(400, 'invalid_secret', `secret 长度必须为 ${SECRET_MIN}-${SECRET_MAX}`)
  }
  return value
}

export class WebhookStore {
  private readonly filePath: string
  private store: WebhookFile

  constructor(dataDir: string) {
    this.filePath = join(dataDir, 'webhooks.json')
    this.store = readJsonFile<WebhookFile>(this.filePath, emptyStore(), validFile)
  }

  private save(): void {
    writeJsonAtomic(this.filePath, this.store, 0o600)
  }

  list(keyId: string): WebhookView[] {
    return this.store.webhooks
      .filter((item) => item.keyId === keyId)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(({ keyId: _keyId, secret: _secret, secretHistory: _history, failingSince: _failing, ...view }) => view)
  }

  get(keyId: string, id: string): StoredWebhook {
    const record = this.store.webhooks.find((item) => item.keyId === keyId && item.id === id)
    if (!record) throw new WebhookError(404, 'webhook_not_found', '回调不存在')
    return record
  }

  create(keyId: string, input: Record<string, unknown>): { view: WebhookView; secret: string } {
    if (this.store.webhooks.filter((item) => item.keyId === keyId).length >= WEBHOOK_MAX_PER_KEY) {
      throw new WebhookError(400, 'too_many_webhooks', `每个令牌最多 ${WEBHOOK_MAX_PER_KEY} 条回调`)
    }
    const secret = input.secret === undefined ? makeSecret() : checkSecret(input.secret)
    const record: StoredWebhook = {
      id: 'wh_' + randomUUID(),
      keyId,
      url: normalizeUrl(input.url),
      events: normalizeEvents(input.events),
      secret,
      secretHistory: [],
      createdAt: Date.now()
    }
    this.store.webhooks.push(record)
    this.save()
    const { keyId: _keyId, secret: _secret, secretHistory: _history, failingSince: _failing, ...view } = record
    return { view, secret }
  }

  update(keyId: string, id: string, input: Record<string, unknown>): { view: WebhookView; secret?: string } {
    const record = this.get(keyId, id)
    if (input.url !== undefined) record.url = normalizeUrl(input.url)
    if (input.events !== undefined) record.events = normalizeEvents(input.events)
    let secret: string | undefined
    if (input.rotateSecret === true) {
      const now = Date.now()
      record.secretHistory = record.secretHistory.filter((item) => item.untilMs > now)
      record.secretHistory.push({ secret: record.secret, untilMs: now + SECRET_TTL })
      record.secret = makeSecret()
      secret = record.secret
    }
    this.save()
    const { keyId: _keyId, secret: _secret, secretHistory: _history, failingSince: _failing, ...view } = record
    return { view, ...(secret ? { secret } : {}) }
  }

  remove(keyId: string, id: string): boolean {
    const before = this.store.webhooks.length
    this.store.webhooks = this.store.webhooks.filter((item) => !(item.keyId === keyId && item.id === id))
    if (this.store.webhooks.length === before) return false
    this.store.deliveries = this.store.deliveries.filter((item) => item.webhookId !== id)
    this.save()
    return true
  }

  enqueue(delivery: StoredDelivery): void {
    this.store.deliveries.push(delivery)
    this.prune()
    this.save()
  }

  pending(now = Date.now()): StoredDelivery[] {
    this.prune(now)
    return this.store.deliveries.filter((item) => item.status === 'pending' && item.nextAt <= now).sort((a, b) => a.nextAt - b.nextAt)
  }

  finish(id: string, status: 'done' | 'failed'): void {
    const delivery = this.store.deliveries.find((item) => item.id === id)
    if (delivery) delivery.status = status
    this.save()
  }

  retry(id: string, nextAt: number, attempts: number): void {
    const delivery = this.store.deliveries.find((item) => item.id === id)
    if (delivery) {
      delivery.nextAt = nextAt
      delivery.attempts = attempts
    }
    this.save()
  }

  recordResult(webhookId: string, status: string, ok: boolean, now = Date.now()): void {
    const record = this.store.webhooks.find((item) => item.id === webhookId)
    if (!record) return
    record.lastDeliveryAt = now
    record.lastStatus = status
    if (ok) record.failingSince = undefined
    else {
      record.failingSince ??= now
      if (now - record.failingSince >= 3 * 24 * 60 * 60_000) record.disabledAt = now
    }
    this.save()
  }

  secretValues(record: StoredWebhook, now = Date.now()): string[] {
    return [record.secret, ...record.secretHistory.filter((item) => item.untilMs > now).map((item) => item.secret)]
  }

  private prune(now = Date.now()): void {
    const cutoff = now - MAX_DELIVERY_AGE
    this.store.deliveries = this.store.deliveries.filter((item) => item.status === 'pending' || item.createdAt >= cutoff)
  }
}
