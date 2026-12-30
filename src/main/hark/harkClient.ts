/**
 * Hark Go REST + Real-time Sync (`/api/sync/conversation` SSE + `/api/sync/poll` fallback)
 * bound to an Electron session partition.
 *
 * Reverse-engineered from Hark.app (0.1.21) & frontend chunks `DD3Rh-3z.js`,
 * `j8yWSo31.js`, and `worker-Ce4znvdx.js`.
 * Never logs cookie values or tokens.
 */

import { edgeOf, snapshotHistoryEdge, type HarkHistoryCursor, type HarkHistoryEdge } from './harkHistory'
import { randomUUID } from 'node:crypto'
import { session as electronSession, type Session } from 'electron'
import { applyProxyToPartition } from '../proxy/accountProxy'
import { guessMediaMimeFromName, inferMediaMime } from '../mediaMime'
import { partitionForAccount } from '../webContentsViewManager'
import { HarkWatchRegistry } from './watchRegistry'
import { getOrLoadCachedMedia } from '../mediaDiskCache'
import { ensureHarkAutoProxy, noteHarkNetworkFailure, noteHarkNetworkSuccess, withHarkEgressRetry } from './harkProxyAuto'
import {
  parseHarkActiveActivity,
  parseHarkNarration,
  readHarkActiveWork,
  readHarkNarrationState,
  type HarkActiveWork,
  type HarkNarrationState
} from '@shared/harkActivity'
import { applyNarrationToTools, readNarrationLine } from '@shared/harkSubagents'

export const HARK_ORIGIN = 'https://app.hark.com'
export const HARK_API_BASE = `${HARK_ORIGIN}/api`
export const HARK_LOGIN_URL = `${HARK_ORIGIN}/login`
export const HARK_CLIENT_VERSION = '0.1.21'
export const HARK_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Hark/0.1.21 Chrome/134.0.6998.88 Electron/35.1.2 Safari/537.36'

const HARK_CLOUDFLARE_403_MESSAGE =
  'Hark 403：当前代理出口被 Cloudflare 拦截，账号本身未必有问题，请更换能访问 app.hark.com 的代理'

/**
 * True when a non-2xx body is a Cloudflare challenge/block page rather than a
 * Hark JSON error. cf_clearance cookies are bound to IP + UA, so a 403 here
 * usually means the account's proxy exit is challenged (the account itself may
 * still be fine — its session endpoint works from another exit).
 */
export function isHarkCloudflareBlockPage(text: string): boolean {
  if (!text) return false
  return /(?:just a moment|attention required|cf-chl|cloudflare|enable javascript and cookies)/i.test(text)
}

export class HarkApiError extends Error {
  readonly status: number
  readonly body: unknown
  readonly code?: string

  constructor(status: number, bodyText: string, options?: { code?: string; message?: string }) {
    let parsed: unknown = bodyText
    try {
      parsed = JSON.parse(bodyText)
    } catch {
      /* keep text */
    }
    const message =
      typeof parsed === 'object' &&
      parsed &&
      typeof (parsed as { message?: unknown }).message === 'string'
        ? (parsed as { message: string }).message
        : typeof parsed === 'object' &&
            parsed &&
            typeof (parsed as { error?: unknown }).error === 'string'
          ? (parsed as { error: string }).error
          : `Hark API error ${status}`
    super(options?.message ?? message)
    this.name = 'HarkApiError'
    this.status = status
    this.body = parsed
    this.code = options?.code
  }
}

export type HarkSessionUser = {
  id?: string
  email?: string | null
  name?: string | null
  image?: string | null
}

export type HarkAuthSession = {
  user?: HarkSessionUser | null
  session?: { id?: string; token?: string; expiresAt?: string } | null
} | null

function localeHeader(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || 'en'
  } catch {
    return 'en'
  }
}

export function timezoneName(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

export function sessionForAccount(accountId: string): Session {
  return electronSession.fromPartition(partitionForAccount(accountId))
}

/**
 * Resolve the account's Electron session ONLY after enforcing per-account proxy
 * rules (fails closed with `ProxyConfigUnreadableError` + blackhole proxy if
 * `safeStorage` cannot decrypt a configured proxy).
 */
export async function preparedSessionForAccount(accountId: string): Promise<Session> {
  await applyProxyToPartition(accountId)
  return sessionForAccount(accountId)
}

export function harkClientHeaders(extra?: Record<string, string>): Record<string, string> {
  return {
    Accept: 'application/json',
    'Accept-Language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
    Origin: HARK_ORIGIN,
    Referer: `${HARK_ORIGIN}/`,
    'User-Agent': HARK_USER_AGENT,
    'X-Hark-Locale': localeHeader(),
    'X-Hark-Timezone': timezoneName(),
    'X-Hark-Client-Version': HARK_CLIENT_VERSION,
    'Sec-Ch-Ua': '"Chromium";v="134", "Not:A-Brand";v="24"',
    'Sec-Ch-Ua-Mobile': '?0',
    'Sec-Ch-Ua-Platform': '"macOS"',
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Dest': 'empty',
    ...(extra ?? {})
  }
}

const HARK_REQUEST_TIMEOUT_MS = 30_000

async function harkFetch(
  ses: Session,
  path: string,
  init: {
    method?: string
    query?: Record<string, string | undefined>
    body?: unknown
    signal?: AbortSignal
  } = {}
): Promise<unknown> {
  const url = new URL(path.startsWith('http') ? path : `${HARK_API_BASE}${path}`)
  if (init.query) {
    for (const [key, value] of Object.entries(init.query)) {
      if (value != null && value !== '') url.searchParams.set(key, value)
    }
  }

  const headers = harkClientHeaders(
    init.body !== undefined ? { 'Content-Type': 'application/json' } : undefined
  )
  const method = init.method ?? (init.body !== undefined ? 'POST' : 'GET')
  const maxAttempts = method === 'GET' ? 3 : 2
  let lastErr: unknown

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 350 * attempt))
    }
    // Every attempt gets its own deadline; a stalled request used to leave
    // the bubble on "Sending" and the account `pending` until restart.
    const deadline = AbortSignal.timeout(HARK_REQUEST_TIMEOUT_MS)
    const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline
    try {
      const response = await ses.fetch(url.toString(), {
        method,
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal
      })

      const text = await response.text()
      if (!response.ok) {
        const err =
          response.status === 403 && isHarkCloudflareBlockPage(text)
            ? new HarkApiError(403, text, {
                code: 'hark_cloudflare_403',
                message: HARK_CLOUDFLARE_403_MESSAGE
              })
            : new HarkApiError(response.status, text || response.statusText)
        if (
          (response.status === 429 ||
            response.status === 502 ||
            response.status === 503 ||
            response.status === 504) &&
          attempt + 1 < maxAttempts
        ) {
          lastErr = err
          continue
        }
        throw err
      }
      if (!text) return null
      try {
        return JSON.parse(text) as unknown
      } catch {
        return text
      }
    } catch (err) {
      lastErr = err
      if (init.signal?.aborted || err instanceof HarkApiError) throw err
      // A write that timed out may already have landed: don't send it twice.
      if (deadline.aborted && method !== 'GET') throw new Error(`Hark ${method} ${url.pathname} timed out`)
      if (attempt + 1 >= maxAttempts) throw err
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Hark request failed')
}

export async function callHarkApi(
  accountId: string,
  opts: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
    path: string
    query?: Record<string, string | undefined>
    body?: unknown
  }
): Promise<unknown> {
  const cleanPath = opts.path.startsWith('/') ? opts.path : `/${opts.path}`
  const ses = await preparedSessionForAccount(accountId)
  const run = () =>
    harkFetch(ses, cleanPath, {
      method: opts.method,
      query: opts.query,
      body: opts.body
    })
  // Reads (quota /billing/summary, ...) may swap a failing exit and retry; writes never repeat.
  const isRead = (opts.method ?? (opts.body !== undefined ? 'POST' : 'GET')) === 'GET'
  return isRead ? withHarkEgressRetry(accountId, 'GET ' + cleanPath.split('?')[0], run) : run()
}

export async function getAuthSession(accountId: string): Promise<HarkAuthSession> {
  const ses = await preparedSessionForAccount(accountId)
  const data = await harkFetch(ses, '/auth/get-session')
  if (data == null) return null
  if (typeof data !== 'object') return null
  return data as HarkAuthSession
}

export function extractHandle(session: HarkAuthSession): {
  handle?: string
  displayName?: string
  userId?: string
} {
  const user = session && typeof session === 'object' ? session.user : null
  if (!user || typeof user !== 'object') return {}
  const email = typeof user.email === 'string' ? user.email : undefined
  const name = typeof user.name === 'string' ? user.name : undefined
  const userId = typeof user.id === 'string' ? user.id : undefined
  return { handle: email ?? name, displayName: name ?? email, userId }
}

/** Cookie names that indicate a signed-in Hark better-auth session. */
export function looksLikeSessionCookie(name: string): boolean {
  if (name === '__Secure-hark.state' || name === '__Secure-hark.region_flow') return false
  if (name.startsWith('__Secure-hark.')) return true
  if (/^better-auth\.session/i.test(name)) return true
  if (/hark.*session/i.test(name) && !/state|region/i.test(name)) return true
  return false
}

export async function listSessionCookieNames(accountId: string): Promise<string[]> {
  const ses = sessionForAccount(accountId)
  const cookies = await ses.cookies.get({})
  const names = new Set<string>()
  for (const c of cookies) {
    if (looksLikeSessionCookie(c.name)) names.add(c.name)
  }
  return [...names]
}

/**
 * Import Hark session cookies from a standard Cookie header string,
 * JSON cookie array, or raw `__Secure-hark.session_token` value.
 */
