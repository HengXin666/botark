// Durable chat-history cache: every message the client sees is appended to a
// JSONL file (0600) and kept at least the retention window, so the REST
// chat-log endpoint can answer time-range queries without a middleman.
// Later lines for the same message win (streaming text settles in place).
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { MobileWorkspaceSnapshot } from '@shared/mobileSync'

export const CHAT_LOG_RETENTION_DAYS = 7
const DAY_MS = 24 * 60 * 60 * 1000

export interface ChatLogRecord {
  id: string
  accountId: string
  platformId?: string
  botId?: string
  botName?: string
  groupId?: string
  groupName?: string
  sessionId?: string
  sessionTitle?: string
  role: 'user' | 'assistant'
  text: string
  createdAt: number
  tools?: unknown[]
  media?: unknown[]
}

export interface ChatLogQuery {
  fromMs?: number
  toMs?: number
  accountIds?: string[]
  botIds?: string[]
  platformId?: string
  limit: number
  cursor?: string
  order?: 'asc' | 'desc'
}

export interface ChatLogPage {
  messages: ChatLogRecord[]
  total: number
  hasMore: boolean
  nextCursor: string | null
}

export interface ChatLogStats {
  total: number
  retentionDays: number
  oldestAt: number | null
  newestAt: number | null
  accounts: Record<string, number>
}

function keyOf(record: ChatLogRecord): string {
  return [record.accountId, record.sessionId ?? record.botId ?? '', record.id].join('|')
}

function encodeCursor(record: ChatLogRecord): string {
  return Buffer.from(JSON.stringify([record.createdAt, keyOf(record)]), 'utf8').toString('base64url')
}

function decodeCursor(cursor: string): [number, string] | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown
    if (Array.isArray(parsed) && typeof parsed[0] === 'number' && typeof parsed[1] === 'string') {
      return [parsed[0], parsed[1]]
    }
  } catch {
    /* invalid cursor */
  }
  return null
}

export class ChatLogStore {
  private readonly filePath: string
  private readonly retentionMs: number
  private readonly records = new Map<string, ChatLogRecord>()
  private loaded = false

  constructor(dir: string, retentionDays = CHAT_LOG_RETENTION_DAYS) {
    this.filePath = join(dir, 'chat-log.jsonl')
    this.retentionMs = Math.max(1, retentionDays) * DAY_MS
  }

  get retentionDays(): number {
    return Math.round(this.retentionMs / DAY_MS)
  }

  private cutoff(now = Date.now()): number {
    return now - this.retentionMs
  }

  private load(): void {
    if (this.loaded) return
    this.loaded = true
    if (!existsSync(this.filePath)) return
    const cutoff = this.cutoff()
    let expired = 0
    for (const line of readFileSync(this.filePath, 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        const record = JSON.parse(line) as ChatLogRecord
        if (!record?.id || !record.accountId || typeof record.createdAt !== 'number') continue
        if (record.createdAt < cutoff) {
          expired += 1
          continue
        }
        this.records.set(keyOf(record), record)
      } catch {
        /* skip a torn line */
      }
    }
    if (expired > 0) this.rewrite()
  }

