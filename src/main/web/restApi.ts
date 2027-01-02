/**
 * Stable REST API v1 for BotArk.
 *
 * The API is intentionally a thin, documented layer over the same main-process
 * IPC handlers the desktop UI uses. It exposes workspace metadata, Hark
 * accounts/projects/messages and quota endpoints without leaking IPC channels
 * to external clients.
 */
import { rawId, seenIds, settledAfter, type RawMessage } from './replyFollow'
import { decodeHistoryCursor, edgeOf, slicePage } from '../hark/harkHistory'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ApiKeyIdentity } from '@shared/apiKeys'
import { HARK_CHANNELS, MUSE_CHANNELS, museStatusFieldsToAccountView, type MuseAccountStatusView } from '@shared/ipc'
import { LOCAL_ONLY_ERROR_CODE, LOCAL_ONLY_MESSAGE, isAccountLockedForRemote, isRemoteLockEnforced } from '../remoteLockGuard'
import type { MobileWorkspaceSnapshot } from '@shared/mobileSync'
import { parseHarkConversations, parseHarkStatuses } from '@shared/harkProjects'
import { WebhookError } from './webhookStore'
import type { WebhookService } from './webhookService'
import { RunTracker, classifyRunFailure, quotaFromHarkSummary, type RunFailedReason, type RunQuota } from './runEvents'
import { handleAccountOpsRoute } from './restApiAccountOps'
import { LoaiAliasStore, isLoaiAlias } from './loaiAliasStore'
import type { ChatLogRecord, ChatLogStore } from '../chatLog/chatLogStore'
import type { SessionOriginStore } from './sessionOriginStore'
import type { SessionOriginVia } from '@shared/sessionOrigin'
import * as sharedIpc from '@shared/ipc'

/** Platform session channels, found by shape so this file need not name them. */
function platformChannels(): { listSessions: string; loadSessionHistory: string } {
  for (const value of Object.values(sharedIpc)) {
    if (value && typeof value === 'object' && 'listSessions' in value && 'loadSessionHistory' in value) {
      return value as { listSessions: string; loadSessionHistory: string }
    }
  }
  throw new Error('platform channels unavailable')
}

const MAX_BODY_BYTES = 2 * 1024 * 1024
// Images sent with a message: count and per-image cap, body grows by base64's 4/3
const MEDIA_MAX_COUNT = 9
const MEDIA_MAX_BYTES = 10 * 1024 * 1024
const MESSAGE_BODY_MAX_BYTES = Math.ceil((MEDIA_MAX_COUNT * MEDIA_MAX_BYTES * 4) / 3) + MAX_BODY_BYTES
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/
// Reply watch: one pollReply long-wait, overall cap, consecutive errors before giving up
const REPLY_POLL_MS = 45_000
const REPLY_WATCH_MAX_MS = 30 * 60_000
const REPLY_POLL_MAX_ERRORS = 3
const REPLY_POLL_RETRY_MS = 5_000
// run.failed with quota_limit carries a quota snapshot; never hold the event longer than this for it
const RUN_QUOTA_WAIT_MS = 3_000
// 首条回复后继续盯后续回复: Hark 还在跑这个会话就一直盯 (长任务回复可能隔很久), 不再跑且没新回复才算回合结束;
// 取不到会话状态时才退回按静默算; 整个回合最长盯这么久
const FOLLOW_QUIET_MS = 30 * 60_000
const FOLLOW_MAX_MS = 6 * 60 * 60_000
// botark#110: 回合落定去抖。conversationStatus 单次不是 working (状态表瞬时缺 key / 刚切子任务) 不算结束,
// 要连续这么多次确认空闲, 且首次看到空闲起已过宽限窗口; 期间 pollReply 报会话仍 working 就清零重来
const FOLLOW_IDLE_CONFIRMS = 2
const FOLLOW_IDLE_GRACE_MS = 15_000
// 后续回复轮询出错 / 认不出游标: 退避重试, 不当成回合正常结束; 持续这么久 (或连续这么多次认不出游标) 才投 interrupted
const FOLLOW_ERROR_MAX_MS = 10 * 60_000
const FOLLOW_RETRY_MAX_MS = 60_000
const FOLLOW_LOST_MAX = 3
const PREFIX_HARK = 'hark_'
const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200
// An SSE client counts as live (callbacks skipped for its accounts) only after this long connected
const SSE_LIVE_GRACE_MS = 2_000
/** How followReplies ended: idle / user / quiet / cap are a settled turn; errors / lost are not (botark#110). */
type FollowResult = { cursor: string; ended: 'idle' | 'user' | 'quiet' | 'cap' | 'errors' | 'lost'; error?: string }
type SseClient = { keyId: string; since: number; accounts: '*' | Set<string> }
// Loai 会话状态 (HX-AIOA#2403): 本进程发完且回复已收齐的会话记成 idle, 最多记这么多个 (先进先出)
const LOAI_SETTLED_MAX = 500
// chat.stream 等不到回复 / 连接断了: 不知道 Loai 那边回合是否已结束, 投 interrupted 而不是 error
const LOAI_UNSETTLED_RE = /超时|没有回复|timed? ?out|abort|中断|断开|closed|reset|socket|disconnect/i


/** Coalesce window for live snapshot events on the REST SSE stream. */
export const SSE_SNAPSHOT_COALESCE_MS = 1000

/** Snapshot for REST SSE clients: workspace, bots and accounts without message bodies. */
export function slimSnapshot(snapshot: MobileWorkspaceSnapshot): MobileWorkspaceSnapshot {
  return { ...snapshot, messages: {} }
}

export interface RestApiOptions {
  version: string
  /** Which runtime hosts this API; reported by GET /api/v1/health. Default 'web'. */
  mode?: 'web' | 'desktop'
  /** Cheap node/sync facts (account log head, primary node, groupsRev) shown on an authenticated health check. */
  describeNode?: () => Record<string, unknown>
  getSnapshot: () => MobileWorkspaceSnapshot | null
  invokeIpc: (channel: string, args: unknown[]) => Promise<unknown>
  apiToken?: string
  /** Validate a managed bearer key; returns null for unknown/revoked keys. */
  authenticateKey?: (token: string) => ApiKeyIdentity | null
  /** Record one completed API request for key audit/usage. */
  onRequest?: (entry: {
    keyId: string
    method: string
    path: string
    statusCode: number
    durationMs: number
    accountId?: string
    botId?: string
    tokens?: number
  }) => void
  /** Record token usage for a key. */
  onUsage?: (
    keyId: string,
    usage: { promptTokens: number; completionTokens: number; totalTokens: number; estimated?: boolean }
  ) => void
  /** Return false after a key is revoked; open SSE streams are closed. */
  isKeyActive?: (keyId: string) => boolean
  /** Per-account cap for the GET /quota fan-out (HX-AIOA#1810); default QUOTA_LIST_ACCOUNT_MS. */
  quotaListAccountMs?: number
  /** Clock for the per-account quota cache; default Date.now (tests inject one). */
  quotaNow?: () => number
  /** Apply a metadata-only workspace patch and report per-field counters. */
  applyWorkspaceMetadata?: (payload: unknown) => Promise<Record<string, unknown>>
  /** Grace window before a quiet, non-working Hark turn is settled as final (botark#110); default FOLLOW_IDLE_GRACE_MS. */
  followIdleGraceMs?: number
  /** Base backoff between failed follow-up polls; default REPLY_POLL_RETRY_MS. */
  followRetryMs?: number
  /** How long follow-up polls may keep failing before the turn is reported interrupted; default FOLLOW_ERROR_MAX_MS. */
  followErrorMaxMs?: number
  /** Record a Muse account status observed by the main process into the workspace snapshot. */
  applyAccountStatus?: (accountId: string, view: MuseAccountStatusView) => void
  /** Subscribe to live workspace events; return an unsubscribe function. */
  subscribeEvents?: (listener: (event: unknown) => void) => () => void
  /** Webhook delivery for message.completed; omitted in tests that do not exercise callbacks. */
  webhooks?: WebhookService
  /** 7-day chat-history cache behind GET /chat-log. */
  chatLog?: ChatLogStore
  /** Loai `loai_new_*` 别名 → 真实会话的映射, 落盘后重启可恢复 (HX-AIOA#2403); 不给时只在内存。 */
  loaiAliases?: LoaiAliasStore
  /** 记下经 REST 建出 / 驱动过的会话, 界面据此标出「由 Agent 经 API 驱动」; 不给时不记。 */
  sessionOrigins?: SessionOriginStore
}

/** Most SSE events kept for Last-Event-ID replay. */
// GET /quota reads every account in parallel; one Hark account hanging to its 30 s request timeout held the whole
// list to ~29.9 s, past HX-AIOA's 30 s fetch cap, so the list never landed (HX-AIOA#1810). Each account gets this
// long; slower ones come back as quota_timeout and the rest of the list is returned on time.
export const QUOTA_LIST_ACCOUNT_MS = 5_000
// Each live quota read costs the platform ~1 s per account and HX-AIOA polls it constantly, so the last good read of
// every account is kept: inside QUOTA_FRESH_MS it is served as is, after that it is served at once marked stale while
// one background read (single-flight per account) refreshes it. A failed read never replaces a good one.
export const QUOTA_FRESH_MS = 60_000
/** Most accounts kept in the quota cache; the oldest write is dropped past this. */
export const QUOTA_CACHE_MAX = 2048

type QuotaEntry = { data: unknown; platform: string; at: number }

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ApiError(504, 'quota_timeout', `额度查询超过 ${ms} ms`)), ms)
  })
  work.catch(() => undefined)
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

export const SSE_HISTORY_MAX = 1000

export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

interface HarkRpcResponse {
  ok?: boolean
  data?: unknown
  status?: number
  code?: string
  message?: string
}

// ---- Artifact download (GET /accounts/{id}/artifacts?ref=) ----

const ARTIFACT_REF_MAX = 1024
const ARTIFACT_BAD_CHARS = /[\u0000-\u001f\u007f\\]/
const ARTIFACT_INTERNAL = /^(harkatt|harkfile):\/\//i
const ARTIFACT_SCHEME = /^[a-z][a-z0-9+.-]*:/i
const ARTIFACT_SELF_PATH = /^\/api\/v1\/accounts\/([^/]+)\/artifacts\/?$/
const HARK_FILE_ORIGIN = 'https://app.hark.com'
// Presigned object-storage hosts Hark hands out (AWS S3 in any region / dualstack / accelerate, Cloudflare R2)
const SIGNED_STORAGE_HOST = /^(?:[a-z0-9.-]+\.)?(?:s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com(?:\.cn)?|r2\.cloudflarestorage\.com)$/i

export type ArtifactTarget = { kind: 'key'; key: string } | { kind: 'url'; url: string }

function invalidRef(message: string): ApiError {
  return new ApiError(400, 'invalid_ref', message)
}

function hasDotSegment(path: string): boolean {
  return path.split('/').some((segment) => segment === '..' || segment === '.')
}

function isHarkHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return host === 'hark.com' || host.endsWith('.hark.com')
}

function isSignedStorageUrl(url: URL): boolean {
  if (!SIGNED_STORAGE_HOST.test(url.hostname)) return false
  const q = url.searchParams
  return q.has('X-Amz-Signature') || (q.has('Signature') && q.has('AWSAccessKeyId'))
}

/**
 * Turn an attachment reference from a Hark message into something the Hark
 * client may fetch. Only Hark's own files are accepted: internal references
 * (harkatt:// / harkfile://), relative paths / S3 keys, https URLs on hark.com
 * or a presigned object-storage URL, and this API's own artifacts URL (unwrapped).
 * Anything else is a 400 so the endpoint never becomes an open URL proxy.
 */