export async function importHarkCredentials(accountId: string, rawInput: string): Promise<boolean> {
  const trimmed = rawInput.trim().replace(/^Cookie:\s*/i, '')
  if (!trimmed) return false
  const ses = await preparedSessionForAccount(accountId)
  const exp = Math.floor(Date.now() / 1000) + 86400 * 30
  const pairs: Array<{ name: string; value: string; domain?: string; path?: string }> = []

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      const list = Array.isArray(parsed) ? parsed : [parsed]
      for (const item of list) {
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        if (typeof rec.name === 'string' && typeof rec.value === 'string') {
          pairs.push({
            name: rec.name,
            value: rec.value,
            domain: typeof rec.domain === 'string' ? rec.domain : 'app.hark.com',
            path: typeof rec.path === 'string' ? rec.path : '/'
          })
        } else if (typeof rec.token === 'string' && rec.token.trim()) {
          pairs.push({ name: '__Secure-hark.session_token', value: rec.token.trim() })
          pairs.push({ name: '__Secure-better-auth.session_token', value: rec.token.trim() })
        }
      }
    } catch {
      /* fall through to key=value parsing */
    }
  }

  if (pairs.length === 0) {
    if (trimmed.includes('=')) {
      for (const segment of trimmed.split(/[;\n]+/)) {
        const idx = segment.indexOf('=')
        if (idx <= 0) continue
        const name = segment.slice(0, idx).trim()
        const value = segment.slice(idx + 1).trim()
        if (name && value) pairs.push({ name, value })
      }
    } else {
      pairs.push({ name: '__Secure-hark.session_token', value: trimmed })
      pairs.push({ name: '__Secure-better-auth.session_token', value: trimmed })
    }
  }

  if (pairs.length === 0) return false
  for (const c of pairs) {
    try {
      await ses.cookies.set({
        url: HARK_ORIGIN + (c.path?.startsWith('/') ? c.path : '/'),
        domain: c.domain || 'app.hark.com',
        name: c.name,
        value: c.value,
        path: c.path || '/',
        secure: true,
        httpOnly: true,
        expirationDate: exp
      })
    } catch {
      /* ignore individual cookie errors */
    }
  }
  await ses.cookies.flushStore().catch(() => undefined)
  return true
}

export async function clearHarkAccount(accountId: string): Promise<void> {
  cancelHarkWatch(accountId)
  const ses = sessionForAccount(accountId)
  await ses
    .clearStorageData({
      storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage']
    })
    .catch(() => undefined)
  await ses.cookies.flushStore().catch(() => undefined)
}

/**
 * Fetch the full conversation transcript via `/api/sync/poll?first=1`
 * (since `/conversations/main` only returns `{ conversationId }` metadata).
 */
export async function fetchConversationSnapshotSummary(
  accountId: string,
  conversationId: string
): Promise<HarkConversationSnapshotSummary> {
  const ses = await preparedSessionForAccount(accountId)
  const managerId = randomUUID()
  const syncState = new HarkConversationSyncState()
  let loaded = false
  let older: HarkHistoryEdge = { cursor: null, hasMore: false }
  try {
    // This used to swallow every failure silently ("messages won't load"); a
    // failing exit now gets swapped and the snapshot read retried once.
    const pollRes = (await withHarkEgressRetry(accountId, 'messages', () =>
      harkFetch(ses, '/sync/poll', {
        method: 'GET',
        query: {
          conversationId,
          v: '2',
          manager: managerId,
          mode: 'in_tab',
          dial: 'initial',
          first: '1'
        }
      })
    )) as { frames?: string[] } | null
    if (pollRes && Array.isArray(pollRes.frames)) {
      loaded = true
      for (const frame of pollRes.frames) {
        syncState.applyFrame(frame)
        older = snapshotHistoryEdge(frame) ?? older
      }
    }
  } catch {
    /* ignore */
  }
  return {
    conversationId,
    loaded,
    older,
    messages: syncState.orderedMessages(),
    panels: syncState.extractPanels(),
    asks: syncState.extractAsks(),
    artifacts: syncState.extractArtifacts(),
    activeActivity: syncState.activeActivity,
    narration: syncState.narration,
    working: syncState.isWorking()
  }
}

/**
 * One page of older messages via `/api/messages/history` (the web app's
 * "load older" call): `before` is the oldest message the caller already has.
 */
export async function fetchConversationHistory(
  accountId: string,
  conversationId: string,
  before: HarkHistoryCursor
): Promise<{ messages: HarkChatMessage[]; older: HarkHistoryEdge }> {
  const ses = await preparedSessionForAccount(accountId)
  const page = await withHarkEgressRetry(accountId, 'history', () =>
    harkFetch(ses, '/messages/history', {
      method: 'GET',
      query: { conversationId, v: '2', before: before.id, beforeCreatedAt: before.createdAt }
    })
  )
  return historyPage(page)
}

/** One `/messages/history` response -> ordered messages + the next older edge. */
export function historyPage(raw: unknown): { messages: HarkChatMessage[]; older: HarkHistoryEdge } {
  const page = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  let messages: HarkChatMessage[]
  if (page['shape'] === 'records') {
    const state = new HarkConversationSyncState()
    state.applyFrame(JSON.stringify({ type: 'snapshot', shape: 'records', data: { log: page['log'], messages: page['messages'] } }))
    messages = state.orderedMessages()
  } else {
    messages = extractMessages(page)
  }
  const older = edgeOf(page['older'], page)
  return { messages, older: { cursor: older.cursor, hasMore: older.hasMore && older.cursor !== null } }
}

export async function fetchConversationSnapshotMessages(
  accountId: string,
  conversationId: string
): Promise<HarkChatMessage[]> {
  const snap = await fetchConversationSnapshotSummary(accountId, conversationId)
  return snap.messages
}

export async function getProfile(accountId: string): Promise<unknown> {
  return harkFetch(await preparedSessionForAccount(accountId), '/profile')
}

export async function listConversations(accountId: string): Promise<unknown> {
  const ses = await preparedSessionForAccount(accountId)
  return withHarkEgressRetry(accountId, 'conversations', () => harkFetch(ses, '/conversations'))
}

export async function getMainConversation(
  accountId: string,
  timezone = timezoneName()
): Promise<unknown> {
  const ses = await preparedSessionForAccount(accountId)
  return withHarkEgressRetry(accountId, 'main conversation', () =>
    harkFetch(ses, '/conversations/main', { query: { timezone } })
  )
}

export async function getConversationStatuses(accountId: string): Promise<unknown> {
  return harkFetch(await preparedSessionForAccount(accountId), '/conversations/status')
}

export interface HarkUploadedAttachment {
  attachment_id: string
  name: string
  media_type: string
  size: number
  path: string
  s3_key: string
  kind: 'file'
  text?: string
}

/**
 * 3-step file upload from `DD3Rh-3z.js`:
 * 1. `POST /api/files/upload/${conversationId}/presign` `{ filename, content_type, size }`
 * 2. `PUT <upload_url>` raw bytes
 * 3. `POST /api/files/${conversationId}/${attachment_id}/finalize` `{ s3_key, path }`
 */
export async function uploadHarkAttachment(
  accountId: string,
  conversationId: string,
  file: { name: string; mimeType: string; dataBase64: string }
): Promise<HarkUploadedAttachment> {
  const ses = await preparedSessionForAccount(accountId)
  const bytes = Buffer.from(file.dataBase64, 'base64')
  const contentType = file.mimeType || 'application/octet-stream'

  const presign = (await harkFetch(ses, `/files/upload/${encodeURIComponent(conversationId)}/presign`, {
    method: 'POST',
    body: {
      filename: file.name,
      content_type: contentType,
      size: bytes.byteLength
    }
  })) as Record<string, unknown>

  const uploadUrl = String(presign?.['upload_url'] ?? '')
  const attachmentId = String(presign?.['attachment_id'] ?? '')
  const s3Key = String(presign?.['s3_key'] ?? '')
  const path = String(presign?.['path'] ?? file.name)
  if (!uploadUrl || !attachmentId || !s3Key) {
    throw new Error('Hark presign returned incomplete metadata')
  }

  const putRes = await ses.fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': String(presign?.['content_type'] ?? contentType) },
    body: new Uint8Array(bytes)
  })
  if (!putRes.ok) {
    throw new Error(`Hark S3 upload failed (${putRes.status})`)
  }

  const finalized = (await harkFetch(
    ses,
    `/files/${encodeURIComponent(conversationId)}/${encodeURIComponent(attachmentId)}/finalize`,
    {
      method: 'POST',
      body: { s3_key: s3Key, path }
    }
  )) as Record<string, unknown>

  const finalPath = String(finalized?.['path'] ?? path)
  return {
    attachment_id: String(finalized?.['attachment_id'] ?? attachmentId),
    name: String(finalized?.['name'] ?? file.name),
    media_type: String(finalized?.['media_type'] ?? contentType),
    size: Number(finalized?.['size'] ?? bytes.byteLength),
    path: finalPath,
    s3_key: String(finalized?.['s3_key'] ?? s3Key),
    kind: 'file',
    text: `Path: ${finalPath}`
  }
}