  private rewrite(): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    const tmp = this.filePath + '.tmp'
    const lines = [...this.records.values()]
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((record) => JSON.stringify(record))
    writeFileSync(tmp, lines.length ? lines.join('\n') + '\n' : '', { mode: 0o600 })
    renameSync(tmp, this.filePath)
    try {
      chmodSync(this.filePath, 0o600)
    } catch {
      /* best effort */
    }
  }

  /** Append new/changed records; returns how many were stored. */
  ingest(records: ChatLogRecord[], now = Date.now()): number {
    this.load()
    const cutoff = this.cutoff(now)
    const fresh: ChatLogRecord[] = []
    for (const record of records) {
      if (!record.id || !record.accountId || !Number.isFinite(record.createdAt)) continue
      if (record.createdAt < cutoff) continue
      const key = keyOf(record)
      const prev = this.records.get(key)
      if (prev && prev.text === record.text && prev.createdAt === record.createdAt) continue
      // Streaming snapshots carry partial text; never shrink a settled record.
      if (prev && record.text.length < prev.text.length && prev.createdAt === record.createdAt) continue
      this.records.set(key, record)
      fresh.push(record)
    }
    if (fresh.length > 0) {
      mkdirSync(dirname(this.filePath), { recursive: true })
      appendFileSync(this.filePath, fresh.map((r) => JSON.stringify(r)).join('\n') + '\n', { mode: 0o600 })
      try {
        chmodSync(this.filePath, 0o600)
      } catch {
        /* best effort */
      }
    }
    this.prune(now)
    return fresh.length
  }

  /** Drop records older than the retention window. */
  prune(now = Date.now()): number {
    this.load()
    const cutoff = this.cutoff(now)
    let removed = 0
    for (const [key, record] of this.records) {
      if (record.createdAt < cutoff) {
        this.records.delete(key)
        removed += 1
      }
    }
    if (removed > 0) this.rewrite()
    return removed
  }

  /** Ingest every message in a workspace snapshot (the live sync path). */
  ingestSnapshot(snapshot: MobileWorkspaceSnapshot): number {
    const bots = new Map((snapshot.bots ?? []).map((bot) => [bot.id, bot]))
    const groups = new Map((snapshot.groups ?? []).map((group) => [group.id, group.name]))
    const records: ChatLogRecord[] = []
    for (const [botId, messages] of Object.entries(snapshot.messages ?? {})) {
      const bot = bots.get(botId)
      for (const message of messages ?? []) {
        if (!message?.id || !message.accountId) continue
        records.push({
          id: message.id,
          accountId: message.accountId,
          platformId: bot?.platformId ?? snapshot.accounts?.[message.accountId]?.platformId,
          botId,
          botName: bot?.name,
          groupId: bot?.groupId,
          groupName: bot ? groups.get(bot.groupId) : undefined,
          sessionId: bot?.activeSessionId,
          sessionTitle: bot?.activeSessionTitle,
          role: message.role === 'user' ? 'user' : 'assistant',
          text: message.text ?? '',
          createdAt: message.createdAt,
          ...(message.tools?.length ? { tools: message.tools as unknown[] } : {}),
          ...(message.media?.length ? { media: message.media as unknown[] } : {})
        })
      }
    }
    return this.ingest(records)
  }

  query(query: ChatLogQuery): ChatLogPage {
    this.load()
    const accounts = query.accountIds?.length ? new Set(query.accountIds) : null
    const bots = query.botIds?.length ? new Set(query.botIds) : null
    const rows = [...this.records.values()]
      .filter((r) => query.fromMs === undefined || r.createdAt >= query.fromMs)
      .filter((r) => query.toMs === undefined || r.createdAt <= query.toMs)
      .filter((r) => !accounts || accounts.has(r.accountId))
      .filter((r) => !bots || (r.botId !== undefined && bots.has(r.botId)))
      .filter((r) => !query.platformId || r.platformId === query.platformId)
      .sort((a, b) => a.createdAt - b.createdAt || keyOf(a).localeCompare(keyOf(b)))
    const total = rows.length
    const desc = query.order === 'desc'
    const ordered = desc ? rows.reverse() : rows
    let start = 0
    if (query.cursor) {
      const decoded = decodeCursor(query.cursor)
      if (decoded) {
        const [at, key] = decoded
        const idx = ordered.findIndex(
          (r) => r.createdAt === at && keyOf(r) === key
        )
        if (idx >= 0) start = idx + 1
      }
    }
    const limit = Math.max(1, Math.min(1000, Math.floor(query.limit) || 200))
    const messages = ordered.slice(start, start + limit)
    const hasMore = start + messages.length < ordered.length
    return {
      messages,
      total,
      hasMore,
      nextCursor: hasMore && messages.length ? encodeCursor(messages[messages.length - 1]!) : null
    }
  }

  stats(): ChatLogStats {
    this.load()
    const accounts: Record<string, number> = {}
    let oldestAt: number | null = null
    let newestAt: number | null = null
    for (const record of this.records.values()) {
      accounts[record.accountId] = (accounts[record.accountId] ?? 0) + 1
      oldestAt = oldestAt === null ? record.createdAt : Math.min(oldestAt, record.createdAt)
      newestAt = newestAt === null ? record.createdAt : Math.max(newestAt, record.createdAt)
    }
    return { total: this.records.size, retentionDays: this.retentionDays, oldestAt, newestAt, accounts }
  }
}

let shared: ChatLogStore | null = null

/** Process-wide store under userData; created by the first caller that knows the dir. */
export function chatLogStore(dir?: string): ChatLogStore | null {
  if (!shared && dir) shared = new ChatLogStore(dir)
  return shared
}
