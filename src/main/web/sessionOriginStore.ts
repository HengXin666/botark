// 会话来源落盘: REST 建出 / 驱动过的会话记在 userData/session-origins.json,
// 重启后界面仍能标出「由 Agent 经 API 驱动」。
import { join } from 'node:path'
import { readJsonFile, writeJsonAtomic } from '../jsonFile'
import { isSessionOrigin, sessionOriginKey, type SessionOrigin, type SessionOriginVia } from '@shared/sessionOrigin'

/** 最多记这么多条, 超出丢最久没动的 */
export const SESSION_ORIGIN_MAX = 2000
/** 这么久没被 API 也没被界面碰过的条目丢掉 */
export const SESSION_ORIGIN_TTL_MS = 90 * 24 * 60 * 60_000
const STORE_VERSION = 1
/** loai_new_ 占位别名不是会话, 不记 */
const PLACEHOLDER_PREFIX = 'loai_new_'

type OriginFile = { version: 1; origins: SessionOrigin[] }

function validFile(raw: unknown): raw is OriginFile {
  const value = raw as Partial<OriginFile> | null
  return Boolean(value && value.version === STORE_VERSION && Array.isArray(value.origins))
}

function touchedAt(origin: SessionOrigin): number {
  return Math.max(origin.lastApiAt, origin.lastUiAt)
}

export interface RecordApiInput {
  accountId: string
  sessionId: string
  via: SessionOriginVia
  keyId: string
  keyName?: string
}

/** 不给 dataDir 时只在内存 (测试) */
export class SessionOriginStore {
  private readonly filePath: string | null
  private readonly now: () => number
  private readonly origins = new Map<string, SessionOrigin>()
  private readonly listeners = new Set<(origins: SessionOrigin[]) => void>()

  constructor(dataDir?: string | null, options: { now?: () => number } = {}) {
    this.filePath = dataDir ? join(dataDir, 'session-origins.json') : null
    this.now = options.now ?? Date.now
    if (!this.filePath) return
    let file: OriginFile
    try {
      file = readJsonFile<OriginFile>(this.filePath, { version: STORE_VERSION, origins: [] }, validFile)
    } catch (error) {
      console.error('[rest] session origin store unreadable', error instanceof Error ? error.message : error)
      file = { version: STORE_VERSION, origins: [] }
    }
    const cutoff = this.now() - SESSION_ORIGIN_TTL_MS
    for (const entry of file.origins) {
      if (!isSessionOrigin(entry) || touchedAt(entry) < cutoff) continue
      this.origins.set(sessionOriginKey(entry.accountId, entry.sessionId), { ...entry })
    }
  }

  /** REST 建了项目或发了消息: 记下 / 刷新这条会话的 API 来源 */
  recordApi(input: RecordApiInput): SessionOrigin | null {
    const accountId = input.accountId.trim()
    const sessionId = input.sessionId.trim()
    if (!accountId || !sessionId || sessionId.startsWith(PLACEHOLDER_PREFIX)) return null
    const key = sessionOriginKey(accountId, sessionId)
    const prev = this.origins.get(key)
    const at = this.now()
    const next: SessionOrigin = {
      accountId,
      sessionId,
      origin: 'api',
      via: prev?.via ?? input.via,
      keyId: input.keyId,
      keyName: input.keyName ?? prev?.keyName ?? '',
      firstApiAt: prev?.firstApiAt ?? at,
      lastApiAt: at,
      lastUiAt: prev?.lastUiAt ?? 0
    }
    this.origins.delete(key)
    this.origins.set(key, next)
    this.save()
    return next
  }

  /** 用户在界面里给这条会话发了消息; 只更新已标为 API 的会话, 纯界面会话不记 */
  markUi(accountId: string, sessionId: string): SessionOrigin | null {
    const prev = this.origins.get(sessionOriginKey(accountId, sessionId))
    if (!prev) return null
    const next = { ...prev, lastUiAt: this.now() }
    this.origins.set(sessionOriginKey(accountId, sessionId), next)
    this.save()
    return next
  }

  get(accountId: string, sessionId: string): SessionOrigin | null {
    return this.origins.get(sessionOriginKey(accountId, sessionId)) ?? null
  }

  list(): SessionOrigin[] {
    return [...this.origins.values()].map((entry) => ({ ...entry }))
  }

  onChange(listener: (origins: SessionOrigin[]) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private save(): void {
    while (this.origins.size > SESSION_ORIGIN_MAX) {
      let oldestKey: string | null = null
      let oldestAt = Infinity
      for (const [key, entry] of this.origins) {
        const at = touchedAt(entry)
        if (at < oldestAt) {
          oldestAt = at
          oldestKey = key
        }
      }
      if (oldestKey === null) break
      this.origins.delete(oldestKey)
    }
    if (this.filePath) {
      try {
        writeJsonAtomic(this.filePath, { version: STORE_VERSION, origins: [...this.origins.values()] })
      } catch (error) {
        console.error('[rest] session origin store write failed', error instanceof Error ? error.message : error)
      }
    }
    const snapshot = this.list()
    for (const listener of this.listeners) {
      try {
        listener(snapshot)
      } catch {
        /* a broken listener must not block the others */
      }
    }
  }
}