export function extractPresignedUrl(presigned: unknown, key: string): string {
  if (!presigned || typeof presigned !== 'object') return ''
  const rec = presigned as Record<string, unknown>
  for (const direct of ['url', 'download_url', 'downloadUrl', 'signedUrl', 'signed_url']) {
    if (typeof rec[direct] === 'string' && /^https?:\/\//i.test(rec[direct] as string)) {
      return rec[direct] as string
    }
  }
  const container = (rec['urls'] ?? rec['data'] ?? rec) as unknown
  if (Array.isArray(container)) {
    const first = container.find((u) => typeof u === 'string' && /^https?:\/\//i.test(u))
    if (typeof first === 'string') return first
  } else if (container && typeof container === 'object') {
    const map = container as Record<string, unknown>
    if (typeof map[key] === 'string' && /^https?:\/\//i.test(map[key] as string)) {
      return map[key] as string
    }
    // A map keyed by other objects is not an answer for this key; only a lone URL is.
    const urls = Object.values(map).filter((v): v is string => typeof v === 'string' && /^https?:\/\//i.test(v))
    if (urls.length === 1) return urls[0]!
  }
  return ''
}

async function downloadHarkArtifactUncached(
  accountId: string,
  opts: { url?: string; fileId?: string; name?: string }
): Promise<{
  dataBase64: string
  mimeType: string
  filename: string
  text?: string
}> {
  const ses = await preparedSessionForAccount(accountId)
  const reference = opts.url?.trim() || opts.fileId?.replace(/^(harkatt|harkfile):\/\//i, '').trim() || ''
  let targetUrl = reference.startsWith('/') ? new URL(reference, HARK_ORIGIN).toString() : reference
  if (!/^https?:\/\//i.test(targetUrl)) targetUrl = ''

  if (!targetUrl && opts.fileId) {
    const key = opts.fileId.replace(/^(harkatt|harkfile):\/\//i, '').trim()
    if (!/^https?:\/\//i.test(key)) {
      for (const endpoint of ['/images/presign', '/files/presign']) {
        if (targetUrl) break
        try {
          const presigned = await harkFetch(ses, endpoint, {
            method: 'POST',
            body: { keys: [key] }
          })
          const resolved = extractPresignedUrl(presigned, key)
          if (resolved) targetUrl = resolved
        } catch {
          /* try next presign endpoint */
        }
      }
      if (!targetUrl) {
        try {
          const presigned = await harkFetch(ses, '/files/download', {
            method: 'GET',
            query: { key }
          })
          const resolved = extractPresignedUrl(presigned, key)
          if (resolved) targetUrl = resolved
        } catch {
          /* fall through */
        }
      }
    }
  }

  if (!targetUrl) {
    throw new Error('Hark artifact URL or S3 key could not be resolved')
  }

  const res = await ses.fetch(targetUrl)
  if (!res.ok) {
    throw new Error(`Hark artifact download failed (${res.status})`)
  }
  const ab = await res.arrayBuffer()
  const buf = Buffer.from(ab)
  const filename = opts.name || targetUrl.split('?')[0]?.split('/').pop() || 'artifact'
  const contentType = inferMediaMime({
    headerMime: res.headers.get('content-type') ?? undefined,
    nameOrPath: filename,
    bytes: buf
  })
  const isText = /^(text\/|application\/(json|javascript|xml|x-yaml|csv|sql))/i.test(contentType) ||
    /\.(md|markdown|txt|json|csv|html|htm|py|ts|tsx|js|sh|yaml|yml|sql)$/i.test(filename)

  return {
    dataBase64: buf.toString('base64'),
    mimeType: contentType,
    filename,
    ...(isText ? { text: buf.toString('utf8') } : {})
  }
}

// Query parameters that only sign a link (S3 / R2 / GCS / CloudFront); they rotate while the object stays the same.
const SIGNING_PARAM = /^(x-amz-.*|x-goog-.*|signature|expires|awsaccesskeyid|key-pair-id|policy)$/i

/**
 * Disk-cache key for an artifact. Signing parameters are dropped so a rotated
 * signed link hits the cache, but every other query parameter is kept: Hark's
 * own download URLs identify the file in the query (`/api/files/download?key=`),
 * and dropping it made every artifact share one cache entry.
 */
export function artifactCacheKey(accountId: string, opts: { url?: string; fileId?: string; name?: string }): string {
  const raw = (opts.url || opts.fileId || '').trim()
  let reference = raw.replace(/^(harkatt|harkfile):\/\//i, '')
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw)
      for (const name of [...url.searchParams.keys()]) if (SIGNING_PARAM.test(name)) url.searchParams.delete(name)
      url.searchParams.sort()
      url.hash = ''
      reference = url.toString()
    } catch {
      /* keep the original reference */
    }
  }
  return [accountId, reference, opts.name || ''].join('|')
}

export async function downloadHarkArtifact(
  accountId: string,
  opts: { url?: string; fileId?: string; name?: string }
): Promise<{
  dataBase64: string
  mimeType: string
  filename: string
  text?: string
}> {
  return getOrLoadCachedMedia('hark-artifact', artifactCacheKey(accountId, opts), () =>
    downloadHarkArtifactUncached(accountId, opts)
  )
}

/**
 * Exact `wl.messages.sendMessage.mutate` payload from `DD3Rh-3z.js` (@97725):
 * `POST /api/messages/send?cid=<conversationId>`
 * `{ timezone, conversationId, message, idempotencyKey, responseMessageId, attachments? }`
 */
export async function sendMessage(
  accountId: string,
  conversationId: string,
  text: string,
  timezone = timezoneName(),
  attachments?: HarkUploadedAttachment[]
): Promise<{
  result: unknown
  idempotencyKey: string
  responseMessageId: string
}> {
  const ses = await preparedSessionForAccount(accountId)
  const idempotencyKey = randomUUID()
  const responseMessageId = randomUUID()
  const body: Record<string, unknown> = {
    timezone,
    conversationId,
    message: text,
    idempotencyKey,
    responseMessageId,
    ...(attachments && attachments.length > 0 ? { attachments } : {})
  }
  const result = await harkFetch(ses, '/messages/send', {
    method: 'POST',
    query: { cid: conversationId },
    body
  })
  return { result, idempotencyKey, responseMessageId }
}

export type HarkChatMessage = {
  id: string
  role: string
  content: string
  isStreaming?: boolean
  jobStatus?: string
  error?: string
  thought?: string
  narration?: string
  /** Last narration line kept after the message settles, so each subagent chip keeps its progress. */
  lastNarration?: string
  createdAt?: string | number | null
  toolCalls?: Array<{
    dispatchId: string
    name: string
    status: string
    url?: string
    screenshotKey?: string
    screenshotUrl?: string
    command?: string
    result?: string
    /** Live progress text for this specific tool call (subagent narration). */
    detail?: string
    /** Subagent handle when Hark marks this as child-agent work. */
    handle?: string
    parentDispatchId?: string
    isChildAgent?: boolean
    /** Hark's active_work entry for this dispatch, when the task is in flight. */
    work?: HarkActiveWork
    /** Recent specific steps of this subagent, oldest first. */
    steps?: string[]
    /** Time of the last progress line, epoch ms. */
    stepAt?: number
  }>
  actions?: Array<{
    kind: string
    connector?: string
    label: string
    scopes?: string
  }>
  artifacts?: Array<{
    name?: string
    path: string
    s3Key?: string
    downloadUrl?: string
    mimeType?: string
    sizeBytes?: number
  }>
}

type HarkToolCall = NonNullable<HarkChatMessage['toolCalls']>[number]

export interface HarkActivityPanel {
  dispatchId: string
  kind: string
  status: string
  title?: string
  url?: string
  liveViewUrl?: string
  screenshotKey?: string
  screenshotUrl?: string
  command?: string
}

export interface HarkPendingAsk {
  id: string
  dispatchId?: string
  requestId?: string
  displayHint?: string
  prompt?: string
  domain?: string
  status: string
  raw: Record<string, unknown>
}

export interface HarkConversationSnapshotSummary {
  conversationId: string
  /** False when the initial sync poll failed (do not treat as an empty chat). */
  loaded: boolean
  /** Hark's own "older history" edge of the initial snapshot window. */
  older?: HarkHistoryEdge
  messages: HarkChatMessage[]
  panels: HarkActivityPanel[]
  asks: HarkPendingAsk[]
  artifacts: Array<{
    name: string
    path: string
    s3Key?: string
    downloadUrl?: string
    mimeType?: string
    sizeBytes?: number
  }>
  activeActivity?: string | null
  narration?: string | null
  /** True while this conversation still has a turn in flight. */
  working?: boolean
}

const TERMINAL_WORK_STATE = /^(completed|failed|cancelled|done|interrupted|expired)$/i

/** Pull the live progress line Hark attaches to one tool dispatch. */
function readHarkToolDetail(raw: Record<string, unknown>): string | undefined {
  const progress = (raw['progress'] ?? {}) as Record<string, unknown>
  const metadata = (progress['metadata'] ?? {}) as Record<string, unknown>
  const candidates = [
    progress['text'],
    progress['message'],
    progress['label'],
    progress['title'],
    metadata['text'],
    metadata['message'],
    metadata['label'],
    metadata['title'],
    raw['streamingText'],
    raw['detail']
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim().slice(0, 300)
  }
  return undefined
}

function readHarkToolHandle(raw: Record<string, unknown>): string | undefined {
  const input = (raw['input'] ?? {}) as Record<string, unknown>
  const candidates = [raw['handle'], input['handle'], input['name'], input['description']]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim().slice(0, 160)
  }
  return undefined
}

/**
 * Real-time conversation state reducer (`worker-Ce4znvdx.js`).
 * Consumes `snapshot` and `patches` (`entry_add` / `message_add`, `message_update`,
 * `tool_add`, `tool_update`, `narration_update`, `active_activity_set`).
 */
export class HarkConversationSyncState {
  readonly messages = new Map<string, HarkChatMessage>()
  readonly windows = new Map<string, Record<string, unknown>>()
  readonly asks = new Map<string, Record<string, unknown>>()
  readonly order: string[] = []
  activeActivity: string | null = null
  narration: string | null = null
  /** Assistant message the latest narration belongs to. */
  narrationMessageId: string | null = null
  /** Hark's own "still working" flag on the narration object. */
  narrationWorking: boolean | null = null
  /** Bumped on every accepted patch so live watchers can publish message changes. */
  revision = 0
  /** Message touched by the latest patch, used for incremental transcript updates. */
  touchedMessageId: string | null = null
  /** All messages changed by one frame (Hark can batch several patches). */
  readonly changedMessageIds = new Set<string>()
  /** Number of tool work items in the snapshot / active_work_set patch. */
  activeWorkCount = 0
  /** Whole Hark active_work list, keyed later onto matching tool chips. */
  activeWork: HarkActiveWork[] = []
  /** Last request state reported by request_update (open/completed/...). */
  requestState: string | null = null

  /** Attach Hark's active_work state to the tool chip that owns each dispatch. */
  private applyActiveWorkToTools(): boolean {
    const byDispatch = new Map(this.activeWork.map((work) => [work.dispatchId, work]))
    let changed = false
    for (const [id, message] of this.messages) {
      if (!message.toolCalls?.length) continue
      let messageChanged = false
      const tools = message.toolCalls.map((tool) => {
        const work = byDispatch.get(tool.dispatchId)
        if (work) {
          if (JSON.stringify(tool.work) !== JSON.stringify(work)) {
            messageChanged = true
            return { ...tool, work }
          }
          return tool
        }
        if (tool.work) {
          messageChanged = true
          const { work: _removed, ...rest } = tool
          return rest
        }
        return tool
      })
      if (messageChanged) {
        this.messages.set(id, { ...message, toolCalls: tools })
        this.changedMessageIds.add(id)
        changed = true
      }
    }
    return changed
  }

  /** Bind one narration line to the subagent chip that produced it, so every chip keeps its own progress. */
  private applyNarration(messageId: string, narration: HarkNarrationState | null): void {
    const msg = this.messages.get(messageId)
    if (!msg?.toolCalls?.length || !narration?.text) return
    const line = readNarrationLine(narration.text, narration.handle, narration.generic, narration.at)
    const tools = applyNarrationToTools(msg.toolCalls, line)
    if (tools) this.messages.set(messageId, { ...msg, toolCalls: tools })
  }

  /** Per-dispatch progress, kept across a reconnect snapshot that only carries the latest line. */
  private toolProgress(): Map<string, Pick<HarkToolCall, 'detail' | 'handle' | 'steps' | 'stepAt'>> {
    const out = new Map<string, Pick<HarkToolCall, 'detail' | 'handle' | 'steps' | 'stepAt'>>()
    for (const message of this.messages.values()) {
      for (const tool of message.toolCalls ?? []) {
        if (tool.detail || tool.handle || tool.steps) {
          out.set(tool.dispatchId, { detail: tool.detail, handle: tool.handle, steps: tool.steps, stepAt: tool.stepAt })
        }
      }
    }
    return out
  }

  private restoreToolProgress(prior: ReturnType<HarkConversationSyncState['toolProgress']>): void {
    if (prior.size === 0) return
    for (const [id, message] of this.messages) {
      if (!message.toolCalls?.some((tool) => prior.has(tool.dispatchId))) continue
      const tools = message.toolCalls.map((tool) => {
        const kept = prior.get(tool.dispatchId)
        if (!kept) return tool
        return {
          ...tool,
          ...(!tool.detail && kept.detail ? { detail: kept.detail } : {}),
          ...(!tool.handle && kept.handle ? { handle: kept.handle } : {}),
          ...(!tool.steps && kept.steps ? { steps: kept.steps } : {}),
          ...(tool.stepAt === undefined && kept.stepAt !== undefined ? { stepAt: kept.stepAt } : {})
        }
      })
      this.messages.set(id, { ...message, toolCalls: tools })
    }
  }

  /** Current displayable activity, preferring root narration over tool labels. */
  activityText(): string | null {
    const messageNarration = [...this.messages.values()]
      .reverse()
      .map((message) => message.narration?.trim())
      .find((text): text is string => Boolean(text))
    return this.narration?.trim() || messageNarration || this.activeActivity?.trim() || null
  }

  /** True while this conversation still has work in flight. */
  isWorking(): boolean {
    if (this.requestState && TERMINAL_WORK_STATE.test(this.requestState)) return false
    if (this.activeWorkCount > 0) return true
    if (this.narrationWorking === true) return true
    for (const message of this.messages.values()) {
      if (message.isStreaming === true) {
        if (
          message.jobStatus &&
          /^(completed|cancelled|failed|interrupted|cost_capped)$/i.test(message.jobStatus)
        ) {
          continue
        }
        return true
      }
      if (
        message.jobStatus &&
        /^(working|running|pending|started|in_progress)$/i.test(message.jobStatus)
      ) {
        return true
      }
    }
    return false
  }

  applyFrame(rawFrame: string): boolean {
    this.changedMessageIds.clear()
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(rawFrame) as Record<string, unknown>
    } catch {
      return false
    }
    const type = parsed['type']
    if (type !== 'snapshot' && type !== 'patches') return false

    if (type === 'snapshot') {
      const data = (parsed['data'] ?? {}) as Record<string, unknown>
      const priorProgress = this.toolProgress()
      this.messages.clear()
      this.windows.clear()
      this.asks.clear()
      this.order.length = 0
      this.activeActivity = parseHarkActiveActivity(data['activeActivity'])
      const snapshotNarration = readHarkNarrationState(data['narration'])
      this.narration = snapshotNarration?.text ?? null
      this.narrationMessageId = snapshotNarration?.messageId ?? null
      this.narrationWorking = snapshotNarration?.working ?? null
      this.activeWork = readHarkActiveWork(data['activeWork']).filter(
        (work) => !work.state || !TERMINAL_WORK_STATE.test(work.state)
      )
      this.activeWorkCount = this.activeWork.length
      this.requestState = null
      this.touchedMessageId = null

      if (data['windows'] && typeof data['windows'] === 'object') {
        for (const [wid, wval] of Object.entries(data['windows'] as Record<string, unknown>)) {
          if (wval && typeof wval === 'object') {
            this.windows.set(wid, wval as Record<string, unknown>)
          }
        }
      }
      if (data['asks'] && typeof data['asks'] === 'object') {
        for (const [aid, aval] of Object.entries(data['asks'] as Record<string, unknown>)) {
          if (aval && typeof aval === 'object') {
            this.asks.set(aid, aval as Record<string, unknown>)
          }
        }
      }

      if (parsed['shape'] === 'records' && data['messages'] && typeof data['messages'] === 'object' && !Array.isArray(data['messages'])) {
        const msgMap = data['messages'] as Record<string, Record<string, unknown>>
        const log = Array.isArray(data['log']) ? (data['log'] as Array<Record<string, unknown>>) : []
        for (const entry of log) {
          const id = String(entry['id'] ?? '')
          if (!id) continue
          const m = msgMap[id]
          if (m) {
            this.messages.set(id, normalizeSyncMessage(id, m))
            this.order.push(id)
          }
        }
        for (const [id, m] of Object.entries(msgMap)) {
          if (!this.messages.has(id)) {
            this.messages.set(id, normalizeSyncMessage(id, m))
            this.order.push(id)
          }
        }
      } else {
        const list = extractMessages(data)
        for (const m of list) {
          this.messages.set(m.id, m)
          this.order.push(m.id)
        }
      }
      this.restoreToolProgress(priorProgress)
      for (const message of [...this.messages.values()]) {
        if (message.narration && message.id !== snapshotNarration?.messageId) {
          this.applyNarration(message.id, readHarkNarrationState(message.narration))
        }
      }
      const narratedMessage = snapshotNarration?.messageId ? this.messages.get(snapshotNarration.messageId) : undefined
      if (narratedMessage && snapshotNarration?.text) {
        this.messages.set(narratedMessage.id, {
          ...narratedMessage,
          narration: snapshotNarration.text,
          lastNarration: snapshotNarration.text
        })
        this.applyNarration(narratedMessage.id, snapshotNarration)
      }
      this.applyActiveWorkToTools()
      // A snapshot replaces the transcript (initial watch or reconnect). Send
      // every message to the live watcher so the open chat catches up even if
      // SSE dropped frames.
      for (const id of this.order) this.changedMessageIds.add(id)
      this.revision += 1
      return true
    }

    // type === 'patches'
    const patches = Array.isArray(parsed['data']) ? (parsed['data'] as Array<Record<string, unknown>>) : []
    let changed = false
    for (const p of patches) {
      const op = String(p['op'] ?? '')
      if (op === 'entry_add' || op === 'message_add') {
        const entryKind = String(p['entry'] ?? 'message')
        const id = String(p['id'] ?? p['messageId'] ?? '')
        const val = (p['value'] ?? {}) as Record<string, unknown>
        if (!id) continue
        if (entryKind === 'window') {
          this.windows.set(id, val)
          changed = true
          continue
        }
        if (entryKind === 'ask') {
          this.asks.set(id, val)
          changed = true
          continue
        }
        this.messages.set(id, normalizeSyncMessage(id, val))
        if (!this.order.includes(id)) this.order.push(id)
        this.touchedMessageId = id
        this.changedMessageIds.add(id)
        changed = true
      } else if (op === 'window_update') {
        const id = String(p['id'] ?? '')
        const fields = (p['fields'] ?? {}) as Record<string, unknown>
        const prev = this.windows.get(id) ?? {}
        if (id) {
          this.windows.set(id, { ...prev, ...fields })
          changed = true
        }
      } else if (op === 'ask_update') {
        const id = String(p['id'] ?? '')
        const fields = (p['fields'] ?? {}) as Record<string, unknown>
        const prev = this.asks.get(id) ?? {}
        if (id) {
          this.asks.set(id, { ...prev, ...fields })
          changed = true
        }
      } else if (op === 'panel_add' || op === 'panel_update') {
        const id = String(p['id'] ?? p['messageId'] ?? '')
        const w = this.windows.get(id)
        if (w) {
          const panels = Array.isArray(w['panels']) ? [...(w['panels'] as Record<string, unknown>[])] : []
          if (op === 'panel_add' && p['value'] && typeof p['value'] === 'object') {
            panels.push(p['value'] as Record<string, unknown>)
          } else if (op === 'panel_update') {
            const did = String(p['dispatchId'] ?? '')
            const fields = (p['fields'] ?? {}) as Record<string, unknown>
            const idx = panels.findIndex((pn) => String(pn['dispatchId'] ?? '') === did)
            if (idx >= 0) panels[idx] = { ...panels[idx]!, ...fields }
          }
          this.windows.set(id, { ...w, panels })
          changed = true
        } else {
          // Newer Hark snapshots hang the agent activity window directly off
          // the assistant message (message.agentActivityWindow). Apply the same
          // panel patches there so per-subagent rows update in place.
          const msg = this.messages.get(id)
          if (msg) {
            const tools = [...(msg.toolCalls ?? [])]
            if (op === 'panel_add' && p['value'] && typeof p['value'] === 'object') {
              const value = p['value'] as Record<string, unknown>
              const dispatchId =
                String(value['dispatchId'] ?? value['id'] ?? '') || 'panel_' + id + '_' + tools.length
              const screenshot = (value['screenshot'] ?? {}) as Record<string, unknown>
              if (!tools.some((tc) => tc.dispatchId === dispatchId)) {
                tools.push({
                  dispatchId,
                  name: String(value['kind'] ?? value['type'] ?? 'activity'),
                  status: String(value['status'] ?? 'running'),
                  url: String(value['url'] ?? value['liveViewUrl'] ?? '') || undefined,
                  screenshotKey: String(screenshot['key'] ?? value['screenshotKey'] ?? '') || undefined,
                  screenshotUrl:
                    String(screenshot['downloadUrl'] ?? value['screenshotUrl'] ?? '') || undefined,
                  command: String(value['command'] ?? '') || undefined,
                  detail: String(value['title'] ?? value['label'] ?? '') || undefined
                })
              }
            } else if (op === 'panel_update') {
              const dispatchId = String(p['dispatchId'] ?? '')
              const fields = (p['fields'] ?? {}) as Record<string, unknown>
              const screenshot = (fields['screenshot'] ?? {}) as Record<string, unknown>
              const idx = tools.findIndex((tc) => tc.dispatchId === dispatchId)
              if (idx >= 0) {
                tools[idx] = {
                  ...tools[idx]!,
                  ...(typeof fields['status'] === 'string' ? { status: fields['status'] } : {}),
                  ...(typeof fields['title'] === 'string' ? { detail: fields['title'] } : {}),
                  ...(typeof fields['url'] === 'string' ? { url: fields['url'] } : {}),
                  ...(typeof fields['command'] === 'string' ? { command: fields['command'] } : {}),
                  ...(typeof screenshot['key'] === 'string' ? { screenshotKey: screenshot['key'] } : {}),
                  ...(typeof screenshot['downloadUrl'] === 'string'
                    ? { screenshotUrl: screenshot['downloadUrl'] }
                    : {})
                }
              }
            }
            this.messages.set(id, { ...msg, toolCalls: tools })
            this.touchedMessageId = id
            this.changedMessageIds.add(id)
            changed = true
          }
        }
      } else if (op === 'message_update') {
        const id = String(p['id'] ?? p['messageId'] ?? '')
        const fields = (p['fields'] ?? {}) as Record<string, unknown>
        const existing = this.messages.get(id)
        if (existing) {
          const patched = normalizeSyncMessage(id, fields)
          const nextContent =
            (typeof fields['content'] === 'string' && fields['content']) ||
            (typeof fields['text'] === 'string' && fields['text']) ||
            (fields['presentation'] ? patched.content : undefined)
          const terminalJob =
            typeof fields['jobStatus'] === 'string' &&
            /^(completed|cancelled|failed|interrupted|cost_capped)$/i.test(fields['jobStatus'])
          const nextStreaming =
            typeof fields['isStreaming'] === 'boolean'
              ? fields['isStreaming']
              : terminalJob
                ? false
                : existing.isStreaming
          const narrationState = 'narration' in fields ? readHarkNarrationState(fields['narration']) : null
          const updated: HarkChatMessage = {
            ...existing,
            ...(nextContent !== undefined && (nextContent || !existing.content)
              ? { content: nextContent }
              : {}),
            ...(nextStreaming !== undefined ? { isStreaming: nextStreaming } : {}),
            ...(typeof fields['jobStatus'] === 'string' ? { jobStatus: fields['jobStatus'] } : {}),
            ...(typeof fields['error'] === 'string' ? { error: fields['error'] } : {}),
            ...(typeof fields['thought'] === 'string' ? { thought: fields['thought'] } : {}),
            ...(narrationState?.text
              ? { narration: narrationState.text, lastNarration: narrationState.text }
              : {}),
            ...(patched.actions?.length ? { actions: patched.actions } : {}),
            ...(patched.artifacts?.length
              ? {
                  artifacts: [
                    ...(existing.artifacts ?? []),
                    ...patched.artifacts.filter(
                      (a) => !(existing.artifacts ?? []).some((e) => (e.s3Key || e.path) === (a.s3Key || a.path))
                    )
                  ]
                }
              : {}),
            ...(patched.toolCalls?.length ? { toolCalls: patched.toolCalls } : {})
          }
          if ('narration' in fields && narrationState && !narrationState.visible) delete updated.narration
          if (nextStreaming === false) {
            delete updated.thought
            delete updated.narration
          }
          this.messages.set(id, updated)
          if (narrationState?.text) this.applyNarration(id, narrationState)
          this.touchedMessageId = id
          this.changedMessageIds.add(id)
          changed = true
        } else if (id) {
          this.messages.set(id, normalizeSyncMessage(id, fields))
          if (!this.order.includes(id)) this.order.push(id)
          this.touchedMessageId = id
          this.changedMessageIds.add(id)
          changed = true
        }
      } else if (op === 'tool_add') {
        const id = String(p['id'] ?? p['messageId'] ?? '')
        const val = (p['value'] ?? {}) as Record<string, unknown>
        const existing = this.messages.get(id)
        if (existing) {
          const dispatchId = String(val['dispatchId'] ?? val['dispatch_id'] ?? '')
          const name = String(val['toolName'] ?? val['tool_name'] ?? val['type'] ?? 'tool')
          const status = String(val['status'] ?? 'running')
          const input = (val['input'] ?? {}) as Record<string, unknown>
          const progressMeta = ((val['progress'] as Record<string, unknown> | undefined)?.['metadata'] ?? {}) as Record<string, unknown>
          const prevTools = existing.toolCalls ?? []
          const extraArts = extractHarkArtifactsFromRaw(val)
          const nextArts = mergeHarkArtifacts(existing.artifacts, extraArts)
          if (dispatchId && !prevTools.some((t) => t.dispatchId === dispatchId)) {
            this.messages.set(id, {
              ...existing,
              ...(nextArts ? { artifacts: nextArts } : {}),
              toolCalls: [
                ...prevTools,
                {
                  dispatchId,
                  name,
                  status,
                  url: String(input['url'] ?? progressMeta['url'] ?? '') || undefined,
                  screenshotKey: String(val['screenshotKey'] ?? progressMeta['screenshot_key'] ?? '') || undefined,
                  screenshotUrl: String(val['screenshotUrl'] ?? progressMeta['screenshot_url'] ?? '') || undefined,
                  command: String(input['command'] ?? progressMeta['command'] ?? '') || undefined,
                  detail: readHarkToolDetail(val),
                  handle: readHarkToolHandle(val),
                  ...(typeof val['parentDispatchId'] === 'string'
                    ? { parentDispatchId: val['parentDispatchId'] }
                    : {}),
                  ...(val['isChildAgent'] === true ? { isChildAgent: true } : {})
                }
              ]
            })
            this.touchedMessageId = id
            this.changedMessageIds.add(id)
            this.applyActiveWorkToTools()
            changed = true
          } else if (nextArts && nextArts !== existing.artifacts) {
            this.messages.set(id, { ...existing, artifacts: nextArts })
            changed = true
          }
        }
      } else if (op === 'tool_update') {
        const id = String(p['id'] ?? p['messageId'] ?? '')
        const dispatchId = String(p['dispatchId'] ?? '')
        const fields = (p['fields'] ?? {}) as Record<string, unknown>
        const existing = this.messages.get(id)
        if (existing) {
          const extraArts = extractHarkArtifactsFromRaw(fields)
          const nextArts = mergeHarkArtifacts(existing.artifacts, extraArts)
          const hasToolMatch = Boolean(existing.toolCalls?.some((tc) => tc.dispatchId === dispatchId))
          if (hasToolMatch || (nextArts && nextArts !== existing.artifacts)) {
            this.messages.set(id, {
              ...existing,
              ...(nextArts ? { artifacts: nextArts } : {}),
              ...(existing.toolCalls
                ? {
                    toolCalls: existing.toolCalls.map((tc) =>
                      tc.dispatchId === dispatchId
                        ? {
                            ...tc,
                            status: String(fields['status'] ?? tc.status),
                            screenshotKey: String(fields['screenshotKey'] ?? tc.screenshotKey ?? '') || undefined,
                            screenshotUrl: String(fields['screenshotUrl'] ?? tc.screenshotUrl ?? '') || undefined,
                            ...(readHarkToolDetail(fields) ? { detail: readHarkToolDetail(fields) } : {})
                          }
                        : tc
                    )
                  }
                : {})
            })
            this.touchedMessageId = id
            this.changedMessageIds.add(id)
            this.applyActiveWorkToTools()
            changed = true
          }
        }
      } else if (op === 'narration_update') {
        const narration = readHarkNarrationState(p['value'])
        if (narration) {
          const messageId = narration.messageId
          if (!narration.visible) {
            this.narration = null
            this.narrationWorking = narration.working ?? false
            if (messageId) {
              const msg = this.messages.get(messageId)
              if (msg?.narration) {
                const next = { ...msg }
                delete next.narration
                this.messages.set(messageId, next)
                this.touchedMessageId = messageId
                this.changedMessageIds.add(messageId)
              }
            }
          } else {
            // Status-only patches (working/live without a line) must not erase
            // the last line the user is still reading.
            if (narration.text) {
              this.narration = narration.text
              this.narrationMessageId = messageId ?? this.narrationMessageId
              // Hark tags every narration with the assistant message that owns
              // the running subagent. Persist it there so each run_subagent chip
              // keeps its own progress instead of one shared bottom line.
              if (messageId) {
                const msg = this.messages.get(messageId)
                if (msg) {
                  this.messages.set(messageId, {
                    ...msg,
                    narration: narration.text,
                    lastNarration: narration.text
                  })
                  this.applyNarration(messageId, narration)
                  this.touchedMessageId = messageId
                  this.changedMessageIds.add(messageId)
                }
              }
            } else if (messageId) {
              this.narrationMessageId = messageId
            }
            if (narration.working !== null) {
              this.narrationWorking = narration.working
              if (narration.working) this.requestState = null
            }
          }
          changed = true
        }
      } else if (op === 'active_activity_set') {
        this.activeActivity = parseHarkActiveActivity(p['value'])
        changed = true
      } else if (op === 'active_work_set') {
        this.activeWork = readHarkActiveWork(p['value']).filter(
          (work) => !work.state || !TERMINAL_WORK_STATE.test(work.state)
        )
        this.activeWorkCount = this.activeWork.length
        if (this.activeWorkCount > 0) this.requestState = null
        this.applyActiveWorkToTools()
        changed = true
      } else if (op === 'request_update') {
        const value = (p['value'] ?? {}) as Record<string, unknown>
        const state = typeof value['state'] === 'string' ? value['state'] : ''
        if (state) {
          this.requestState = state
          if (TERMINAL_WORK_STATE.test(state)) {
            this.narrationWorking = false
            this.activeWork = []
            this.activeWorkCount = 0
            this.applyActiveWorkToTools()
          }
          changed = true
        }
      }
    }
    if (changed) this.revision += 1
    return changed
  }

  orderedMessages(): HarkChatMessage[] {
    return this.order.map((id) => this.messages.get(id)!).filter(Boolean)
  }

  /** Message changed by the latest frame; used for incremental live patches. */
  touchedMessage(): HarkChatMessage | null {
    return this.touchedMessageId ? this.messages.get(this.touchedMessageId) ?? null : null
  }

  /** Every message changed by the latest frame. */
  touchedMessages(): HarkChatMessage[] {
    return [...this.changedMessageIds]
      .map((id) => this.messages.get(id))
      .filter((message): message is HarkChatMessage => Boolean(message))
  }

  extractPanels(): HarkActivityPanel[] {
    const out: HarkActivityPanel[] = []
    const pushPanel = (raw: Record<string, unknown>) => {
      const dispatchId = String(raw['dispatchId'] ?? raw['id'] ?? `panel_${out.length}`)
      if (out.some((x) => x.dispatchId === dispatchId)) return
      const screenshot = (raw['screenshot'] ?? {}) as Record<string, unknown>
      out.push({
        dispatchId,
        kind: String(raw['kind'] ?? raw['type'] ?? 'browser'),
        status: String(raw['status'] ?? 'active'),
        title: String(raw['title'] ?? raw['label'] ?? raw['objective'] ?? '') || undefined,
        url: String(raw['url'] ?? '') || undefined,
        liveViewUrl: String(raw['liveViewUrl'] ?? '') || undefined,
        screenshotKey: String(screenshot['key'] ?? raw['screenshotKey'] ?? '') || undefined,
        screenshotUrl: String(screenshot['downloadUrl'] ?? raw['previewUrl'] ?? '') || undefined,
        command: String(raw['command'] ?? '') || undefined
      })
    }
    for (const w of this.windows.values()) {
      const panels = Array.isArray(w['panels']) ? (w['panels'] as Record<string, unknown>[]) : []
      for (const p of panels) if (p && typeof p === 'object') pushPanel(p)
    }
    for (const m of this.messages.values()) {
      for (const tc of m.toolCalls ?? []) {
        if (tc.screenshotKey || tc.screenshotUrl || tc.url || tc.command || /browser|computer|shell|coding/i.test(tc.name)) {
          out.push({
            dispatchId: tc.dispatchId,
            kind: tc.name,
            status: tc.status,
            url: tc.url,
            screenshotKey: tc.screenshotKey,
            screenshotUrl: tc.screenshotUrl,
            command: tc.command
          })
        }
      }
    }
    return out
  }

  extractAsks(): HarkPendingAsk[] {
    const out: HarkPendingAsk[] = []
    for (const [id, raw] of this.asks.entries()) {
      const req = (raw['request'] ?? raw['userInputRequest'] ?? raw) as Record<string, unknown>
      const status = String(raw['status'] ?? 'pending')
      out.push({
        id,
        dispatchId: String(raw['dispatchId'] ?? '') || undefined,
        requestId: String(req['requestId'] ?? id) || undefined,
        displayHint: String(req['displayHint'] ?? '') || undefined,
        prompt: String(req['prompt'] ?? req['title'] ?? req['message'] ?? '') || undefined,
        domain: String(req['domain'] ?? '') || undefined,
        status,
        raw
      })
    }
    return out
  }

  extractArtifacts(): HarkConversationSnapshotSummary['artifacts'] {
    const out: HarkConversationSnapshotSummary['artifacts'] = []
    const seen = new Set<string>()
    for (const m of this.messages.values()) {
      for (const a of m.artifacts ?? []) {
        const key = a.s3Key || a.path
        if (!key || seen.has(key)) continue
        seen.add(key)
        out.push({
          name: a.name || a.path.split('/').pop() || a.path,
          path: a.path,
          s3Key: a.s3Key,
          downloadUrl: a.downloadUrl,
          mimeType: a.mimeType,
          sizeBytes: a.sizeBytes
        })
      }
    }
    return out
  }
}

function formatPresentationMarkdown(presRaw: unknown): string {
  if (!presRaw || typeof presRaw !== 'object') return ''
  const pres = presRaw as Record<string, unknown>
  const kind = String(pres['kind'] ?? '')

  if (kind === 'summary' && pres['summary'] && typeof pres['summary'] === 'object') {
    const s = pres['summary'] as Record<string, unknown>
    const title = typeof s['title'] === 'string' && s['title'].trim() ? `### ${s['title'].trim()}\n\n` : ''
    const md = typeof s['markdown'] === 'string' ? s['markdown'].trim() : ''
    return md ? `${title}${md}` : ''
  }

  if (
    (kind === 'document' || kind === 'markdown' || kind === 'article' || kind === 'report') &&
    (pres[kind] || pres['document'] || pres['markdown'])
  ) {
    const d = (pres[kind] ?? pres['document'] ?? pres) as Record<string, unknown>
    const title = typeof d['title'] === 'string' && d['title'].trim() ? `# ${d['title'].trim()}\n\n` : ''
    const md =
      typeof d['markdown'] === 'string'
        ? d['markdown'].trim()
        : typeof d['content'] === 'string'
          ? d['content'].trim()
          : typeof d['body'] === 'string'
            ? d['body'].trim()
            : ''
    return md ? `${title}${md}` : ''
  }

  if (kind === 'code' && pres['code'] && typeof pres['code'] === 'object') {
    const c = pres['code'] as Record<string, unknown>
    const lang = typeof c['language'] === 'string' ? c['language'].trim() : ''
    const src = typeof c['source'] === 'string' ? c['source'] : ''
    return src ? `\`\`\`${lang}\n${src}\n\`\`\`` : ''
  }

  if (kind === 'text_template' && pres['text_template'] && typeof pres['text_template'] === 'object') {
    const t = pres['text_template'] as Record<string, unknown>
    const title = typeof t['title'] === 'string' && t['title'].trim() ? `**${t['title'].trim()}**\n\n` : ''
    const body = typeof t['body'] === 'string' ? t['body'].trim() : ''
    return body ? `${title}${body}` : ''
  }

  if (kind === 'links' && Array.isArray(pres['links'])) {
    const lines: string[] = []
    for (const item of pres['links'] as Array<Record<string, unknown>>) {
      if (!item || typeof item !== 'object') continue
      const url = typeof item['url'] === 'string' ? item['url'].trim() : ''
      if (!url) continue
      const label =
        (typeof item['title'] === 'string' && item['title'].trim()) ||
        (typeof item['label'] === 'string' && item['label'].trim()) ||
        url
      lines.push(`- [${label}](${url})`)
    }
    return lines.join('\n')
  }

  if (kind === 'table' && pres['table'] && typeof pres['table'] === 'object') {
    const tbl = pres['table'] as Record<string, unknown>
    const cols = Array.isArray(tbl['columns']) ? (tbl['columns'] as unknown[]).map((c) => String(c ?? '')) : []
    const rows = Array.isArray(tbl['rows']) ? (tbl['rows'] as unknown[][]) : []
    if (cols.length > 0) {
      const title = typeof tbl['title'] === 'string' && tbl['title'].trim() ? `### ${tbl['title'].trim()}\n\n` : ''
      const header = `| ${cols.join(' | ')} |`
      const sep = `| ${cols.map(() => '---').join(' | ')} |`
      const body = rows
        .map((r) => `| ${(Array.isArray(r) ? r : []).map((cell) => String(cell ?? '').replace(/\|/g, '\\|')).join(' | ')} |`)
        .join('\n')
      return `${title}${header}\n${sep}${body ? `\n${body}` : ''}`
    }
  }

  return ''
}

type HarkArtifactItem = NonNullable<HarkChatMessage['artifacts']>[number]

function mergeHarkArtifacts(
  existing: HarkArtifactItem[] | undefined,
  incoming: HarkArtifactItem[]
): HarkArtifactItem[] | undefined {
  if (incoming.length === 0) return existing
  const out = [...(existing ?? [])]
  const seen = new Set(out.map((a) => a.s3Key || a.downloadUrl || a.path))
  let changed = false
  for (const item of incoming) {
    const key = item.s3Key || item.downloadUrl || item.path
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(item)
    changed = true
  }
  return changed ? out : existing
}

function extractHarkArtifactsFromRaw(raw: Record<string, unknown>): HarkArtifactItem[] {
  const out: HarkArtifactItem[] = []
  const seen = new Set<string>()
  const push = (item: HarkArtifactItem) => {
    const key = item.s3Key || item.downloadUrl || item.path
    if (!key || seen.has(key)) return
    seen.add(key)
    out.push(item)
  }

  const pushEntry = (entry: unknown, defaultKindMime?: string) => {
    if (!entry) return
    if (typeof entry === 'string') {
      const s = entry.trim()
      if (!s) return
      const isHttp = /^https?:\/\//i.test(s)
      const name = s.split(/[?#]/, 1)[0]?.split('/').pop() || s
      push({
        name,
        path: s,
        s3Key: isHttp ? undefined : s,
        downloadUrl: isHttp ? s : undefined,
        mimeType: guessMediaMimeFromName(name) || defaultKindMime
      })
      return
    }
    if (typeof entry !== 'object' || Array.isArray(entry)) return
    const o = entry as Record<string, unknown>
    const s3Key =
      (typeof o['s3Key'] === 'string' && o['s3Key']) ||
      (typeof o['s3_key'] === 'string' && o['s3_key']) ||
      (typeof o['key'] === 'string' && o['key']) ||
      (typeof o['imageKey'] === 'string' && o['imageKey']) ||
      (typeof o['videoKey'] === 'string' && o['videoKey']) ||
      undefined
    const downloadUrl =
      (typeof o['downloadUrl'] === 'string' && o['downloadUrl']) ||
      (typeof o['download_url'] === 'string' && o['download_url']) ||
      (typeof o['previewUrl'] === 'string' && o['previewUrl']) ||
      (typeof o['preview_url'] === 'string' && o['preview_url']) ||
      (typeof o['imageUrl'] === 'string' && o['imageUrl']) ||
      (typeof o['image_url'] === 'string' && o['image_url']) ||
      (typeof o['videoUrl'] === 'string' && o['videoUrl']) ||
      (typeof o['video_url'] === 'string' && o['video_url']) ||
      (typeof o['mediaUrl'] === 'string' && o['mediaUrl']) ||
      (typeof o['media_url'] === 'string' && o['media_url']) ||
      (typeof o['url'] === 'string' && /^https?:\/\//i.test(o['url']) ? o['url'] : undefined) ||
      undefined
    const rawPath =
      (typeof o['path'] === 'string' && o['path']) ||
      (typeof o['filePath'] === 'string' && o['filePath']) ||
      (typeof o['file_path'] === 'string' && o['file_path']) ||
      (typeof o['name'] === 'string' && o['name']) ||
      downloadUrl ||
      s3Key ||
      ''
    if (!rawPath && !s3Key && !downloadUrl) return
    const name =
      (typeof o['name'] === 'string' && o['name']) ||
      (typeof o['filename'] === 'string' && o['filename']) ||
      (typeof o['title'] === 'string' && o['title']) ||
      rawPath.split(/[?#]/, 1)[0]?.split('/').pop() ||
      'artifact'
    const rawMime =
      (typeof o['mediaType'] === 'string' && o['mediaType']) ||
      (typeof o['media_type'] === 'string' && o['media_type']) ||
      (typeof o['mimeType'] === 'string' && o['mimeType']) ||
      (typeof o['mime_type'] === 'string' && o['mime_type']) ||
      (typeof o['contentType'] === 'string' && o['contentType']) ||
      (typeof o['content_type'] === 'string' && o['content_type']) ||
      undefined
    const mimeType = rawMime || guessMediaMimeFromName(name || rawPath) || defaultKindMime
    const sizeBytes =
      typeof o['size'] === 'number'
        ? o['size']
        : typeof o['sizeBytes'] === 'number'
          ? o['sizeBytes']
          : typeof o['size_bytes'] === 'number'
            ? o['size_bytes']
            : undefined
    push({
      name,
      path: rawPath || s3Key || downloadUrl!,
      s3Key,
      downloadUrl,
      mimeType,
      sizeBytes
    })
  }

  const listKeys: Array<[string, string | undefined]> = [
    ['artifactKeys', undefined],
    ['artifact_keys', undefined],
    ['artifacts', undefined],
    ['attachments', undefined],
    ['files', undefined],
    ['media', undefined],
    ['imageStack', 'image/png'],
    ['image_stack', 'image/png'],
    ['images', 'image/png'],
    ['videos', 'video/mp4']
  ]
  for (const [k, defMime] of listKeys) {
    const val = raw[k]
    if (Array.isArray(val)) {
      for (const item of val) pushEntry(item, defMime)
    } else if (val && typeof val === 'object') {
      const objVal = val as Record<string, unknown>
      if (Array.isArray(objVal['items'])) {
        for (const item of objVal['items']) pushEntry(item, defMime)
      } else if (Array.isArray(objVal['images'])) {
        for (const item of objVal['images']) pushEntry(item, 'image/png')
      } else {
        pushEntry(objVal, defMime)
      }
    }
  }

  // Presentation media payloads (image / gallery / image_stack / video / audio / file / artifact)
  const pres = raw['presentation']
  if (pres && typeof pres === 'object' && !Array.isArray(pres)) {
    const p = pres as Record<string, unknown>
    const kind = String(p['kind'] ?? '').toLowerCase()
    const isMediaKind = /^(image|images|image_stack|gallery|video|audio|media|file|artifact)$/i.test(kind)
    const nested = p[kind] ?? (isMediaKind ? p : undefined)
    if (nested && typeof nested === 'object') {
      const defMime =
        kind.includes('image') || kind === 'gallery'
          ? 'image/png'
          : kind === 'video'
            ? 'video/mp4'
            : kind === 'audio'
              ? 'audio/mpeg'
              : undefined
      if (Array.isArray(nested)) {
        for (const item of nested) pushEntry(item, defMime)
      } else {
        const no = nested as Record<string, unknown>
        for (const sub of ['items', 'images', 'videos', 'files', 'media', 'artifacts']) {
          if (Array.isArray(no[sub])) {
            for (const item of no[sub] as unknown[]) {
              pushEntry(item, sub === 'videos' ? 'video/mp4' : sub === 'images' ? 'image/png' : defMime)
            }
          }
        }
        pushEntry(no, defMime)
      }
    }
  }

  return out
}

function normalizeSyncMessage(id: string, raw: Record<string, unknown>): HarkChatMessage {
  const rawContent =
    (typeof raw['content'] === 'string' && raw['content']) ||
    (typeof raw['text'] === 'string' && raw['text']) ||
    (typeof raw['message'] === 'string' && raw['message']) ||
    ''
  const presMarkdown = formatPresentationMarkdown(raw['presentation'])
  const content = rawContent.trim() ? rawContent : presMarkdown || rawContent

  const actionsRaw = Array.isArray(raw['actions']) ? (raw['actions'] as Record<string, unknown>[]) : []
  const actions = actionsRaw
    .map((a) => ({
      kind: String(a['kind'] ?? ''),
      connector: typeof a['connector'] === 'string' ? a['connector'] : undefined,
      label: String(a['label'] ?? a['connector'] ?? 'Connect'),
      scopes: typeof a['scopes'] === 'string' ? a['scopes'] : undefined
    }))
    .filter((a) => a.kind)

  const toolCallsRaw = Array.isArray(raw['toolCalls']) ? (raw['toolCalls'] as Record<string, unknown>[]) : []
  const toolCalls: NonNullable<HarkChatMessage['toolCalls']> = []
  let artifacts: HarkArtifactItem[] = []

  for (const tc of toolCallsRaw) {
    if (!tc || typeof tc !== 'object') continue
    const dispatchId = String(tc['dispatchId'] ?? tc['dispatch_id'] ?? '')
    const name = String(tc['toolName'] ?? tc['tool_name'] ?? tc['type'] ?? 'tool')
    const status = String(tc['status'] ?? 'completed')
    const input = (tc['input'] ?? {}) as Record<string, unknown>
    const progressMeta = ((tc['progress'] as Record<string, unknown> | undefined)?.['metadata'] ?? {}) as Record<
      string,
      unknown
    >
    toolCalls.push({
      dispatchId: dispatchId || `tc_${toolCalls.length}`,
      name,
      status,
      url: String(input['url'] ?? progressMeta['url'] ?? '') || undefined,
      screenshotKey: String(tc['screenshotKey'] ?? progressMeta['screenshot_key'] ?? '') || undefined,
      screenshotUrl: String(tc['screenshotUrl'] ?? progressMeta['screenshot_url'] ?? '') || undefined,
      command: String(input['command'] ?? progressMeta['command'] ?? '') || undefined,
      result: typeof tc['result'] === 'string' ? tc['result'].slice(0, 500) : undefined,
      detail: readHarkToolDetail(tc),
      handle: readHarkToolHandle(tc),
      ...(typeof tc['parentDispatchId'] === 'string' ? { parentDispatchId: tc['parentDispatchId'] } : {}),
      ...(tc['isChildAgent'] === true ? { isChildAgent: true } : {})
    })

    artifacts = mergeHarkArtifacts(artifacts, extractHarkArtifactsFromRaw(tc)) ?? artifacts
  }

  // Message-level attachments, imageStack, images, videos, files, artifacts, presentation media
  artifacts = mergeHarkArtifacts(artifacts, extractHarkArtifactsFromRaw(raw)) ?? artifacts

  const aawRaw = Array.isArray(raw['agentActivityWindow']) ? (raw['agentActivityWindow'] as Record<string, unknown>[]) : []
  for (const p of aawRaw) {
    if (!p || typeof p !== 'object') continue
    const screenshot = (p['screenshot'] ?? {}) as Record<string, unknown>
    toolCalls.push({
      dispatchId: String(p['dispatchId'] ?? `aaw_${toolCalls.length}`),
      name: String(p['kind'] ?? 'browser'),
      status: String(p['status'] ?? 'completed'),
      url: typeof p['url'] === 'string' ? p['url'] : typeof p['liveViewUrl'] === 'string' ? p['liveViewUrl'] : undefined,
      screenshotKey: typeof screenshot['key'] === 'string' ? screenshot['key'] : undefined,
      screenshotUrl: typeof screenshot['downloadUrl'] === 'string' ? screenshot['downloadUrl'] : undefined,
      command: typeof p['command'] === 'string' ? p['command'] : undefined
    })
  }

  const jobStatus = typeof raw['jobStatus'] === 'string' ? raw['jobStatus'] : undefined
  const errorText = typeof raw['error'] === 'string' ? raw['error'] : undefined

  return {
    id,
    role: String(raw['role'] ?? raw['author'] ?? 'assistant'),
    content: content || (errorText ? `⚠️ ${errorText}` : ''),
    isStreaming: typeof raw['isStreaming'] === 'boolean' ? raw['isStreaming'] : undefined,
    ...(jobStatus ? { jobStatus } : {}),
    ...(errorText ? { error: errorText } : {}),
    thought: typeof raw['thought'] === 'string' ? raw['thought'] : undefined,
    narration: parseHarkNarration(raw['narration'])?.text,
    ...(typeof raw['lastNarration'] === 'string'
      ? { lastNarration: parseHarkNarration(raw['lastNarration'])?.text }
      : {}),
    createdAt: (raw['timestamp'] ?? raw['createdAt'] ?? raw['created_at'] ?? raw['createdAtMs'] ?? null) as
      | string
      | number
      | null,
    ...(toolCalls.length ? { toolCalls } : {}),
    ...(actions.length ? { actions } : {}),
    ...(artifacts.length ? { artifacts } : {})
  }
}

export function isHarkReplyDone(msg: HarkChatMessage): boolean {
  if (msg.isStreaming === true) {
    if (msg.jobStatus && /^(completed|cancelled|failed|interrupted|cost_capped)$/i.test(msg.jobStatus)) {
      return true
    }
    return false
  }
  const hasPayload =
    Boolean(msg.content.trim()) ||
    Boolean(msg.actions && msg.actions.length > 0) ||
    Boolean(msg.artifacts && msg.artifacts.length > 0) ||
    Boolean(msg.error) ||
    Boolean(
      msg.toolCalls &&
        msg.toolCalls.length > 0 &&
        msg.toolCalls.every((tc) => !/^(running|pending|active|started|waiting_for_input|awaiting_input)$/i.test(tc.status))
    )
  return hasPayload
}

const activeHarkWatches = new HarkWatchRegistry()

/** Stop every reply watch of the account (stop-tool, pause, sign-out). */
export function cancelHarkWatch(accountId: string): void {
  activeHarkWatches.cancelAll(accountId)
}

/** Stop reply watches for one conversation (user switched projects). */
export function cancelHarkWatchForConversation(accountId: string, conversationId: string): void {
  activeHarkWatches.cancelConversation(accountId, conversationId)
}

/**
 * Stream `/api/sync/conversation` SSE (or fallback `/api/sync/poll`) until the
 * assistant reply for `responseMessageId` (or any new assistant message) completes!
 */
export async function watchHarkConversationSync(
  accountId: string,
  conversationId: string,
  opts: {
    responseMessageId?: string
    afterMessageIds?: Set<string>
    timeoutMs?: number
    onUpdate?: (msg: HarkChatMessage, state: HarkConversationSyncState) => void
  } = {}
): Promise<{
  reply: HarkChatMessage | null
  messages: HarkChatMessage[]
  /** Conversation-level liveness when the sync connection answered (botark#110); absent when it never did. */
  working?: boolean
  unreachable?: { error: string; status?: number }
}> {
  const ses = await preparedSessionForAccount(accountId)
  ensureHarkAutoProxy(accountId)
  // Whether the sync connection answered at least once in this window; when it never did, report the
  // last network error so the REST reply watcher can tell "upstream unreachable" from "nothing yet".
  let reached = false
  let netError: { error: string; status?: number } | null = null
  const noteNetError = (error: unknown): void => {
    const status = (error as { status?: unknown } | null)?.status
    netError = {
      error: error instanceof Error ? error.message : String(error),
      ...(typeof status === 'number' && status > 0 ? { status } : {})
    }
  }
  const managerId = randomUUID()
  const timeoutMs = opts.timeoutMs ?? 90_000
  const deadline = Date.now() + timeoutMs
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  const syncState = new HarkConversationSyncState()
  const afterIds = opts.afterMessageIds ?? new Set<string>()
  let lastReply: HarkChatMessage | null = null
  let finished = false

  // Do not cancel an earlier send's watch: that cut its reply short.
  const abortWatch = () => {
    finished = true
    ac.abort()
  }
  const watchToken = activeHarkWatches.add(accountId, abortWatch, opts.responseMessageId, conversationId)

  const hasPayloadOrActivity = (m?: HarkChatMessage): m is HarkChatMessage =>
    Boolean(
      m &&
        (m.content.trim() ||
          m.isStreaming ||
          m.thought ||
          m.narration ||
          m.toolCalls?.length ||
          m.actions?.length ||
          m.artifacts?.length ||
          m.error)
    )

  const checkState = (): boolean => {
    if (finished) return true
    const all = syncState.orderedMessages()
    const target = opts.responseMessageId ? syncState.messages.get(opts.responseMessageId) : undefined
    const claimed = activeHarkWatches.claimedByOthers(accountId, watchToken)
    const candidate =
      (hasPayloadOrActivity(target) ? target : undefined) ??
      [...all]
        .reverse()
        .find(
          (m) =>
            /assistant|bot|hark/i.test(m.role) &&
            !afterIds.has(m.id) &&
            !claimed.has(m.id) &&
            hasPayloadOrActivity(m)
        )

    if (candidate) {
      lastReply = candidate
      opts.onUpdate?.(candidate, syncState)
      if (isHarkReplyDone(candidate)) {
        finished = true
        ac.abort()
        return true
      }
    } else if (syncState.narration || syncState.activeActivity) {
      const dummyId = opts.responseMessageId || 'hark_thinking'
      opts.onUpdate?.(
        {
          id: dummyId,
          role: 'assistant',
          content: '',
          isStreaming: true
        },
        syncState
      )
    }
    return false
  }

  const runPollLoop = async (): Promise<void> => {
    let cursor: string | undefined
    let floor: string | undefined
    let first = true
    const pollMgr = randomUUID()
    while (Date.now() < deadline && !ac.signal.aborted && !finished) {
      try {
        const pollRes = (await harkFetch(ses, '/sync/poll', {
          method: 'GET',
          query: {
            conversationId,
            v: '2',
            manager: pollMgr,
            mode: 'in_tab',
            dial: 'initial',
            ...(first ? { first: '1' } : {}),
            ...(cursor ? { cursor } : {}),
            ...(floor ? { floor } : {})
          },
          signal: ac.signal
        })) as { frames?: string[]; cursor?: string; floor?: string } | null
        if (pollRes && Array.isArray(pollRes.frames)) {
          reached = true
          noteHarkNetworkSuccess(accountId)
          first = false
          if (pollRes.cursor) cursor = pollRes.cursor
          if (pollRes.floor) floor = pollRes.floor
          for (const frame of pollRes.frames) {
            if (syncState.applyFrame(frame) && checkState()) {
              return
            }
          }
        }
      } catch (error) {
        if (!ac.signal.aborted && !finished) {
          noteNetError(error)
          noteHarkNetworkFailure(accountId, 'send poll')
        }
      }
      if (finished || ac.signal.aborted) return
      await new Promise((r) => setTimeout(r, 1200))
    }
  }

  const runSseStream = async (): Promise<void> => {
    let dialMode = 'initial'
    while (Date.now() < deadline && !ac.signal.aborted && !finished) {
      try {
        const sseUrl = new URL(`${HARK_API_BASE}/sync/conversation`)
        sseUrl.searchParams.set('conversationId', conversationId)
        sseUrl.searchParams.set('v', '2')
        sseUrl.searchParams.set('manager', managerId)
        sseUrl.searchParams.set('mode', 'in_tab')
        sseUrl.searchParams.set('ids', '1')
        sseUrl.searchParams.set('beat', '5')
        sseUrl.searchParams.set('dial', dialMode)
        dialMode = 'reconnect'

        const res = await ses.fetch(sseUrl.toString(), {
          method: 'GET',
          headers: harkClientHeaders({
            Accept: 'text/event-stream',
            'Cache-Control': 'no-cache'
          }),
          signal: ac.signal
        })

        if (!res.ok) noteNetError(Object.assign(new Error(`Hark sync stream HTTP ${res.status}`), { status: res.status }))
        if (res.ok && res.body && res.headers.get('content-type')?.includes('text/event-stream')) {
          reached = true
          noteHarkNetworkSuccess(accountId)
          const reader = res.body.getReader()
          const decoder = new TextDecoder()
          let buf = ''
          let dataLines: string[] = []
          let eventType = 'message'

          try {
            while (Date.now() < deadline && !ac.signal.aborted && !finished) {
              const { done, value } = await reader.read()
              if (done) break
              buf += decoder.decode(value, { stream: true })
              let nl: number
              while ((nl = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, nl).replace(/\r$/, '')
                buf = buf.slice(nl + 1)
                if (line === '') {
                  if (dataLines.length > 0) {
                    const payload = dataLines.join('\n')
                    dataLines = []
                    if (eventType === 'message' && syncState.applyFrame(payload)) {
                      if (checkState()) {
                        return
                      }
                    }
                    eventType = 'message'
                  }
                } else if (line.startsWith('event:')) {
                  eventType = line.slice(6).trim()
                } else if (line.startsWith('data:')) {
                  dataLines.push(line.slice(5).trimStart())
                }
              }
            }
          } finally {
            try {
              reader.releaseLock()
            } catch {
              /* ignore */
            }
          }
        }
      } catch (error) {
        if (!ac.signal.aborted && !finished) {
          noteNetError(error)
          noteHarkNetworkFailure(accountId, 'send stream')
        }
      }
      if (finished || ac.signal.aborted) return
      await new Promise((r) => setTimeout(r, 1200))
    }
  }

  try {
    await Promise.race([runSseStream(), runPollLoop()])
  } finally {
    finished = true
    ac.abort()
    clearTimeout(timer)
    const done = lastReply as HarkChatMessage | null
    if (done?.id) activeHarkWatches.markTaken(accountId, done.id)
    activeHarkWatches.remove(accountId, watchToken)
  }

  // Assigned inside the loops' closures, so TS would narrow it to null here without the cast
  const unreachable = !reached && !lastReply ? (netError as { error: string; status?: number } | null) : null
  return {
    reply: lastReply,
    messages: syncState.orderedMessages(),
    // A settled message is not a settled turn: tell callers whether the conversation still has work in flight
    ...(reached ? { working: syncState.isWorking() } : {}),
    ...(unreachable ? { unreachable } : {})
  }
}

export function conversationIdFromPayload(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const root = payload as Record<string, unknown>
  for (const key of ['id', 'conversationId', 'conversation_id'] as const) {
    const v = root[key]
    if (typeof v === 'string' && v) return v
  }
  const conv = root['conversation']
  if (conv && typeof conv === 'object') {
    const id = (conv as { id?: unknown }).id
    if (typeof id === 'string' && id) return id
  }
  const main = root['main']
  if (main && typeof main === 'object') {
    const id = (main as { id?: unknown }).id
    if (typeof id === 'string' && id) return id
  }
  return undefined
}

export function extractMessages(payload: unknown): HarkChatMessage[] {
  if (!payload || typeof payload !== 'object') return []
  const root = payload as Record<string, unknown>
  let list: unknown[] = []
  if (Array.isArray(root['messages'])) list = root['messages'] as unknown[]
  else if (Array.isArray(root['items'])) list = root['items'] as unknown[]
  else if (root['conversation'] && typeof root['conversation'] === 'object') {
    const msgs = (root['conversation'] as { messages?: unknown }).messages
    if (Array.isArray(msgs)) list = msgs
  }
  const out: HarkChatMessage[] = []
  for (const item of list) {
    const raw = (item ?? {}) as Record<string, unknown>
    const id = String(raw['id'] ?? raw['messageId'] ?? raw['message_id'] ?? `${out.length}`)
    out.push(normalizeSyncMessage(id, raw))
  }
  return out
}