export function resolveArtifactRef(rawRef: string | null, accountId: string, depth = 0): ArtifactTarget {
  const ref = (rawRef ?? '').trim()
  if (!ref) throw invalidRef('缺少 ref 参数')
  if (ref.length > ARTIFACT_REF_MAX || ARTIFACT_BAD_CHARS.test(ref) || ref.startsWith('//')) {
    throw invalidRef('附件引用不合法')
  }
  if (ARTIFACT_INTERNAL.test(ref)) {
    const key = ref.replace(ARTIFACT_INTERNAL, '').trim()
    if (!key) throw invalidRef('附件引用不合法')
    // harkatt://https://... carries an absolute URL; it gets the same host rules.
    if (/^https?:\/\//i.test(key)) return resolveArtifactRef(key, accountId, depth)
    if (key.startsWith('//') || ARTIFACT_SCHEME.test(key) || hasDotSegment(key)) throw invalidRef('附件引用不合法')
    return { kind: 'key', key: key.replace(/^\/+/, '') }
  }
  if (ARTIFACT_SCHEME.test(ref)) {
    if (!/^https?:\/\//i.test(ref) || !URL.canParse(ref)) throw invalidRef('只接受 Hark 内部引用, 相对路径或 Hark 的 https 文件地址')
    const url = new URL(ref)
    const self = ARTIFACT_SELF_PATH.exec(url.pathname)
    if (self && url.searchParams.has('ref')) return unwrapSelfRef(url, self[1]!, accountId, depth)
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) {
      throw invalidRef('只接受 Hark 的 https 文件地址')
    }
    if (!isHarkHost(url.hostname) && !isSignedStorageUrl(url)) {
      throw invalidRef('只能下载 Hark 的文件 (hark.com 或预签名的对象存储地址)')
    }
    return { kind: 'url', url: url.toString() }
  }
  // Relative reference: "/path" lives on app.hark.com, anything else is a Hark file key.
  const pathOnly = ref.split(/[?#]/, 1)[0] ?? ''
  if (hasDotSegment(pathOnly)) throw invalidRef('附件引用不合法')
  if (ref.startsWith('/')) {
    const url = new URL(ref, HARK_FILE_ORIGIN)
    const self = ARTIFACT_SELF_PATH.exec(url.pathname)
    if (self && url.searchParams.has('ref')) return unwrapSelfRef(url, self[1]!, accountId, depth)
    if (url.origin !== HARK_FILE_ORIGIN) throw invalidRef('附件引用不合法')
    return { kind: 'url', url: url.toString() }
  }
  return { kind: 'key', key: ref }
}

function unwrapSelfRef(url: URL, pathAccount: string, accountId: string, depth: number): ArtifactTarget {
  let owner = pathAccount
  try {
    owner = decodeURIComponent(pathAccount)
  } catch {
    throw invalidRef('附件引用不合法')
  }
  if (owner !== accountId) throw invalidRef('附件引用属于别的账号')
  if (depth >= 2) throw invalidRef('附件引用嵌套过深')
  return resolveArtifactRef(url.searchParams.get('ref'), accountId, depth + 1)
}

function contentDisposition(filename: string): string {
  const clean = filename.replace(/[\u0000-\u001f\u007f"\\/]/g, '_').slice(0, 200) || 'artifact'
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_')
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`
}

function sendArtifact(res: ServerResponse, data: Record<string, unknown>): void {
  const bytes = Buffer.from(stringValue(data['dataBase64']), 'base64')
  const filename = stringValue(data['filename']) || 'artifact'
  const mimeType = stringValue(data['mimeType']) || 'application/octet-stream'
  res.writeHead(200, {
    'Content-Type': mimeType,
    'Content-Length': String(bytes.byteLength),
    'Content-Disposition': contentDisposition(filename),
    'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff'
  })
  res.end(bytes)
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

function tokenFromRequest(req: IncomingMessage): string {
  const auth = req.headers['authorization']
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim()
  }
  const apiKey = req.headers['x-api-key']
  return typeof apiKey === 'string' ? apiKey.trim() : ''
}

function readApiToken(explicit?: string): string | undefined {
  const direct = explicit?.trim() || process.env['BOTARK_API_TOKEN']?.trim()
  if (direct) return direct
  const file = process.env['BOTARK_API_TOKEN_FILE']?.trim()
  if (!file || !existsSync(file)) return undefined
  try {
    return readFileSync(file, 'utf8').trim() || undefined
  } catch {
    return undefined
  }
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  })
  res.end(JSON.stringify(value))
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { ok: false, error: { code, message } })
}

async function readJsonBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buffer.length
    if (total > maxBytes) {
      if (maxBytes === MESSAGE_BODY_MAX_BYTES) throw new ApiError(400, 'media_too_large', '图片总量超过上限')
      throw new ApiError(413, 'payload_too_large', '请求体过大')
    }
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new ApiError(400, 'invalid_json', '请求体不是合法 JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ApiError(400, 'invalid_json', '请求体必须是 JSON 对象')
  }
  return parsed as Record<string, unknown>
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export interface RestMessageMedia {
  name: string
  mimeType: string
  dataBase64: string
}

/** Validates the optional `media` of a send request: images only, at most 9, each at most 10MB. */
export function parseMessageMedia(raw: unknown): RestMessageMedia[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new ApiError(400, 'invalid_media', 'media 必须是数组')
  if (raw.length > MEDIA_MAX_COUNT) throw new ApiError(400, 'too_many_media', `media 最多 ${MEDIA_MAX_COUNT} 张`)
  return raw.map((item, index) => {
    const row = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
    const mimeType = stringValue(row['mimeType']).toLowerCase()
    const data = stringValue(row['data'])
    if (!mimeType.startsWith('image/')) throw new ApiError(400, 'media_not_image', `media[${index}] 只收图片 (image/*)`)
    if (!BASE64_RE.test(data)) throw new ApiError(400, 'invalid_media', `media[${index}].data 不是合法 base64`)
    if (Buffer.byteLength(data, 'base64') > MEDIA_MAX_BYTES) {
      throw new ApiError(400, 'media_too_large', `media[${index}] 超过 ${MEDIA_MAX_BYTES / 1024 / 1024}MB`)
    }
    return { name: stringValue(row['name']) || `image-${index + 1}`, mimeType, dataBase64: data }
  })
}

/** Reads a send request: text may be empty when images are attached, never both. */
async function readMessageBody(req: IncomingMessage): Promise<{ body: Record<string, unknown>; text: string; media: RestMessageMedia[] }> {
  const body = await readJsonBody(req, MESSAGE_BODY_MAX_BYTES)
  const text = stringValue(body['text'])
  const media = parseMessageMedia(body['media'])
  if (!text && media.length === 0) throw new ApiError(400, 'text_required', 'text 与 media 不能都为空')
  return { body, text, media }
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function parseLimit(raw: string | null): number {
  const value = numberValue(raw)
  if (value === null) return DEFAULT_LIMIT
  return Math.max(1, Math.min(MAX_LIMIT, Math.floor(value)))
}

function parseTime(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1_000_000_000_000 ? value : value * 1000
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function accountPlatform(account: Record<string, unknown>): string {
  return stringValue(account['platformId'])
}

function accountSummary(account: Record<string, unknown>, activeBotIds: Map<string, string>): Record<string, unknown> {
  const id = stringValue(account['id'])
  return {
    id,
    platformId: accountPlatform(account),
    displayName: stringValue(account['displayName']) || stringValue(account['handle']) || id,
    handle: stringValue(account['handle']),
    status: stringValue(account['status']) || 'offline',
    ...(account['statusDetail'] ? { statusDetail: stringValue(account['statusDetail']) } : {}),
    ...(activeBotIds.has(id) ? { botId: activeBotIds.get(id) } : {})
  }
}

// Proxy routes reuse the desktop IPC handlers; only mode, host and port leave
// the process so the REST surface never exposes proxy credentials.
const PROXY_GET_CHANNEL = 'bothub:muse:proxy:get'
const PROXY_ROTATE_CHANNEL = 'bothub:muse:proxy-pool:assign-next'

function proxyView(view: Record<string, unknown> | null): Record<string, unknown> {
  const mode = view && typeof view['mode'] === 'string' ? view['mode'] : 'direct'
  if (!view || mode === 'direct') return { mode: 'direct' }
  return { mode, host: stringValue(view['host']), port: numberValue(view['port']) ?? null }
}

// Attachments harkIpc mapped from Hark artifacts ({kind, path, name, mimeType}); clients fetch them via /artifacts?ref=<path>
function mediaOf(message: Record<string, unknown>): { media?: Array<Record<string, string>> } {
  const rows = Array.isArray(message['media']) ? message['media'] : []
  const media = rows.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const m = item as Record<string, unknown>
    const path = stringValue(m['path'])
    if (!path) return []
    const name = stringValue(m['name'])
    const mimeType = stringValue(m['mimeType'])
    return [{ kind: stringValue(m['kind']) === 'image' ? 'image' : 'file', path, ...(name ? { name } : {}), ...(mimeType ? { mimeType } : {}) }]
  })
  return media.length ? { media } : {}
}

function normalizeHarkMessages(raw: unknown): Array<Record<string, unknown>> {
  const root = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const rows = Array.isArray(root['messages']) ? root['messages'] : []
  return rows.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const message = item as Record<string, unknown>
    const id = stringValue(message['id'])
    if (!id) return []
    const role = stringValue(message['role']).toLowerCase() === 'user' ? 'user' : 'assistant'
    return [{
      id,
      role,
      text: stringValue(message['content']) || stringValue(message['text']),
      createdAt: parseTime(message['createdAt']),
      ...(Array.isArray(message['toolCalls']) ? { toolCalls: message['toolCalls'] } : {}),
      ...mediaOf(message),
      ...(message['jobStatus'] ? { jobStatus: stringValue(message['jobStatus']) } : {}),
      ...(message['error'] ? { error: stringValue(message['error']) } : {})
    }]
  })
}

// Hark 的时间有两种: ISO, 或 "Sat 2026-11-28 8:00 AM (UTC+08:00)"
const HARK_TIME = /(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})\s*(AM|PM)?\s*\(UTC([+-])(\d{2}):(\d{2})\)/i

export function harkTimeMs(value: string): number {
  const m = HARK_TIME.exec(value)
  if (m) {
    let hour = Number(m[4]) % 12
    if (!m[6]) hour = Number(m[4])
    else if (m[6].toUpperCase() === 'PM') hour += 12
    const offset = (m[7] === '-' ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9]))
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hour, Number(m[5])) - offset * 60_000
  }
  const t = Date.parse(value)
  return Number.isFinite(t) ? t : 0
}

function activityMs(project: Record<string, unknown>): number {
  return harkTimeMs(stringValue(project['activityAt']))
}

function normalizeProject(raw: Record<string, unknown>): Record<string, unknown> {
  return {
    id: stringValue(raw['id']),
    kind: stringValue(raw['kind']) === 'main' ? 'main' : 'project',
    title: stringValue(raw['title']) || null,
    favorite: raw['favorite'] === true,
    archivedAt: stringValue(raw['archivedAt']) || null,
    ...(typeof raw['createdAt'] === 'string' ? { createdAt: raw['createdAt'] } : {}),
    activityAt: stringValue(raw['activityAt']) || stringValue(raw['updatedAt']) || stringValue(raw['createdAt']),
    ...(raw['status'] ? { status: stringValue(raw['status']) } : {})
  }
}

function findTokenUsage(value: unknown, depth = 0): { promptTokens: number; completionTokens: number; totalTokens: number } | null {
  if (!value || typeof value !== 'object' || depth > 4) return null
  const record = value as Record<string, unknown>
  const pick = (names: string[]): number | null => {
    for (const name of names) {
      const n = numberValue(record[name])
      if (n !== null) return n
    }
    return null
  }
  const prompt = pick(['prompt_tokens', 'promptTokens', 'input_tokens', 'inputTokens'])
  const completion = pick(['completion_tokens', 'completionTokens', 'output_tokens', 'outputTokens'])
  const total = pick(['total_tokens', 'totalTokens', 'tokens'])
  if (prompt !== null || completion !== null || total !== null) {
    return {
      promptTokens: prompt ?? 0,
      completionTokens: completion ?? 0,
      totalTokens: total ?? (prompt ?? 0) + (completion ?? 0)
    }
  }
  for (const key of ['usage', 'tokenUsage', 'usageMetadata', 'result', 'data']) {
    if (key in record) {
      const found = findTokenUsage(record[key], depth + 1)
      if (found) return found
    }
  }
  return null
}

export class RestApi {
  /** loai_new_ 占位别名 → 真实会话; 持久化, 重启后恢复 (HX-AIOA#2403) */
  private readonly loaiAliases: LoaiAliasStore
  /** Loai 在途发送: `账号:会话 id` (含 loai_new_ 别名) → 在途条数; /projects 据此报 working (HX-AIOA#2403) */
  private readonly loaiInflight = new Map<string, number>()
  /** 本进程发过、在途都已结束且回复收齐的 Loai 会话 (`账号:会话 id`); 不在这里也不在途的会话不报状态, 不伪造 idle */
  private readonly loaiSettled = new Set<string>()
  private readonly version: string
  private readonly mode: 'web' | 'desktop'
  private readonly describeNode?: RestApiOptions['describeNode']
  private readonly getSnapshot: () => MobileWorkspaceSnapshot | null
  private readonly invokeIpc: (channel: string, args: unknown[]) => Promise<unknown>
  private readonly tokenHash: Buffer | null
  private readonly authenticateKey?: (token: string) => ApiKeyIdentity | null
  private readonly onRequest?: RestApiOptions['onRequest']
  private readonly quotaListAccountMs: number
  private readonly quotaNow: () => number
  /** Last good quota read per account (insertion order = write order, for eviction). */
  private readonly quotaCache = new Map<string, QuotaEntry>()
  /** In-flight quota read per account, shared by every caller (single-flight). */
  private readonly quotaInflight = new Map<string, Promise<QuotaEntry>>()
  private readonly followIdleGraceMs: number
  private readonly followRetryMs: number
  private readonly followErrorMaxMs: number
  private readonly onUsage?: RestApiOptions['onUsage']
  private readonly isKeyActive?: (keyId: string) => boolean
  private readonly applyWorkspaceMetadata?: RestApiOptions['applyWorkspaceMetadata']
  private readonly applyAccountStatus?: RestApiOptions['applyAccountStatus']
  private readonly corsOrigins: string[]
  private readonly webhooks?: WebhookService
  private readonly chatLog?: ChatLogStore
  private readonly sessionOrigins?: SessionOriginStore
  /** 见过的密钥 id → 名称, 记会话来源时带上 */
  private readonly keyNames = new Map<string, string>()
  private backfillRunning = false
  // SSE client -> owning key, when it connected and which accounts it covers ('*' = all; today's stream is unfiltered)
  private readonly sseClients = new Map<ServerResponse, SseClient>()
  private readonly tickets = new Map<string, { keyId: string; expiresAt: number }>()
  private readonly sseHistory: Array<{ id: string; payload: string; at: number }> = []
  private sseSeq = 0
  private deltaSeq = 0
  // Snapshots fire on every workspace change; coalesce them and drop message bodies
  // (REST clients read messages from the messages endpoints).
  private pendingSnapshot: MobileWorkspaceSnapshot | null = null
  private snapshotTimer: ReturnType<typeof setTimeout> | null = null
  private readonly unsubscribeEvents?: () => void
  // Last relayed Hark activity per account|project and text per streaming message, so repeats are dropped
  private readonly relayActivity = new Map<string, string>()
  private readonly relayDelta = new Map<string, string>()
  // account|project -> status text shown when its reply settled. Hark's sync stream can keep
  // reporting that line as busy after the turn ended; drop it until something new happens.
  private readonly relaySettled = new Map<string, string>()
  // REST sends still owed a webhook run.started / run.failed, by replyTo
  private readonly runs = new RunTracker()

  dispose(): void {
    this.unsubscribeEvents?.()
    this.webhooks?.setLiveCheck?.(null)
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer)
    this.snapshotTimer = null
    for (const client of this.sseClients.keys()) {
      try {
        client.end()
      } catch {
        /* ignore */
      }
    }
    this.sseClients.clear()
  }

  /** Close every SSE stream belonging to a revoked key immediately. */
  closeKeyStreams(keyId: string): void {
    for (const [client, info] of this.sseClients) {
      if (info.keyId !== keyId) continue
      try {
        client.end()
      } catch {
        /* ignore */
      }
      this.sseClients.delete(client)
    }
  }

  constructor(options: RestApiOptions) {
    this.version = options.version
    this.mode = options.mode ?? 'web'
    this.describeNode = options.describeNode
    this.getSnapshot = options.getSnapshot
    this.invokeIpc = options.invokeIpc
    this.authenticateKey = options.authenticateKey
    this.onRequest = options.onRequest
    this.onUsage = options.onUsage
    this.isKeyActive = options.isKeyActive
    this.applyWorkspaceMetadata = options.applyWorkspaceMetadata
    this.applyAccountStatus = options.applyAccountStatus
    this.quotaListAccountMs = options.quotaListAccountMs ?? QUOTA_LIST_ACCOUNT_MS
    this.quotaNow = options.quotaNow ?? Date.now
    this.followIdleGraceMs = options.followIdleGraceMs ?? FOLLOW_IDLE_GRACE_MS
    this.followRetryMs = options.followRetryMs ?? REPLY_POLL_RETRY_MS
    this.followErrorMaxMs = options.followErrorMaxMs ?? FOLLOW_ERROR_MAX_MS
    this.webhooks = options.webhooks
    this.chatLog = options.chatLog
    this.sessionOrigins = options.sessionOrigins
    this.loaiAliases = options.loaiAliases ?? new LoaiAliasStore()
    this.webhooks?.setLiveCheck?.((accountId) => this.hasLiveSubscriber(accountId))
    this.corsOrigins = (process.env['BOTARK_API_CORS_ORIGIN']?.trim() || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
    // Managed keys stay authoritative for bk_ credentials. The env bootstrap
    // token (BOTARK_API_TOKEN / BOTARK_API_TOKEN_FILE) is an additional,
    // operator-held identity for local direct access: it only exists when
    // the operator explicitly configures it, so default deployments are
    // unchanged. It exists because a headless VPS deployment may have no
    // plaintext site password and no managed-key plaintext on the host,
    // which otherwise leaves the local operator with no supported way in.
    const token = readApiToken(options.apiToken)
    if (token !== undefined && token.length < 16) {
      throw new Error('[api] BOTARK_API_TOKEN must be at least 16 characters')
    }
    this.tokenHash = token ? sha256(token) : null
    this.unsubscribeEvents = options.subscribeEvents?.((event) => this.broadcastSse(event))
  }

  /**
   * Relay Hark's own live events (main-process `bothub:hark:event`) onto the REST stream.
   * The renderer only folds them into the coalesced snapshot, so REST clients never saw the
   * per-step activity (thinking / tool calls) or the streaming reply text of a project.
   * - `activity` -> `activity` {accountId, projectId, busy, text}
   * - `stream`   -> `message_delta` {accountId, projectId, messageId, text (full text so far), tools, done}
   */
  relayHarkEvent(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return
    const event = raw as Record<string, unknown>
    const accountId = stringValue(event['accountId'])
    if (!accountId) return
    this.noteRunFragment(event)
    if (event['type'] === 'activity') {
      const projectId = stringValue(event['conversationId'])
      const busy = event['busy'] === true
      const text = busy ? stringValue(event['activityText']).slice(0, 200) : ''
      const settledKey = accountId + '|' + projectId
      const stale = this.relaySettled.get(settledKey)
      if (busy && stale !== undefined && (text === '' || text === stale)) return
      this.relaySettled.delete(settledKey)
      this.relayActivityState(accountId, projectId, busy, text)
      return
    }
    if (event['type'] !== 'stream') return
    const projectId = stringValue(event['sessionId'])
    const messageId = stringValue(event['messageId'])
    if (!projectId || !messageId || messageId === 'hark_timeout') return
    const done = event['done'] === true
    const text = typeof event['text'] === 'string' ? event['text'] : ''
    const tools = Array.isArray(event['tools']) ? event['tools'] : undefined
    const key = accountId + '|' + messageId
    const fingerprint = JSON.stringify([text, tools ?? null, done])
    if (this.relayDelta.get(key) === fingerprint) return
    this.relayDelta.set(key, fingerprint)
    if (this.relayDelta.size > 200) this.relayDelta.delete(this.relayDelta.keys().next().value!)
    if (text || tools?.length || done) {
      const botId = stringValue(event['conversationId'])
      this.writeSse({
        type: 'message_delta',
        accountId,
        projectId,
        ...(botId ? { botId } : {}),
        messageId,
        text,
        full: true,
        done,
        ...(tools?.length ? { tools } : {})
      })
    }
    const settledKey = accountId + '|' + projectId
    if (done) {
      this.relayDelta.delete(key)
      const shown = this.relayActivity.get(settledKey)
      this.relaySettled.set(settledKey, shown ? shown.slice(1) : '')
      if (this.relaySettled.size > 200) this.relaySettled.delete(this.relaySettled.keys().next().value!)
      this.relayActivityState(accountId, projectId, false, '')
    } else {
      this.relaySettled.delete(settledKey)
    }
  }

  /**
   * webhook run.started on the first upstream fragment of a REST send: Hark's pollReply watch tags
   * thinking (busy activity) and text / tool stream events of its own reply with `replyTo`; the reply's
   * own id (hark_<responseMessageId>) matches too. An empty `done` stream (error-only reply, timeout
   * marker) is no fragment, so a failed run never reports started first.
   */
  private noteRunFragment(event: Record<string, unknown>): void {
    const fragment =
      event['type'] === 'activity'
        ? event['busy'] === true && Boolean(stringValue(event['activityText']))
        : event['type'] === 'stream' &&
          Boolean((typeof event['text'] === 'string' && event['text'].trim()) || (Array.isArray(event['tools']) && event['tools'].length))
    if (!fragment) return
    const replyTo = stringValue(event['replyTo'])
    const messageId = stringValue(event['messageId'])
    if (replyTo) this.runStarted(replyTo)
    else if (messageId && messageId !== 'hark_timeout') this.runStarted(rawId(messageId))
  }

  private runStarted(replyTo: string): void {
    const run = this.runs.start(replyTo)
    if (!run) return
    // Never let a webhook problem break the live relay or the reply watcher
    try {
      void this.webhooks?.runStarted(run.keyId, run)?.catch(() => undefined)
    } catch {
      /* ignore */
    }
  }

  /** webhook run.failed for a send whose run never started; quota_limit waits briefly for a quota snapshot. */
  private async runFailed(replyTo: string, reason: RunFailedReason, error: string): Promise<boolean> {
    const run = this.runs.fail(replyTo)
    if (!run) return false
    let quota: RunQuota | null = null
    if (reason === 'quota_limit') {
      const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), RUN_QUOTA_WAIT_MS).unref?.())
      quota = await Promise.race([
        this.harkRpc({ accountId: run.accountId, op: 'call', method: 'GET', path: '/billing/summary' }).then(quotaFromHarkSummary, () => null),
        timeout
      ])
    }
    try {
      await this.webhooks?.runFailed(run.keyId, { ...run, reason, error, quota })
    } catch {
      /* the caller still sends message.completed */
    }
    return true
  }

  private relayActivityState(accountId: string, projectId: string, busy: boolean, text: string): void {
    const key = accountId + '|' + projectId
    const state = (busy ? '1' : '0') + text
    if (this.relayActivity.get(key) === state) return
    // An idle report for an account we never saw busy carries nothing new
    if (!busy && !this.relayActivity.has(key)) return
    if (busy) this.relayActivity.set(key, state)
    else this.relayActivity.delete(key)
    this.writeSse({
      type: 'activity',
      accountId,
      ...(projectId ? { projectId, conversationId: projectId } : {}),
      busy,
      ...(text ? { text } : {}),
      at: Date.now()
    })
  }

  private ssePayload(event: unknown): string {
    const type =
      event && typeof event === 'object' && typeof (event as Record<string, unknown>)['type'] === 'string'
        ? String((event as Record<string, unknown>)['type'])
        : 'message'
    const id = 'evt_' + (++this.sseSeq).toString(36) + randomBytes(4).toString('hex')
    const data =
      type === 'message_delta' && event && typeof event === 'object'
        ? { ...(event as Record<string, unknown>), seq: ++this.deltaSeq }
        : event
    const payload = 'id: ' + id + '\nevent: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n'
    const now = Date.now()
    this.sseHistory.push({ id, payload, at: now })
    const cutoff = now - 5 * 60_000
    while (this.sseHistory.length > 0 && this.sseHistory[0]!.at < cutoff) this.sseHistory.shift()
    // Streaming deltas can produce thousands of events in five minutes; cap the replay buffer too.
    if (this.sseHistory.length > SSE_HISTORY_MAX) this.sseHistory.splice(0, this.sseHistory.length - SSE_HISTORY_MAX)
    return payload
  }

  private broadcastSse(event: unknown): void {
    if (event && typeof event === 'object' && (event as Record<string, unknown>)['type'] === 'snapshot') {
      this.pendingSnapshot = (event as { snapshot: MobileWorkspaceSnapshot }).snapshot
      if (this.snapshotTimer) return
      this.snapshotTimer = setTimeout(() => {
        this.snapshotTimer = null
        const snapshot = this.pendingSnapshot
        this.pendingSnapshot = null
        if (snapshot) this.writeSse({ type: 'snapshot', snapshot: slimSnapshot(snapshot) })
      }, SSE_SNAPSHOT_COALESCE_MS)
      this.snapshotTimer.unref?.()
      return
    }
    this.writeSse(event)
  }

  private writeSse(event: unknown): void {
    const payload = this.ssePayload(event)
    for (const [client, { keyId }] of this.sseClients) {
      if (this.isKeyActive && !this.isKeyActive(keyId)) {
        try {
          client.end()
        } catch {
          /* ignore */
        }
        this.sseClients.delete(client)
        continue
      }
      try {
        client.write(payload)
      } catch {
        this.sseClients.delete(client)
      }
    }
  }

  private openEvents(req: IncomingMessage, res: ServerResponse, keyId: string, lastEventId?: string, accounts: SseClient['accounts'] = '*'): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    })
    res.write('retry: 3000\n\n')
    const snapshot = this.getSnapshot()
    if (snapshot) res.write('id: snapshot\nevent: snapshot\ndata: ' + JSON.stringify({ type: 'snapshot', snapshot: slimSnapshot(snapshot) }) + '\n\n')
    const since = lastEventId ? this.sseHistory.findIndex((item) => item.id === lastEventId) : -1
    // Replay only when resuming with Last-Event-ID; fresh connections rely on the snapshot
    const replay = since >= 0 ? this.sseHistory.slice(since + 1) : []
    for (const item of replay) res.write(item.payload)
    this.sseClients.set(res, { keyId, since: Date.now(), accounts })
    const heartbeat = setInterval(() => {
      if (this.isKeyActive && !this.isKeyActive(keyId)) {
        try {
          res.end()
        } catch {
          /* ignore */
        }
        this.sseClients.delete(res)
        clearInterval(heartbeat)
        return
      }
      try {
        res.write(': ping\n\n')
      } catch {
        this.sseClients.delete(res)
      }
    }, 20_000)
    heartbeat.unref?.()
    const cleanup = (): void => {
      clearInterval(heartbeat)
      this.sseClients.delete(res)
    }
    req.on('close', cleanup)
    req.on('error', cleanup)
    res.on('close', cleanup)
  }

  /**
   * A live SSE client already receives this account's events, so callbacks can be skipped. Live means
   * connected for at least SSE_LIVE_GRACE_MS and the stream is still writable (a failed write or
   * heartbeat drops the client from the map). A tab in the background still counts: the page is open.
   */
  hasLiveSubscriber(accountId: string, now = Date.now()): boolean {
    for (const [client, info] of this.sseClients) {
      if (now - info.since < SSE_LIVE_GRACE_MS) continue
      if (client.writableEnded || client.destroyed) continue
      if (this.isKeyActive && !this.isKeyActive(info.keyId)) continue
      if (info.accounts === '*' || info.accounts.has(accountId)) return true
    }
    return false
  }

  private issueTicket(keyId: string): { ticket: string; expiresAt: number } {
    const now = Date.now()
    for (const [ticket, item] of this.tickets) if (item.expiresAt <= now) this.tickets.delete(ticket)
    const ticket = 'tk_' + randomBytes(24).toString('base64url')
    const expiresAt = now + 60_000
    this.tickets.set(ticket, { keyId, expiresAt })
    return { ticket, expiresAt }
  }

  private ticketIdentity(ticket: string | null): ApiKeyIdentity | null {
    if (!ticket) return null
    const item = this.tickets.get(ticket)
    if (!item || item.expiresAt <= Date.now()) {
      if (item) this.tickets.delete(ticket)
      return null
    }
    return { id: item.keyId, name: 'events ticket' }
  }

  private webhookService(): WebhookService {
    if (!this.webhooks) throw new ApiError(503, 'webhook_unavailable', '当前运行模式不支持回调')
    return this.webhooks
  }

  private applyCors(req: IncomingMessage, res: ServerResponse): void {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : ''
    const allowed = this.corsOrigins.find((item) => item === '*' || item === origin)
    if (!allowed) return
    res.setHeader('Access-Control-Allow-Origin', allowed === '*' ? '*' : origin)
    res.setHeader('Vary', 'Origin')
  }

  get enabled(): boolean {
    return this.tokenHash !== null || Boolean(this.authenticateKey)
  }

  private authenticate(req: IncomingMessage): ApiKeyIdentity | null {
    const supplied = tokenFromRequest(req)
    if (!supplied) return null
    // Managed keys first. A revoked managed key still matches nothing: it
    // only authenticates below if it happens to equal the operator's env
    // token, which is a separate secret the operator chose.
    if (this.authenticateKey) {
      const identity = this.authenticateKey(supplied)
      if (identity) return identity
    }
    if (!this.tokenHash) return null
    const digest = sha256(supplied)
    if (digest.length !== this.tokenHash.length || !timingSafeEqual(digest, this.tokenHash)) return null
    return { id: 'env-bootstrap', name: 'Environment bootstrap token' }
  }

  /**
   * Pull recent history (retention window) for every Hark/Loai account into
   * the chat-log cache. Snapshot ingest covers live traffic; this covers
   * restarts and conversations nobody opened. Counts only, never content.
   */
  async backfillChatLog(): Promise<{ accounts: number; projects: number; ingested: number; errors: number }> {
    if (!this.chatLog || this.backfillRunning) {
      return { accounts: 0, projects: 0, ingested: 0, errors: 0 }
    }
    this.backfillRunning = true
    let accounts = 0
    let projects = 0
    let ingested = 0
    let errors = 0
    try {
      const snapshot = this.getSnapshot()
      if (!snapshot) return { accounts, projects, ingested, errors }
      ingested += this.chatLog.ingestSnapshot(snapshot)
      const cutoff = Date.now() - this.chatLog.retentionDays * 24 * 60 * 60 * 1000
      const botOf = (accountId: string) => snapshot.bots.find((bot) => bot.activeAccountId === accountId)
      const groupNameOf = (bot: (typeof snapshot.bots)[number] | undefined) =>
        bot ? snapshot.groups.find((g) => g.id === bot.groupId)?.name : undefined
      for (const account of Object.values(snapshot.accounts)) {
        const bot = botOf(account.id)
        const base = {
          accountId: account.id,
          platformId: account.platformId,
          botId: bot?.id,
          botName: bot?.name,
          groupId: bot?.groupId,
          groupName: groupNameOf(bot)
        }
        try {
          if (account.platformId === 'hark') {
            accounts += 1
            const data = await this.harkRpc({ accountId: account.id, op: 'listConversations' })
            const rows = parseHarkConversations(data)
              .map((project) => normalizeProject(project as unknown as Record<string, unknown>))
              .filter((project) => !project['archivedAt'] && activityMs(project) >= cutoff)
              .sort((a, b) => activityMs(b) - activityMs(a))
              .slice(0, 30)
            for (const project of rows) {
              try {
                const history = await this.harkRpc({
                  accountId: account.id,
                  op: 'conversationMessages',
                  conversationId: stringValue(project['id'])
                })
                const records: ChatLogRecord[] = normalizeHarkMessages(history).flatMap((message) => {
                  const createdAt = typeof message['createdAt'] === 'number' ? message['createdAt'] : null
                  if (!createdAt || createdAt < cutoff) return []
                  return [{
                    ...base,
                    id: stringValue(message['id']),
                    sessionId: stringValue(project['id']),
                    sessionTitle: stringValue(project['title']) || undefined,
                    role: message['role'] === 'user' ? ('user' as const) : ('assistant' as const),
                    text: stringValue(message['text']),
                    createdAt,
                    ...(Array.isArray(message['toolCalls']) ? { tools: message['toolCalls'] as unknown[] } : {}),
                    ...(Array.isArray(message['media']) ? { media: message['media'] as unknown[] } : {})
                  }]
                })
                projects += 1
                ingested += this.chatLog.ingest(records)
              } catch {
                errors += 1
              }
            }
          } else if (account.platformId.startsWith('meta-')) {
            accounts += 1
            await this.ensureLoaiSignedIn(account.id, bot?.id)
            const rows = (await this.invokeIpc(platformChannels().listSessions, [account.id])) as Array<
              Record<string, unknown>
            >
            const sessions = (Array.isArray(rows) ? rows : [])
              .filter((row) => row['archived'] !== true && stringValue(row['id']))
              .filter((row) => (typeof row['updatedAtMs'] === 'number' ? row['updatedAtMs'] : 0) >= cutoff)
              .sort((a, b) => Number(b['updatedAtMs'] ?? 0) - Number(a['updatedAtMs'] ?? 0))
              .slice(0, 30)
            for (const session of sessions) {
              try {
                const history = (await this.invokeIpc(platformChannels().loadSessionHistory, [
                  account.id,
                  stringValue(session['id'])
                ])) as Array<Record<string, unknown>>
                const records: ChatLogRecord[] = (Array.isArray(history) ? history : []).flatMap((row) => {
                  const createdAt = typeof row['createdAt'] === 'number' ? row['createdAt'] : null
                  if (!stringValue(row['id']) || !createdAt || createdAt < cutoff) return []
                  return [{
                    ...base,
                    id: stringValue(row['id']),
                    sessionId: stringValue(session['id']),
                    sessionTitle: stringValue(session['title']) || undefined,
                    role: row['role'] === 'user' ? ('user' as const) : ('assistant' as const),
                    text: typeof row['text'] === 'string' ? row['text'] : '',
                    createdAt
                  }]
                })
                projects += 1
                ingested += this.chatLog.ingest(records)
              } catch {
                errors += 1
              }
            }
          }
        } catch {
          errors += 1
        }
      }
      this.chatLog.prune()
      return { accounts, projects, ingested, errors }
    } finally {
      this.backfillRunning = false
    }
  }

  private snapshot(): MobileWorkspaceSnapshot {
    const snapshot = this.getSnapshot()
    if (!snapshot) throw new ApiError(503, 'workspace_not_synced', '工作区尚未同步，请先打开一次 BotArk Web 管理界面')
    return snapshot
  }

  private assertNotLocallyLocked(accountId: string): void {
    if (!accountId || !isRemoteLockEnforced()) return
    let snap: MobileWorkspaceSnapshot | null = null
    try { snap = this.getSnapshot() } catch { snap = null }
    if (isAccountLockedForRemote(snap, accountId)) {
      throw new ApiError(403, LOCAL_ONLY_ERROR_CODE, LOCAL_ONLY_MESSAGE)
    }
  }

  private findAccount(snapshot: MobileWorkspaceSnapshot, accountId: string): Record<string, unknown> {
    const account = snapshot.accounts[accountId] as unknown as Record<string, unknown> | undefined
    if (!account) throw new ApiError(404, 'account_not_found', '账号不存在')
    return account
  }

  private findBot(snapshot: MobileWorkspaceSnapshot, botId: string): Record<string, unknown> {
    const bot = snapshot.bots.find((item) => item.id === botId) as unknown as Record<string, unknown> | undefined
    if (!bot) throw new ApiError(404, 'bot_not_found', 'Bot 不存在')
    return bot
  }

  /** 一个账号各会话的实时状态; 取不到给空表 */
  private async harkStatuses(accountId: string): Promise<Record<string, string>> {
    try {
      return parseHarkStatuses(await this.harkRpc({ accountId, op: 'conversationStatus' }))
    } catch {
      return {}
    }
  }

  private async harkRpc(request: Record<string, unknown>): Promise<unknown> {
    const response = (await this.invokeIpc('bothub:hark:rpc', [request])) as HarkRpcResponse | null
    if (response && response.ok !== true && (response.status === 403 || /Hark API error 403/.test(response.message ?? ''))) {
      // Hark 的 403 多半是出口 IP 被拦 (和登录时的 IP 对不上 / 节点被封), 换一个可用 IP 通常就好
      throw new ApiError(403, 'hark_forbidden', 'Hark 拒绝了请求 (403), 多半是这个账号的出口 IP 被拦了, 换一个可用 IP 再试')
    }
    if (!response || response.ok !== true) {
      const status = typeof response?.status === 'number' && response.status >= 400 ? response.status : 502
      throw new ApiError(status, response?.code || 'platform_error', response?.message || 'Hark 平台请求失败')
    }
    return response.data
  }

  private async ensureLoaiSignedIn(accountId: string, botId?: string | null): Promise<void> {
    const status = (await this.invokeIpc(MUSE_CHANNELS.ensure, [
      { botId: botId ?? 'loai', accountId }
    ])) as Record<string, unknown> | null
    if (!status || status['signedIn'] !== true) {
      throw new ApiError(409, 'loai_signed_out', 'Loai 账号未登录，请先在 Web 客户端完成登录')
    }
  }

  private async sendMessage(
    accountId: string,
    botId: string | null,
    projectId: string | null,
    text: string,
    timezone?: string,
    keyId?: string,
    notify = true,
    media: RestMessageMedia[] = []
  ): Promise<Record<string, unknown>> {
    this.assertNotLocallyLocked(accountId)
    const account = this.findAccount(this.snapshot(), accountId)
    const platform = accountPlatform(account)
    if (platform === 'meta-muse') {
      const result = await this.sendLoaiMessage(accountId, botId, projectId, text, keyId, notify, media)
      this.noteOrigin(accountId, stringValue(result['sessionId']), 'message', keyId)
      return result
    }
    if (platform !== 'hark') {
      throw new ApiError(501, 'platform_not_supported', '当前 REST API 发送接口支持 Hark 与 Loai；其他平台请使用 Web 客户端')
    }
    const result = await this.sendHarkMessage(accountId, botId, projectId, text, timezone, keyId, notify, media)
    this.noteOrigin(accountId, stringValue(result['projectId']), 'message', keyId)
    return result
  }

  /** 这条会话经 REST 建出或发过消息: 记下来源, 界面据此加「API 驱动」标记 */
  private noteOrigin(accountId: string, sessionId: string, via: SessionOriginVia, keyId?: string): void {
    if (!this.sessionOrigins || !accountId || !sessionId || !keyId) return
    try {
      this.sessionOrigins.recordApi({ accountId, sessionId, via, keyId, keyName: this.keyNames.get(keyId) })
    } catch (error) {
      console.error('[rest] session origin record failed', error instanceof Error ? error.message : error)
    }
  }

  private loaiBegin(accountId: string, ids: Array<string | null | undefined>): string[] {
    const keys = [...new Set(ids.filter((id): id is string => Boolean(id)).map((id) => accountId + ':' + id))]
    for (const key of keys) {
      this.loaiInflight.set(key, (this.loaiInflight.get(key) ?? 0) + 1)
      this.loaiSettled.delete(key)
    }
    return keys
  }

  /** 一条在途发送结束; settled = 回复已收齐 (会话确定空闲), 否则只撤掉 working, 不报 idle */
  private loaiEnd(keys: string[], settled: boolean, extra: Array<string | null | undefined> = [], accountId = ''): void {
    const all = [...keys]
    for (const id of extra) if (id && accountId && !all.includes(accountId + ':' + id)) all.push(accountId + ':' + id)
    for (const key of all) {
      const left = (this.loaiInflight.get(key) ?? 0) - (keys.includes(key) ? 1 : 0)
      if (left > 0) {
        this.loaiInflight.set(key, left)
        continue
      }
      this.loaiInflight.delete(key)
      this.loaiSettled.delete(key)
      if (!settled) continue
      this.loaiSettled.add(key)
      if (this.loaiSettled.size > LOAI_SETTLED_MAX) {
        const oldest = this.loaiSettled.values().next().value
        if (oldest !== undefined) this.loaiSettled.delete(oldest)
      }
    }
  }

  /** Loai 会话 (或 loai_new_ 别名) 的状态: 在途 working, 本进程确认收齐 idle, 其余不知道 (undefined) */
  private loaiStatus(accountId: string, id: string): 'working' | 'idle' | undefined {
    const key = accountId + ':' + id
    if ((this.loaiInflight.get(key) ?? 0) > 0) return 'working'
    return this.loaiSettled.has(key) ? 'idle' : undefined
  }

  /**
   * Loai send for REST dispatch (HX-AIOA): ensure the session, then run
   * chat.stream in the background — it only settles when the reply is
   * collected, so the HTTP response returns accepted immediately like Hark
   * and the reply arrives over SSE / webhook complete with replyTo set.
   */
  private async sendLoaiMessage(
    accountId: string,
    botId: string | null,
    projectId: string | null,
    text: string,
    keyId?: string,
    notify = true,
    media: RestMessageMedia[] = []
  ): Promise<Record<string, unknown>> {
    const snapshot = this.snapshot()
    const bot = botId ? this.findBot(snapshot, botId) : null
    const sessionId =
      (projectId ? (isLoaiAlias(projectId) ? this.loaiAliases.resolve(projectId) : projectId) : null) ||
      (bot && !projectId ? stringValue(bot['activeSessionId']) || null : null)
    const status = (await this.invokeIpc(MUSE_CHANNELS.ensure, [
      { botId: botId ?? 'loai', accountId }
    ])) as Record<string, unknown> | null
    if (!status || status['signedIn'] !== true) {
      throw new ApiError(409, 'loai_signed_out', 'Loai 账号未登录，请先在 Web 客户端完成登录')
    }
    const messageId = 'loai_' + randomBytes(8).toString('hex')
    const botKey = botId ?? accountId
    const items: Array<Record<string, unknown>> = [
      ...(text ? [{ type: 'text', text }] : []),
      ...media.map((item) => ({
        type: 'image',
        mime_type: item.mimeType,
        data_base64: item.dataBase64,
        filename: item.name
      }))
    ]
    this.recordTokenUsage(keyId, text, null)
    this.broadcastSse({
      type: 'message',
      botId: botKey,
      message: { id: messageId, botId: botKey, accountId, role: 'user', text, createdAt: Date.now() }
    })
    const hasWebhook = Boolean(keyId && notify && this.webhooks?.hasActive(keyId))
    if (hasWebhook && keyId) {
      this.runs.track({ keyId, replyTo: messageId, botId: botKey, accountId, projectId: sessionId ?? '' })
    }
    // 在途期间 /projects 对会话与 loai_new_ 别名都报 working; 结束 (成功或出错) 时撤掉
    const inflight = this.loaiBegin(accountId, [sessionId, projectId])
    void (async () => {
      let replySessionId = ''
      let ended = false
      try {
        const result = (await this.invokeIpc(MUSE_CHANNELS.rpc, [
          {
            accountId,
            method: 'chat.stream',
            conversationId: botKey,
            params: {
              ...(sessionId ? { session_id: sessionId } : {}),
              items
            }
          }
        ])) as Record<string, unknown> | null
        const replyText =
          stringValue(result?.['text']) || stringValue(result?.['reply']) || stringValue(result?.['display_text'])
        replySessionId = stringValue(result?.['session_id']) || sessionId || ''
        if (isLoaiAlias(projectId) && replySessionId) this.loaiAliases.map(accountId, projectId, replySessionId)
        // 新会话由这第一条消息建出: 真实会话 id 到这里才知道, 补记来源 (占位别名来自 POST /projects 即算建项目)
        if (replySessionId) this.noteOrigin(accountId, replySessionId, isLoaiAlias(projectId) ? 'project' : 'message', keyId)
        if (!replyText) throw new Error('Loai 已收到消息，但等待超时仍没有回复')
        this.runStarted(messageId)
        // chat.stream 只在回复收齐后返回: 这一回合到此结束, 先撤 working 再投 final, 下游收到 final 后查到的就是 idle
        this.loaiEnd(inflight, true, [replySessionId], accountId)
        ended = true
        const replyId = stringValue(result?.['assistant_message_id']) || 'loai_reply_' + randomBytes(6).toString('hex')
        this.broadcastSse({
          type: 'message',
          botId: botKey,
          message: {
            id: replyId,
            botId: botKey,
            accountId,
            role: 'bot',
            text: replyText,
            replyTo: messageId,
            createdAt: Date.now()
          }
        })
        if (keyId && notify) {
          this.webhooks?.complete(keyId, {
            botId: botKey,
            accountId,
            projectId: replySessionId,
            messageId: replyId,
            replyTo: messageId,
            status: 'done',
            error: null,
            preview: replyText.slice(0, 200),
            toolCalls: 0,
            final: true
          })
          const estimated = Math.max(1, Math.ceil(replyText.length / 4))
          this.onUsage?.(keyId, { promptTokens: 0, completionTokens: estimated, totalTokens: estimated, estimated: true })
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        // 出错不等于 Loai 那边确定空闲: 只撤 working, 不报 idle (不伪造空闲)
        if (!ended) this.loaiEnd(inflight, false)
        if (hasWebhook) {
          await this.runFailed(messageId, classifyRunFailure({ message }), message).catch(() => false)
        }
        if (keyId && notify) {
          // 本次发送到此结束, 下游据 final 收口; 等不到回复 / 连接断了投 interrupted (回合是否结束不明), 其余 error (同 #111)
          this.webhooks?.complete(keyId, {
            botId: botKey,
            accountId,
            projectId: replySessionId || sessionId || '',
            messageId: 'api-reply',
            replyTo: messageId,
            status: LOAI_UNSETTLED_RE.test(message) ? 'interrupted' : 'error',
            error: message,
            preview: '',
            toolCalls: 0,
            final: true
          })
        }
        this.broadcastSse({
          type: 'message',
          botId: botKey,
          message: {
            id: 'loai_error_' + randomBytes(6).toString('hex'),
            botId: botKey,
            accountId,
            role: 'bot',
            text: '',
            error: message,
            replyTo: messageId,
            createdAt: Date.now()
          }
        })
      }
    })()
    return {
      ok: true,
      accepted: true,
      accountId,
      projectId: sessionId,
      sessionId,
      messageId,
      idempotencyKey: null
    }
  }

  private async sendHarkMessage(
    accountId: string,
    botId: string | null,
    projectId: string | null,
    text: string,
    timezone?: string,
    keyId?: string,
    notify = true,
    media: RestMessageMedia[] = []
  ): Promise<Record<string, unknown>> {
    const snapshot = this.snapshot()
    let targetProject = projectId
    if (!targetProject && botId) {
      const bot = this.findBot(snapshot, botId)
      targetProject = stringValue(bot['activeSessionId']) || null
    }
    if (!targetProject) {
      const main = (await this.harkRpc({
        accountId,
        op: 'mainConversation',
        ...(timezone ? { timezone } : {})
      })) as Record<string, unknown>
      targetProject = stringValue(main['conversationId']) || null
    }
    if (!targetProject) throw new ApiError(502, 'project_not_found', '无法确定 Hark 主会话')
    // 发送前已有的消息: 首条回复只认这之后的, 免得会话里正忙着别的回合时把上一条旧回复当成这次的
    const before = await this.priorIds(accountId, targetProject)
    const data = (await this.harkRpc({
      accountId,
      op: 'sendMessage',
      conversationId: targetProject,
      text,
      // The sendMessage op uploads these with uploadHarkAttachment into targetProject, then sends them as attachments
      ...(media.length ? { attachments: media } : {}),
      ...(timezone ? { timezone } : {})
    })) as Record<string, unknown>
    this.recordTokenUsage(keyId, text, data)
    const responseMessageId = stringValue(data['responseMessageId']) || null
    this.broadcastSse({
      type: 'message',
      botId: botId ?? targetProject,
      message: {
        id: responseMessageId || 'api-sent',
        botId: botId ?? targetProject,
        accountId,
        role: 'user',
        text,
        createdAt: Date.now()
      }
    })
    this.scheduleReplyPoll(accountId, targetProject, botId, responseMessageId, keyId, notify, before)
    return {
      ok: true,
      accepted: true,
      accountId,
      projectId: targetProject,
      messageId: responseMessageId,
      idempotencyKey: stringValue(data['idempotencyKey']) || null
    }
  }

  private recordTokenUsage(keyId: string | undefined, text: string, result: unknown): void {
    if (!keyId || !this.onUsage) return
    const exact = findTokenUsage(result)
    const estimatedPrompt = Math.max(1, Math.ceil(text.length / 4))
    this.onUsage(keyId, {
      promptTokens: exact?.promptTokens ?? estimatedPrompt,
      completionTokens: exact?.completionTokens ?? 0,
      totalTokens: exact?.totalTokens ?? estimatedPrompt,
      estimated: !exact
    })
  }

  /** 会话里已有消息的 id (两种写法), 取不到返回空 (退回旧行为)。 */
  private async priorIds(accountId: string, conversationId: string): Promise<string[]> {
    try {
      const data = (await this.harkRpc({ accountId, op: 'conversationMessages', conversationId })) as Record<string, unknown>
      return Array.isArray(data['messages']) ? seenIds(data['messages'] as RawMessage[]) : []
    } catch {
      return []
    }
  }

  private scheduleReplyPoll(
    accountId: string,
    projectId: string,
    botId: string | null,
    responseMessageId: string | null,
    keyId?: string,
    notify = true,
    before: string[] = []
  ): void {
    if (!keyId) return
    const hasWebhook = notify && this.webhooks?.hasActive(keyId)
    if (this.sseClients.size === 0 && !hasWebhook) return
    const bot = botId ?? projectId
    const replyTo = responseMessageId || ''
    // Track before the first poll: its live fragments reach relayHarkEvent while pollReply is still waiting
    if (notify && hasWebhook && replyTo) this.runs.track({ keyId, replyTo, botId: bot, accountId, projectId })
    // Upstream failed before any fragment of this run: run.failed (once). The caller still sends message.completed.
    const failed = (reason: RunFailedReason, error: string): Promise<boolean> =>
      notify && hasWebhook && replyTo ? this.runFailed(replyTo, reason, error) : Promise.resolve(false)
    const finish = (status: 'done' | 'error' | 'interrupted', messageId: string, preview: string, error: string | null, toolCalls: number, final = false): void => {
      if (!notify) return
      this.webhooks?.complete(keyId, {
        botId: bot,
        accountId,
        projectId,
        messageId,
        replyTo: responseMessageId || '',
        status,
        error,
        preview,
        toolCalls,
        final
      })
    }
    const publish = (reply: Record<string, unknown>): void => {
      const text = stringValue(reply['content']) || stringValue(reply['text'])
      const messageId = PREFIX_HARK + rawId(stringValue(reply['id']) || 'api-reply')
      const replyError = stringValue(reply['error'])
      this.broadcastSse({ type: 'message', botId: bot, message: { id: messageId, botId: bot, accountId, role: 'bot', text, ...mediaOf(reply), createdAt: Date.now() } })
      const tools = Array.isArray(reply['tools']) ? reply['tools'].length : Array.isArray(reply['toolCalls']) ? reply['toolCalls'].length : 0
      finish(replyError ? 'error' : 'done', messageId, text.slice(0, 200), replyError || null, tools)
      const estimated = Math.max(1, Math.ceil(text.length / 4))
      this.onUsage?.(keyId, { promptTokens: 0, completionTokens: estimated, totalTokens: estimated, estimated: true })
    }
    const poll = (extra: Record<string, unknown>): Promise<Record<string, unknown>> =>
      this.harkRpc({ accountId, op: 'pollReply', conversationId: projectId, ...(botId ? { botId } : {}), timeoutMs: REPLY_POLL_MS, ...extra }) as Promise<Record<string, unknown>>
    const idle = async (): Promise<boolean | null> => {
      try {
        return parseHarkStatuses(await this.harkRpc({ accountId, op: 'conversationStatus' }))[projectId] !== 'working'
      } catch {
        return null
      }
    }
    void (async () => {
      const start = Date.now()
      let deadline = start + REPLY_WATCH_MAX_MS
      let errors = 0
      // One pollReply waits up to 45s; keep waiting until the reply settles or the cap hits, never report a partial reply as done
      // 30 分钟还没首条回复但 Hark 仍在跑这个会话: 接着等, 最长 FOLLOW_MAX_MS
      const more = async (): Promise<boolean> => {
        if (Date.now() < deadline) return true
        if (Date.now() - start >= FOLLOW_MAX_MS || (await idle()) !== false) return false
        deadline = Date.now() + REPLY_WATCH_MAX_MS
        return true
      }
      while (await more()) {
        let data: Record<string, unknown>
        try {
          data = await poll({ ...(responseMessageId ? { responseMessageId } : {}), ...(before.length ? { afterMessageIds: before } : {}) })
          errors = 0
        } catch (error) {
          errors += 1
          if (errors >= REPLY_POLL_MAX_ERRORS) {
            const message = error instanceof Error ? error.message : String(error)
            const status = error instanceof ApiError ? error.status : undefined
            const code = error instanceof ApiError ? error.code : undefined
            await failed(classifyRunFailure({ status, code, message }), message)
            finish('error', 'api-reply', '', message, 0)
            return
          }
          await new Promise((resolve) => setTimeout(resolve, REPLY_POLL_RETRY_MS))
          continue
        }
        const reply = data['reply'] as Record<string, unknown> | null | undefined
        const replyError = reply ? stringValue(reply['error']) : stringValue(data['error'])
        const text = reply ? stringValue(reply['content']) || stringValue(reply['text']) : ''
        const messageId = stringValue(reply?.['id']) || 'api-reply'
        const jobStatus = reply ? stringValue(reply['jobStatus']) : ''
        const tools = reply && Array.isArray(reply['tools']) ? reply['tools'].length : 0
        // Hark ended the job without any output (usage cap / failure): same as an error-only reply
        const jobFailed = !text && !tools && /^(failed|cost_capped)$/i.test(jobStatus)
        if ((replyError || jobFailed) && !text) {
          const error = replyError || 'Hark job ' + jobStatus
          await failed(classifyRunFailure({ message: error, jobStatus }), error)
          finish('error', messageId, '', error, 0)
          return
        }
        // The whole window passed without the sync connection answering once: upstream unreachable
        const unreachable = !reply && data['unreachable'] && typeof data['unreachable'] === 'object' ? (data['unreachable'] as Record<string, unknown>) : null
        if (unreachable && replyTo && this.runs.pending(replyTo)) {
          const error = stringValue(unreachable['error']) || 'Hark 同步连接不可达'
          const status = typeof unreachable['status'] === 'number' ? unreachable['status'] : undefined
          // A 403 from Hark here is the egress IP being refused, like harkRpc's hark_forbidden; a sync
          // connection that never answered is unreachable unless the error says quota / auth
          const classified = classifyRunFailure({ status, code: status === 403 ? 'hark_forbidden' : undefined, message: error })
          if (await failed(classified === 'other' ? 'upstream_unreachable' : classified, error)) {
            finish('error', 'api-reply', '', error, 0)
            return
          }
        }
        const media = reply ? mediaOf(reply) : {}
        // Fallback when no tagged live fragment reached relayHarkEvent: the first poll that carries output
        if (reply && (text || tools || media.media)) this.runStarted(replyTo)
        // Older pollReply results carry no done flag: treat any text as settled (previous behavior)
        const done = typeof data['done'] === 'boolean' ? data['done'] : Boolean(reply && (text || media.media))
        if (!done || !reply || !(text || media.media)) continue
        publish(reply)
        if (!notify || !hasWebhook) return
        const follow = await this.followReplies(poll, publish, idle, messageId, Array.isArray(data['messages']) ? (data['messages'] as RawMessage[]) : [])
        const lastId = PREFIX_HARK + rawId(follow.cursor)
        // 失联 / 连续轮询出错: 不知道回合是否真的结束, 不能伪装成 done (下游会当空闲重复派单)
        if (follow.ended === 'errors' || follow.ended === 'lost') {
          const why = follow.ended === 'errors' ? '后续回复轮询持续出错: ' + (follow.error || 'unknown') : '后续回复游标丢失, 无法确认回合是否结束'
          finish('interrupted', lastId, '', why, 0, true)
          return
        }
        finish('done', lastId, '', null, 0, true)
        return
      }
      finish('interrupted', 'api-reply', '', '超过 30 分钟仍未回完', 0)
    })()
  }

  /**
   * 首条之后同一回合的回复: 每条落定就 publish (回调一次); 下一条用户消息 (交给下一回合), Hark 确认不再跑这个会话且没新回复, 或盯满 6 小时结束;
   * Hark 还在跑就不按静默结束 (长任务的回复可能隔几十分钟), 取不到会话状态时才按静默 30 分钟算。
   * 空闲要去抖 (连续 FOLLOW_IDLE_CONFIRMS 次 + 宽限窗口, pollReply 报 working 就清零), 过渡回复后的状态抖动不落定 final;
   * 轮询出错 / 认不出游标时退避重试, 坚持不下去才以 errors / lost 结束, 由调用方投 interrupted 而不是 done。
   */
  private async followReplies(
    poll: (extra: Record<string, unknown>) => Promise<Record<string, unknown>>,
    publish: (reply: Record<string, unknown>) => void,
    idle: () => Promise<boolean | null>,
    first: string,
    messages: RawMessage[]
  ): Promise<FollowResult> {
    const end = Date.now() + FOLLOW_MAX_MS
    const grace = this.followIdleGraceMs
    const retryBase = this.followRetryMs
    let cursor = first
    let seen = messages
    let quietSince = Date.now()
    let errors = 0
    let errorSince = 0
    let lastError = ''
    let lostStreak = 0
    let idleStreak = 0
    let idleSince = 0
    while (Date.now() < end) {
      let data: Record<string, unknown>
      try {
        data = await poll({ afterMessageIds: seenIds(seen) })
        errors = 0
        errorSince = 0
      } catch (error) {
        errors += 1
        if (!errorSince) errorSince = Date.now()
        lastError = error instanceof Error ? error.message : String(error)
        if (Date.now() - errorSince >= this.followErrorMaxMs) return { cursor, ended: 'errors', error: lastError }
        await new Promise((resolve) => setTimeout(resolve, Math.min(retryBase * 2 ** (errors - 1), FOLLOW_RETRY_MAX_MS)))
        continue
      }
      const list = Array.isArray(data['messages']) ? (data['messages'] as RawMessage[]) : []
      const reply = data['reply'] as Record<string, unknown> | null | undefined
      const doneId = data['done'] === true && reply ? stringValue(reply['id']) : null
      const basis = list.length ? list : seen
      // No transcript at all (older pollReply / nothing synced yet): no evidence the cursor is lost
      const r = basis.length ? settledAfter(basis, cursor, doneId) : { replies: [] as RawMessage[], user: false, lost: false }
      for (const m of r.replies) {
        publish(m)
        cursor = stringValue(m['id'])
        quietSince = Date.now()
      }
      if (r.user) return { cursor, ended: 'user' }
      if (r.lost) {
        // 这次的消息列表里找不到游标 (分页 / 快照截断): 用上次已知的列表重同步, 连续多次才算失联
        lostStreak += 1
        if (lostStreak >= FOLLOW_LOST_MAX) return { cursor, ended: 'lost' }
        await new Promise((resolve) => setTimeout(resolve, retryBase))
        continue
      }
      lostStreak = 0
      if (r.replies.length || data['working'] === true) {
        // 有新回复或同步流明确说会话还在跑: 空闲确认清零
        idleStreak = 0
        idleSince = 0
      } else {
        // 这次没等到新回复: 确认 Hark 不在跑这个会话 (去抖) 才结束; 还在跑接着盯; 取不到状态才按静默 30 分钟算
        const state = await idle()
        if (state === true) {
          idleStreak += 1
          if (!idleSince) idleSince = Date.now()
          if (idleStreak >= FOLLOW_IDLE_CONFIRMS && Date.now() - idleSince >= grace) return { cursor, ended: 'idle' }
          // pollReply 可能立刻返回 (没在长等): 至少隔一会儿再确认一次
          const wait = Math.min(Math.max(grace - (Date.now() - idleSince), 0), retryBase)
          if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
        } else {
          idleStreak = 0
          idleSince = 0
          if (state === null && Date.now() - quietSince >= FOLLOW_QUIET_MS) return { cursor, ended: 'quiet' }
        }
      }
      if (list.length) seen = list.slice(0, list.findIndex((m) => rawId(stringValue(m['id'])) === rawId(cursor)) + 1)
    }
    return { cursor, ended: 'cap' }
  }

  private async readQuota(accountId: string): Promise<{ platform: string; data: unknown }> {
    const account = this.findAccount(this.snapshot(), accountId)
    const platform = accountPlatform(account)
    if (platform === 'hark') {
      const data = await this.harkRpc({ accountId, op: 'call', method: 'GET', path: '/billing/summary' })
      return { platform, data }
    }
    if (platform === 'meta-muse') {
      try {
        const data = await this.invokeIpc('bothub:muse:quota:refresh', [accountId])
        return { platform, data }
      } catch (error) {
        throw new ApiError(
          503,
          'quota_requires_web_ui',
          'Muse 额度查询需要先打开 Web UI 并加载该账号：' + (error instanceof Error ? error.message : String(error))
        )
      }
    }
    if (platform === 'dot') {
      const data = await this.invokeIpc('bothub:dot:rpc', [{ accountId, op: 'rateLimits' }])
      return { platform, data }
    }
    if (platform === 'antigravity') {
      const data = await this.invokeIpc('bothub:antigravity:rpc', [{ accountId, action: 'models' }])
      return { platform, data }
    }
    throw new ApiError(501, 'quota_not_supported', '该平台没有可查询的额度接口')
  }

  /** One live read per account at a time; a success is written to the cache, a failure leaves the cache alone. */
  private refreshQuota(accountId: string): Promise<QuotaEntry> {
    const running = this.quotaInflight.get(accountId)
    if (running) return running
    const work = (async () => {
      const { platform, data } = await this.readQuota(accountId)
      const entry: QuotaEntry = { data, platform, at: this.quotaNow() }
      this.quotaCache.delete(accountId)
      this.quotaCache.set(accountId, entry)
      while (this.quotaCache.size > QUOTA_CACHE_MAX) {
        const oldest = this.quotaCache.keys().next().value
        if (oldest === undefined) break
        this.quotaCache.delete(oldest)
      }
      return entry
    })().finally(() => {
      if (this.quotaInflight.get(accountId) === work) this.quotaInflight.delete(accountId)
    })
    this.quotaInflight.set(accountId, work)
    return work
  }

  private quotaView(accountId: string, entry: QuotaEntry, stale: boolean): Record<string, unknown> {
    return { accountId, platform: entry.platform, quota: entry.data, cachedAt: entry.at, stale }
  }

  /** Cached quota if there is one (stale ones kick a background refresh), else null. Never waits. */
  private cachedQuota(accountId: string): Record<string, unknown> | null {
    const entry = this.quotaCache.get(accountId)
    if (!entry) return null
    if (this.quotaNow() - entry.at < QUOTA_FRESH_MS) return this.quotaView(accountId, entry, false)
    this.refreshQuota(accountId).catch(() => undefined)
    return this.quotaView(accountId, entry, true)
  }

  private async quotaForAccount(accountId: string, fresh = false): Promise<Record<string, unknown>> {
    if (!fresh) {
      const cached = this.cachedQuota(accountId)
      if (cached) return cached
    }
    return this.quotaView(accountId, await this.refreshQuota(accountId), false)
  }

  async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    if (!url.pathname.startsWith('/api/v1/')) return false
    const method = (req.method || 'GET').toUpperCase()
    this.applyCors(req, res)
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Headers': 'Authorization, Last-Event-ID, Content-Type, X-API-Key',
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
        'Access-Control-Max-Age': '86400'
      })
      res.end()
      return true
    }
    if (url.pathname === '/api/v1/health') {
      // Node/sync facts only for an authenticated caller: health itself stays public.
      let node: Record<string, unknown> | undefined
      if (this.describeNode && this.enabled && this.authenticate(req)) {
        try {
          node = this.describeNode()
        } catch {
          node = undefined
        }
      }
      sendJson(res, 200, {
        ok: true,
        app: 'botark',
        api: 'v1',
        mode: this.mode,
        version: this.version,
        auth: this.enabled ? 'bearer' : 'disabled',
        ...(node ? { node } : {})
      })
      return true
    }
    if (!this.enabled) {
      sendError(res, 503, 'api_disabled', 'REST API 未启用，请先在设置中创建 API 密钥')
      return true
    }
    let identity = this.authenticate(req)
    // SSE ticket 换出的身份名是 'events ticket', 不当密钥名记
    if (identity?.name) this.keyNames.set(identity.id, identity.name)
    if (!identity && method === 'GET' && url.pathname === '/api/v1/events') {
      identity = this.ticketIdentity(url.searchParams.get('ticket'))
    }
    if (!identity) {
      sendError(res, 401, 'unauthorized', 'API 密钥无效或已失效')
      return true
    }
    const startedAt = Date.now()
    let requestRecorded = false
    const recordRequest = (): void => {
      if (requestRecorded) return
      requestRecorded = true
      this.onRequest?.({
        keyId: identity.id,
        method,
        path: url.pathname,
        statusCode: res.statusCode,
        durationMs: Date.now() - startedAt
      })
    }
    res.once('finish', recordRequest)
    res.once('close', recordRequest)

    try {
      const parts = url.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part))
      // parts: ['api', 'v1', ...]
      if (parts[2] === 'events' && parts[3] === 'ticket' && parts.length === 4 && method === 'POST') {
        sendJson(res, 200, { ok: true, ...this.issueTicket(identity.id) })
        return true
      }
      if (parts[2] === 'events' && parts.length === 3 && method === 'GET') {
        const lastEventId = req.headers['last-event-id']
        // ?accounts=a,b narrows which accounts this stream stands in for (callback skip); default all
        const declared = (url.searchParams.get('accounts') || '').split(',').map((item) => item.trim()).filter(Boolean)
        const accounts = declared.length > 0 ? new Set(declared) : '*'
        this.openEvents(req, res, identity.id, typeof lastEventId === 'string' ? lastEventId : undefined, accounts)
        return true
      }

      if (parts[2] === 'webhooks' && parts.length === 3 && method === 'GET') {
        const service = this.webhookService()
        sendJson(res, 200, { ok: true, webhooks: service.list(identity.id), skippedLive: service.skippedLiveCount(), skipWhenLive: service.skipWhenLive })
        return true
      }

      if (parts[2] === 'webhooks' && parts.length === 3 && method === 'POST') {
        const body = await readJsonBody(req)
        const created = this.webhookService().create(identity.id, body)
        sendJson(res, 200, { ok: true, ...created.view, secret: created.secret })
        return true
      }

      if (parts[2] === 'webhooks' && parts[3] && parts.length === 4 && method === 'PATCH') {
        const body = await readJsonBody(req)
        const updated = this.webhookService().update(identity.id, parts[3], body)
        sendJson(res, 200, { ok: true, ...updated.view, ...(updated.secret ? { secret: updated.secret } : {}) })
        return true
      }

      if (parts[2] === 'webhooks' && parts[3] && parts.length === 4 && method === 'DELETE') {
        const removed = this.webhookService().remove(identity.id, parts[3])
        if (!removed) throw new ApiError(404, 'webhook_not_found', '回调不存在')
        sendJson(res, 200, { ok: true })
        return true
      }

      if (parts[2] === 'webhooks' && parts[3] && parts[4] === 'ping' && parts.length === 5 && method === 'POST') {
        const result = await this.webhookService().ping(identity.id, parts[3])
        sendJson(res, 200, { ok: true, ...result })
        return true
      }

      if (await handleAccountOpsRoute({ req, res, parts, method, url, readJsonBody, sendJson })) return true

      if (parts[2] === 'chat-log' && parts.length === 3 && method === 'GET') {
        if (!this.chatLog) throw new ApiError(501, 'chat_log_unavailable', '聊天记录缓存未启用')
        const parseBound = (raw: string | null): number | undefined => {
          if (!raw) return undefined
          const ms = /^\d+$/.test(raw.trim()) ? Number(raw) : Date.parse(raw)
          if (!Number.isFinite(ms)) throw new ApiError(400, 'invalid_time', 'from/to 需为 ISO 时间或毫秒时间戳')
          return ms
        }
        const split = (raw: string | null): string[] =>
          (raw || '').split(',').map((item) => item.trim()).filter(Boolean)
        const limitRaw = numberValue(url.searchParams.get('limit'))
        const page = this.chatLog.query({
          fromMs: parseBound(url.searchParams.get('from')),
          toMs: parseBound(url.searchParams.get('to')),
          accountIds: [...split(url.searchParams.get('accountId')), ...split(url.searchParams.get('accounts'))],
          botIds: split(url.searchParams.get('botId')),
          platformId: stringValue(url.searchParams.get('platformId')) || undefined,
          limit: limitRaw === null ? 200 : Math.max(1, Math.min(1000, Math.floor(limitRaw))),
          cursor: url.searchParams.get('cursor') || undefined,
          order: url.searchParams.get('order') === 'desc' ? 'desc' : 'asc'
        })
        sendJson(res, 200, {
          ok: true,
          retentionDays: this.chatLog.retentionDays,
          total: page.total,
          count: page.messages.length,
          hasMore: page.hasMore,
          nextCursor: page.nextCursor,
          messages: page.messages
        })
        return true
      }

      if (parts[2] === 'chat-log' && parts[3] === 'stats' && parts.length === 4 && method === 'GET') {
        if (!this.chatLog) throw new ApiError(501, 'chat_log_unavailable', '聊天记录缓存未启用')
        sendJson(res, 200, { ok: true, ...this.chatLog.stats() })
        return true
      }

      if (parts[2] === 'chat-log' && parts[3] === 'backfill' && parts.length === 4 && method === 'POST') {
        if (!this.chatLog) throw new ApiError(501, 'chat_log_unavailable', '聊天记录缓存未启用')
        sendJson(res, 200, { ok: true, ...(await this.backfillChatLog()) })
        return true
      }

      if (parts[2] === 'workspace' && parts.length === 3 && method === 'GET') {
        sendJson(res, 200, { ok: true, workspace: this.snapshot() })
        return true
      }

      // Cheap read for desktop auto sync: the group tree and its revision, no messages (botark#75)
      if (parts[2] === 'workspace' && parts[3] === 'groups' && parts.length === 4 && method === 'GET') {
        const snapshot = this.snapshot()
        sendJson(res, 200, { ok: true, groupsRev: snapshot.groupsRev ?? 0, groups: snapshot.groups })
        return true
      }

      if (parts[2] === 'workspace' && parts[3] === 'metadata' && parts.length === 4 && method === 'POST') {
        if (!this.applyWorkspaceMetadata) {
          throw new ApiError(501, 'workspace_metadata_unavailable', '当前运行模式不支持工作区元数据同步')
        }
        const body = await readJsonBody(req)
        if (!Array.isArray(body['groups']) || !Array.isArray(body['bots'])) {
          throw new ApiError(400, 'invalid_workspace_metadata', 'groups 和 bots 必须是数组')
        }
        const result = await this.applyWorkspaceMetadata(body)
        // botark#75: the writer's baseRev is behind; it should re-read GET /workspace and merge
        if (result['code'] === 'stale_rev') {
          throw new ApiError(409, 'stale_rev', `分组已被别处改过 (groupsRev ${String(result['groupsRev'])}), 先 GET /api/v1/workspace 重读再写`)
        }
        sendJson(res, 200, { ...result, ok: true })
        return true
      }

      if (parts[2] === 'accounts' && parts[3] === 'imports' && parts.length === 4 && method === 'GET') {
        const accounts = await this.invokeIpc(HARK_CHANNELS.remoteList, [])
        sendJson(res, 200, { ok: true, accounts })
        return true
      }

      if (parts[2] === 'accounts' && parts[3] === 'muse-imports' && parts.length === 4 && method === 'GET') {
        const accounts = await this.invokeIpc(MUSE_CHANNELS.remoteList, [])
        sendJson(res, 200, { ok: true, accounts })
        return true
      }

      if (parts[2] === 'accounts' && parts[3] === 'muse-import' && parts.length === 4 && method === 'POST') {
        const body = await readJsonBody(req)
        const account = await this.invokeIpc(MUSE_CHANNELS.remoteImport, [body])
        sendJson(res, 200, { ok: true, account })
        return true
      }

      if (parts[2] === 'accounts' && parts[3] === 'import' && parts.length === 4 && method === 'POST') {
        const body = await readJsonBody(req)
        const account = await this.invokeIpc(HARK_CHANNELS.remoteImport, [body])
        sendJson(res, 200, { ok: true, account })
        return true
      }

      if (parts[2] === 'accounts' && parts.length === 3 && method === 'GET') {
        const snapshot = this.snapshot()
        const activeBotIds = new Map<string, string>()
        for (const bot of snapshot.bots) {
          if (bot.activeAccountId) activeBotIds.set(bot.activeAccountId, bot.id)
        }
        const accounts = Object.values(snapshot.accounts).map((account) =>
          accountSummary(account as unknown as Record<string, unknown>, activeBotIds)
        )
        // A registration machine may have imported accounts before any Web UI
        // has pushed a workspace snapshot. Surface that registry immediately so
        // REST clients do not have to wait for a browser tab to open.
        try {
          const imported = (await this.invokeIpc(HARK_CHANNELS.remoteList, [])) as Array<Record<string, unknown>>
          if (Array.isArray(imported)) {
            const known = new Set(accounts.map((account) => String(account['id'])))
            for (const row of imported) {
              const id = stringValue(row['accountId'])
              const email = stringValue(row['email'])
              if (!id || known.has(id)) continue
              accounts.push({
                id,
                platformId: 'hark',
                displayName: stringValue(row['displayName']) || email || id,
                handle: email,
                status: 'offline'
              })
            }
          }
        } catch {
          /* remote registry is optional; the snapshot remains authoritative */
        }
        try {
          const imported = (await this.invokeIpc(MUSE_CHANNELS.remoteList, [])) as Array<Record<string, unknown>>
          if (Array.isArray(imported)) {
            const known = new Set(accounts.map((account) => String(account['id'])))
            for (const row of imported) {
              const id = stringValue(row['accountId'])
              const email = stringValue(row['email'])
              if (!id || known.has(id)) continue
              accounts.push({
                id,
                platformId: 'meta-muse',
                displayName: stringValue(row['displayName']) || email || id,
                handle: email,
                status: 'offline'
              })
            }
          }
        } catch {
          /* remote registry is optional; the snapshot remains authoritative */
        }
        sendJson(res, 200, { ok: true, accounts })
        return true
      }

      if (parts[2] === 'bots' && parts.length === 3 && method === 'GET') {
        sendJson(res, 200, { ok: true, bots: this.snapshot().bots })
        return true
      }

      if (parts[2] === 'bots' && parts[3] && parts.length === 4 && method === 'GET') {
        const snapshot = this.snapshot()
        const bot = this.findBot(snapshot, parts[3])
        sendJson(res, 200, {
          ok: true,
          bot,
          messages: (snapshot.messages[parts[3]] ?? []).slice(-DEFAULT_LIMIT)
        })
        return true
      }

      if (parts[2] === 'bots' && parts[3] && parts[4] === 'messages' && parts.length === 5 && method === 'GET') {
        const snapshot = this.snapshot()
        this.findBot(snapshot, parts[3])
        const limit = parseLimit(url.searchParams.get('limit'))
        const all = snapshot.messages[parts[3]] ?? []
        // before=<消息 id>: 本地快照里那条之前的; 找不到就当没有更早的
        const before = url.searchParams.get('before')
        const end = before ? Math.max(0, all.findIndex((m) => (m as { id?: unknown }).id === before)) : all.length
        const start = Math.max(0, end - limit)
        const first = all[start] as { id?: unknown } | undefined
        sendJson(res, 200, {
          ok: true,
          botId: parts[3],
          messages: all.slice(start, end),
          hasMore: start > 0,
          nextBefore: start > 0 && typeof first?.id === 'string' ? first.id : null
        })
        return true
      }

      if (parts[2] === 'bots' && parts[3] && parts[4] === 'messages' && parts.length === 5 && method === 'POST') {
        const { body, text, media } = await readMessageBody(req)
        const bot = this.findBot(this.snapshot(), parts[3])
        const accountId = stringValue(body['accountId']) || stringValue(bot['activeAccountId'])
        if (!accountId) throw new ApiError(400, 'account_required', '缺少 accountId')
        const result = await this.sendMessage(
          accountId,
          parts[3],
          stringValue(body['projectId']) || null,
          text,
          stringValue(body['timezone']) || undefined,
          identity.id,
          body['notify'] !== false,
          media
        )
        sendJson(res, 200, { ...result, botId: parts[3] })
        return true
      }

      if (parts[2] === 'accounts' && parts[3] && parts[4] === 'projects' && parts.length === 5 && method === 'GET') {
        const account = this.findAccount(this.snapshot(), parts[3])
        if (accountPlatform(account) === 'meta-muse') {
          await this.ensureLoaiSignedIn(parts[3])
          const accountId = parts[3]
          const rows = (await this.invokeIpc(MUSE_CHANNELS.listSessions, [accountId])) as Array<Record<string, unknown>>
          // 状态 (HX-AIOA#2403): 本进程在途发送 working, 发完回复收齐 idle; 别处发起的、出错没收齐的不知道, 不带 status
          const listed: Array<Record<string, unknown> & { id: string; activityMs: number }> = (Array.isArray(rows) ? rows : [])
            .filter((row) => row['archived'] !== true && stringValue(row['id']))
            .map((row) => {
              const id = stringValue(row['id'])
              const updated = typeof row['updatedAtMs'] === 'number' ? row['updatedAtMs'] : null
              const created = typeof row['createdAtMs'] === 'number' ? row['createdAtMs'] : null
              const status = this.loaiStatus(accountId, id)
              return {
                id,
                kind: 'project',
                title: stringValue(row['title']) || null,
                favorite: row['pinned'] === true,
                archivedAt: null,
                ...(created ? { createdAt: new Date(created).toISOString() } : {}),
                activityAt: updated ? new Date(updated).toISOString() : created ? new Date(created).toISOString() : '',
                activityMs: updated ?? created ?? 0,
                preview: stringValue(row['preview']) || null,
                ...(status ? { status } : {})
              }
            })
          // loai_new_ 占位会话: 调用方只认得这个别名, 记得的别名 (含重启前发出的) 始终补一行, aliasOf 指真实会话
          // (还没建出来时为 null); status 只在本进程知道时带 (HX-AIOA#2403), 不伪造 idle
          const aliases = new Map<string, number>()
          for (const entry of this.loaiAliases.list(accountId)) aliases.set(entry.alias, entry.updatedAt)
          for (const key of [...this.loaiInflight.keys(), ...this.loaiSettled]) {
            const id = key.startsWith(accountId + ':') ? key.slice(accountId.length + 1) : ''
            if (isLoaiAlias(id) && !aliases.has(id)) aliases.set(id, Date.now())
          }
          for (const [alias, touchedAt] of aliases) {
            const real = this.loaiAliases.resolve(alias)
            const status = this.loaiStatus(accountId, alias) ?? (real ? this.loaiStatus(accountId, real) : undefined)
            const of = real ? listed.find((row) => row.id === real) : undefined
            const base: Record<string, unknown> = of
              ? { ...of }
              : { kind: 'project', title: null, favorite: false, archivedAt: null, activityAt: new Date(touchedAt).toISOString(), preview: null }
            delete base['status']
            listed.push({
              ...base,
              id: alias,
              aliasOf: real,
              activityMs: of?.activityMs ?? touchedAt,
              ...(status ? { status } : {})
            })
          }
          const projects = listed.sort((a, b) => b.activityMs - a.activityMs)
          sendJson(res, 200, { ok: true, accountId, projects })
          return true
        }
        if (accountPlatform(account) !== 'hark') {
          throw new ApiError(501, 'platform_not_supported', '项目接口支持 Hark 与 Loai')
        }
        // 列表带上每个会话的实时状态 (working / unread ...), 取不到状态不影响列表; 归档的不给, 最近更新的在前
        const [data, statuses] = await Promise.all([
          this.harkRpc({ accountId: parts[3], op: 'listConversations' }),
          this.harkStatuses(parts[3])
        ])
        const projects = parseHarkConversations(data)
          .map((project) => normalizeProject(project as unknown as Record<string, unknown>))
          .filter((project) => !project['archivedAt'])
          .map((project) => {
            const status = statuses[String(project['id'])]
            return status ? { ...project, status } : project
          })
          .map((project) => ({ ...project, activityMs: activityMs(project) }))
          .sort((a, b) => b.activityMs - a.activityMs)
        sendJson(res, 200, { ok: true, accountId: parts[3], projects })
        return true
      }

      if (parts[2] === 'accounts' && parts[3] && parts[4] === 'projects' && parts[5] && parts.length === 6 && method === 'DELETE') {
        const account = this.findAccount(this.snapshot(), parts[3])
        if (accountPlatform(account) === 'meta-muse') {
          await this.ensureLoaiSignedIn(parts[3])
          await this.invokeIpc(MUSE_CHANNELS.mutateSession, [parts[3], { op: 'delete', sessionId: parts[5] }])
          sendJson(res, 200, { ok: true, accountId: parts[3], projectId: parts[5], deleted: true })
          return true
        }
        if (accountPlatform(account) !== 'hark') {
          throw new ApiError(501, 'platform_not_supported', '项目接口支持 Hark 与 Loai')
        }
        try {
          await this.harkRpc({ accountId: parts[3], op: 'call', method: 'DELETE', path: `/conversations/${encodeURIComponent(parts[5])}` })
        } catch (err) {
          // 已经不在了也算删掉
          if (!(err instanceof ApiError && err.status === 404)) throw err
        }
        sendJson(res, 200, { ok: true, accountId: parts[3], projectId: parts[5], deleted: true })
        return true
      }

      if (parts[2] === 'accounts' && parts[3] && parts[4] === 'artifacts' && parts.length === 5 && method === 'GET') {
        const accountId = parts[3]
        const account = this.findAccount(this.snapshot(), accountId)
        if (accountPlatform(account) !== 'hark') {
          throw new ApiError(501, 'platform_not_supported', '附件下载先支持 Hark')
        }
        const target = resolveArtifactRef(url.searchParams.get('ref'), accountId)
        let data: Record<string, unknown>
        try {
          data = (await this.harkRpc({
            accountId,
            op: 'downloadArtifact',
            ...(target.kind === 'url' ? { url: target.url } : { fileId: target.key })
          })) as Record<string, unknown>
        } catch (error) {
          if (error instanceof ApiError && (error.status === 404 || error.status === 410)) {
            throw new ApiError(404, 'artifact_not_found', '附件不存在或已过期')
          }
          throw error
        }
        if (!data || typeof data['dataBase64'] !== 'string') {
          throw new ApiError(404, 'artifact_not_found', '附件不存在或已过期')
        }
        // app.hark.com answers unknown paths with its SPA shell; that is not the file.
        if (/^text\/html/i.test(stringValue(data['mimeType'])) && !/\.html?$/i.test(stringValue(data['filename']))) {
          throw new ApiError(404, 'artifact_not_found', '附件不存在或已过期')
        }
        sendArtifact(res, data)
        return true
      }

      if (parts[2] === 'accounts' && parts[3] && parts[4] === 'watch' && parts.length === 5 && method === 'POST') {
        // 盯一个会话的实时动态 (思考 / 调用工具等 narration), 结果走 SSE snapshot 的 activityText;
        // 不给 projectId 时盯正在工作的那个会话
        const account = this.findAccount(this.snapshot(), parts[3])
        const body = await readJsonBody(req)
        if (accountPlatform(account) === 'meta-muse') {
          await this.ensureLoaiSignedIn(parts[3])
          const projectId = stringValue(body['projectId'])
          sendJson(res, 200, {
            ok: true,
            accountId: parts[3],
            ...(projectId ? { projectId } : {}),
            watching: true
          })
          return true
        }
        if (accountPlatform(account) !== 'hark') {
          throw new ApiError(501, 'platform_not_supported', '实时动态支持 Hark 与 Loai')
        }
        let projectId = stringValue(body['projectId'])
        if (!projectId) {
          const statuses = await this.harkStatuses(parts[3])
          projectId = Object.keys(statuses).find((id) => statuses[id]?.toLowerCase() === 'working') ?? ''
        }
        if (!projectId) {
          sendJson(res, 200, { ok: true, accountId: parts[3], watching: false })
          return true
        }
        await this.harkRpc({ accountId: parts[3], op: 'watchConversation', conversationId: projectId })
        sendJson(res, 200, { ok: true, accountId: parts[3], projectId, watching: true })
        return true
      }

      if (parts[2] === 'accounts' && parts[3] && parts[4] === 'projects' && parts.length === 5 && method === 'POST') {
        const account = this.findAccount(this.snapshot(), parts[3])
        this.assertNotLocallyLocked(parts[3]!)
        const body = await readJsonBody(req)
        if (accountPlatform(account) === 'meta-muse') {
          await this.ensureLoaiSignedIn(parts[3])
          // Loai 新会话由第一条消息创建 (session.start 上游不可用), 先给占位 id, 发送时映射到真实会话
          const placeholder = 'loai_new_' + randomBytes(8).toString('hex')
          this.loaiAliases.remember(parts[3], placeholder)
          sendJson(res, 200, {
            ok: true,
            accountId: parts[3],
            project: { id: placeholder, title: stringValue(body['title']) || null, kind: 'project' }
          })
          return true
        }
        if (accountPlatform(account) !== 'hark') {
          throw new ApiError(501, 'platform_not_supported', '项目接口支持 Hark 与 Loai')
        }
        const title = stringValue(body['title'])
        const data = (await this.harkRpc({ accountId: parts[3], op: 'createProject', ...(title ? { title } : {}) })) as Record<string, unknown>
        this.noteOrigin(parts[3]!, stringValue(data['conversationId']), 'project', identity.id)
        sendJson(res, 200, {
          ok: true,
          accountId: parts[3],
          project: { id: stringValue(data['conversationId']), title: stringValue(data['title']) || null, kind: 'project' }
        })
        return true
      }

      if (parts[2] === 'accounts' && parts[3] && parts[4] === 'projects' && parts[5] && parts[6] === 'messages' && parts.length === 7 && method === 'GET') {
        const account = this.findAccount(this.snapshot(), parts[3])
        if (accountPlatform(account) === 'meta-muse') {
          await this.ensureLoaiSignedIn(parts[3])
          // loai_new_ 别名走持久化的映射 (重启后也在); 还没建出真实会话的别名没有历史, 不拿别名去问 Loai
          const sessionId = isLoaiAlias(parts[5]) ? this.loaiAliases.resolve(parts[5]) : parts[5]
          if (!sessionId) {
            sendJson(res, 200, { ok: true, accountId: parts[3], projectId: parts[5], messages: [], hasMore: false, nextBefore: null })
            return true
          }
          const rows = (await this.invokeIpc(MUSE_CHANNELS.loadSessionHistory, [
            parts[3],
            sessionId
          ])) as Array<Record<string, unknown>>
          const all = (Array.isArray(rows) ? rows : []).map((row) => ({
            id: stringValue(row['id']),
            role: row['role'] === 'user' ? 'user' : 'bot',
            text: typeof row['text'] === 'string' ? row['text'] : '',
            createdAt: typeof row['createdAt'] === 'number' ? row['createdAt'] : null
          }))
          const limit = parseLimit(url.searchParams.get('limit'))
          const messages = all.slice(Math.max(0, all.length - limit))
          sendJson(res, 200, {
            ok: true,
            accountId: parts[3],
            projectId: parts[5],
            messages,
            hasMore: all.length > messages.length,
            nextBefore: null
          })
          return true
        }
        if (accountPlatform(account) !== 'hark') {
          throw new ApiError(501, 'platform_not_supported', '项目消息接口支持 Hark 与 Loai')
        }
        const rawBefore = url.searchParams.get('before')
        const before = decodeHistoryCursor(rawBefore)
        if (rawBefore && !before) throw new ApiError(400, 'invalid_before', 'before 不是本接口给出的 nextBefore')
        const data = await this.harkRpc({
          accountId: parts[3],
          op: 'conversationMessages',
          conversationId: parts[5],
          ...(before?.at ? { before: before.at } : {})
        })
        const older = (data as Record<string, unknown> | null)?.['older']
        const page = slicePage(normalizeHarkMessages(data), edgeOf(older), parseLimit(url.searchParams.get('limit')), before ?? undefined)
        sendJson(res, 200, {
          ok: true,
          accountId: parts[3],
          projectId: parts[5],
          messages: page.messages,
          hasMore: page.hasMore,
          nextBefore: page.nextBefore
        })
        return true
      }

      if (parts[2] === 'accounts' && parts[3] && parts[4] === 'projects' && parts[5] && parts[6] === 'messages' && parts.length === 7 && method === 'POST') {
        const { body, text, media } = await readMessageBody(req)
        const result = await this.sendMessage(
          parts[3]!,
          null,
          parts[5]!,
          text,
          stringValue(body['timezone']) || undefined,
          identity.id,
          body['notify'] !== false,
          media
        )
        sendJson(res, 200, result)
        return true
      }

      if (parts[2] === 'proxy-pool' && parts[3] === 'ur' && parts[4] === 'sync' && parts.length === 5 && method === 'POST') {
        const result = (await this.invokeIpc(MUSE_CHANNELS.syncUrPool, [])) as Record<string, unknown>
        sendJson(res, 200, { ok: true, ...result })
        return true
      }

      if (parts[2] === 'accounts' && parts[3] && parts[4] === 'proxy' && parts.length === 5 && method === 'GET') {
        this.findAccount(this.snapshot(), parts[3])
        const view = (await this.invokeIpc(PROXY_GET_CHANNEL, [parts[3]])) as Record<string, unknown> | null
        sendJson(res, 200, { ok: true, accountId: parts[3], proxy: proxyView(view) })
        return true
      }

      if (parts[2] === 'accounts' && parts[3] && parts[4] === 'proxy' && parts[5] === 'rotate' && parts.length === 6 && method === 'POST') {
        const account = this.findAccount(this.snapshot(), parts[3])
        const result = (await this.invokeIpc(PROXY_ROTATE_CHANNEL, [parts[3], accountPlatform(account)])) as Record<string, unknown> | null
        if (!result || result['assigned'] !== true) {
          throw new ApiError(409, 'proxy_pool_exhausted', `代理池里没有可用的空闲节点（试了 ${Number(result?.['probed'] ?? 0)} 个）`)
        }
        sendJson(res, 200, {
          ok: true,
          accountId: parts[3],
          proxy: proxyView(result['view'] as Record<string, unknown> | null),
          probed: numberValue(result['probed']) ?? 0,
          removed: numberValue(result['removed']) ?? 0
        })
        return true
      }

      if (parts[2] === 'accounts' && parts[3] && parts[4] === 'connect' && parts.length === 5 && method === 'POST') {
        const snapshot = this.snapshot()
        const account = this.findAccount(snapshot, parts[3])
        if (accountPlatform(account) !== 'meta-muse') {
          throw new ApiError(501, 'platform_not_supported', '连接接口先支持 Loai')
        }
        const bot = snapshot.bots.find((row) => row.activeAccountId === parts[3])
        const status = (await this.invokeIpc(MUSE_CHANNELS.ensure, [
          { botId: bot?.id ?? 'loai', accountId: parts[3] }
        ])) as Record<string, unknown> | null
        if (status) {
          // ensure() attaches/refreshes the session; record the live status now
          // so the account list does not wait for a browser push.
          this.applyAccountStatus?.(
            parts[3],
            museStatusFieldsToAccountView({
              signedIn: status['signedIn'] === true,
              ready: status['ready'] === true,
              hook: typeof status['hook'] === 'string' ? status['hook'] : undefined,
              phase: typeof status['phase'] === 'string' ? status['phase'] : undefined,
              phaseDetail: typeof status['phaseDetail'] === 'string' ? status['phaseDetail'] : undefined,
              pendingApprovals: numberValue(status['pendingApprovals']) ?? 0
            })
          )
        }
        sendJson(res, 200, {
          ok: true,
          accountId: parts[3],
          signedIn: status?.['signedIn'] === true,
          ready: status?.['ready'] === true,
          phase: typeof status?.['phase'] === 'string' ? status['phase'] : null,
          phaseDetail: typeof status?.['phaseDetail'] === 'string' ? status['phaseDetail'] : null,
          pendingApprovals: numberValue(status?.['pendingApprovals']) ?? 0
        })
        return true
      }

      if (parts[2] === 'accounts' && parts[3] && parts[4] === 'quota' && parts.length === 5 && method === 'GET') {
        const fresh = url.searchParams.get('fresh') === '1'
        sendJson(res, 200, { ok: true, ...(await this.quotaForAccount(parts[3], fresh)) })
        return true
      }

      if (parts[2] === 'quota' && parts.length === 3 && method === 'GET') {
        const snapshot = this.snapshot()
        const accounts = Object.values(snapshot.accounts).map((account) => account.id)
        const fresh = url.searchParams.get('fresh') === '1'
        const quotas = await Promise.all(
          accounts.map(async (accountId) => {
            try {
              // a cached account answers at once; only a live read is held to the deadline
              const cached = fresh ? null : this.cachedQuota(accountId)
              if (cached) return cached
              return await withDeadline(this.quotaForAccount(accountId, true), this.quotaListAccountMs)
            } catch (error) {
              return {
                accountId,
                error: { code: error instanceof ApiError ? error.code : 'quota_error', message: error instanceof Error ? error.message : String(error) }
              }
            }
          })
        )
        sendJson(res, 200, { ok: true, quotas })
        return true
      }

      sendError(res, 404, 'not_found', '接口不存在')
      return true
    } catch (error) {
      if (error instanceof WebhookError) {
        sendError(res, error.status, error.code, error.message)
        return true
      }
      if (error instanceof ApiError) {
        sendError(res, error.status, error.code, error.message)
        return true
      }
      const message = error instanceof Error ? error.message : String(error)
      sendError(res, 500, 'internal_error', message)
      return true
    }
  }
}
