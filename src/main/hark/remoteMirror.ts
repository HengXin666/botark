/**
 * Mirror the desktop workspace shape to a remote BotArk over its REST API.
 *
 * Accounts come from the Hark gateway export, so the remote instance receives
 * the same sessions this desktop holds. Group names, bot names and group
 * assignments come from the caller and are applied as a metadata patch.
 */
import { app } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { systemAwareFetch } from '../proxy/proxyTransport'
import type { FleetPullRequest, RemoteWorkspaceSnapshot } from '@shared/fleet'
import type { HarkMetadataResult, HarkMirrorCounts } from '@shared/ipc'
import type { WorkspaceMetadataQuota } from '@shared/workspaceMetadata'

export interface MirrorGroup {
  id: string
  name: string
  order?: number
  /** Parent group id; null asks the VPS to clear it. Absent leaves the VPS value alone. */
  parentId?: string | null
  localUsage?: boolean
  localLocked?: boolean
}
export interface MirrorBot { email: string; name: string; groupId: string; localLocked?: boolean }

export interface MirrorRequest {
  url?: unknown
  token?: unknown
  groups?: unknown
  bots?: unknown
  quotas?: unknown
  deleteGroupIds?: unknown
  metadata?: unknown
  /** The VPS `groupsRev` the caller's plan read; the VPS answers 409 stale_rev when it moved on. */
  baseRev?: unknown
  /** Lowercase account handles locked for local-only use. */
  localLocks?: unknown
  /** Extra desktop-owned 本地使用中 marker groups to upsert on VPS. */
  localUsageGroups?: unknown
  /** Extra bots to place into 本地使用中 groups on VPS. */
  localUsageBots?: unknown
}

export interface MirrorResult {
  accounts: number
  imported: number
  failed: number
  groups: number
  bots: number
  counts: HarkMirrorCounts | null
}

export const GATEWAY_BASE = 'http://127.0.0.1:8920'
const DEFAULT_FILE = 'remote-mirror.json'
const BROWSER_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'
const HTTP_OK = 200
const TIMEOUT_MS = 30000

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function parseGroups(raw: unknown): MirrorGroup[] {
  if (!Array.isArray(raw)) return []
  const out: MirrorGroup[] = []
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue
    const id = text((row as MirrorGroup).id)
    const name = text((row as MirrorGroup).name)
    if (!id || !name) continue
    const group: MirrorGroup = { id, name }
    if ('parentId' in row) group.parentId = text((row as MirrorGroup).parentId) || null
    if (typeof (row as MirrorGroup).order === 'number') group.order = (row as MirrorGroup).order
    if ((row as MirrorGroup).localUsage === true) group.localUsage = true
    if ((row as MirrorGroup).localLocked === true) group.localLocked = true
    out.push(group)
  }
  return out
}

function parseBots(raw: unknown): MirrorBot[] {
  if (!Array.isArray(raw)) return []
  const out: MirrorBot[] = []
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue
    const email = text((row as MirrorBot).email).toLowerCase()
    const name = text((row as MirrorBot).name)
    const groupId = text((row as MirrorBot).groupId)
    if (email && name && groupId) {
      const bot: MirrorBot = { email, name, groupId }
      if ((row as MirrorBot).localLocked === true) bot.localLocked = true
      out.push(bot)
    }
  }
  return out
}

/** Keep well-formed readings only; the receiver re-keys them by handle. */
function parseQuotas(raw: unknown): WorkspaceMetadataQuota[] {
  if (!Array.isArray(raw)) return []
  const out: WorkspaceMetadataQuota[] = []
  for (const row of raw) {
    const matchHandle = text((row as WorkspaceMetadataQuota)?.matchHandle).toLowerCase()
    const readings = (row as WorkspaceMetadataQuota)?.samples
    if (!matchHandle || !Array.isArray(readings)) continue
    const samples = readings.filter(
      (reading) =>
        reading &&
        typeof reading.metricKey === 'string' &&
        Number.isFinite(reading.capturedAt) &&
        Number.isFinite(reading.used) &&
        Number.isFinite(reading.limit)
    )
    if (samples.length) out.push({ matchHandle, samples })
  }
  return out
}

interface Reply { status: number; body: unknown }

// The remote BotArk sits behind Cloudflare. Node's undici TLS fingerprint is
// challenged with a 403 HTML page even with a browser UA, so go through
// Electron's Chromium network stack when this runs in the app.
async function call(
  base: string,
  path: string,
  init: { method: string; token?: string; body?: unknown }
): Promise<Reply> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': BROWSER_UA
  }
  if (init.token) headers['Authorization'] = 'Bearer ' + init.token
  const response = await systemAwareFetch(base + path, {
    method: init.method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  })
  const raw = await response.text()
  let parsed: unknown = raw.slice(0, 300)
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    /* keep the truncated body for the error message */
  }
  return { status: response.status, body: parsed }
}

async function readJson(base: string, token: string, path: string): Promise<unknown> {
  const reply = await call(base, path, { method: 'GET', token })
  if (reply.status === HTTP_OK) return reply.body
  if (reply.status === 503) return {}
  throw new Error(`${path} 返回 ${reply.status}: ${JSON.stringify(reply.body).slice(0, 200)}`)
}

function workspaceOf(doc: unknown): { groups: MirrorGroup[]; handles: Set<string> } {
  const root = ((doc as { workspace?: unknown })?.workspace ?? doc) as {
    groups?: unknown
    accounts?: unknown
  }
  const handles = new Set<string>()
  const accounts = root.accounts
  const rows = Array.isArray(accounts)
    ? accounts
    : Object.values((accounts ?? {}) as Record<string, unknown>)
  for (const row of rows) {
    const value = row as { handle?: unknown; displayName?: unknown }
    const handle = text(value?.handle || value?.displayName).toLowerCase()
    if (handle) handles.add(handle)
  }
  return { groups: parseGroups(root.groups), handles }
}

function remoteGroupIds(local: MirrorGroup[], remote: MirrorGroup[]): Map<string, string> {
  const byName = new Map<string, string>()
  for (const group of remote) {
    const key = group.name.toLowerCase()
    if (!byName.has(key)) byName.set(key, group.id)
  }
  const ids = new Set(remote.map((group) => group.id))
  const out = new Map<string, string>()
  for (const group of local) {
    const same = ids.has(group.id) ? group.id : undefined
    out.set(group.id, same ?? byName.get(group.name.toLowerCase()) ?? group.id)
  }
  return out
}

interface MetadataPayload {
  groups: Array<{ id: string; name: string; collapsed: boolean; parentId?: string | null; order?: number; localUsage?: boolean; localLocked?: boolean }>
  bots: Array<{ matchHandle: string; name: string; groupId: string; localLocked?: boolean }>
  localLocks?: string[]
  replaceLocalUsage?: boolean
  quotas: WorkspaceMetadataQuota[]
  deleteGroupIds?: string[]
  baseRev?: number
}

function parseIds(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.map(text).filter(Boolean) : []
}

function metadataPayload(
  groups: MirrorGroup[],
  bots: MirrorBot[],
  remote: MirrorGroup[],
  quotas: WorkspaceMetadataQuota[]
): MetadataPayload {
  const mapped = remoteGroupIds(groups, remote)
  const siblings = new Map<string, number>()
  return {
    quotas,
    groups: groups.map((group) => {
      const out: MetadataPayload['groups'][number] = {
        id: mapped.get(group.id) ?? group.id,
        name: group.name,
        collapsed: false
      }
      // Tree fields only when the caller knows about nesting (group tree sync).
      if (group.parentId !== undefined) {
        out.parentId = group.parentId ? (mapped.get(group.parentId) ?? group.parentId) : null
        const key = group.parentId ?? ''
        out.order = siblings.get(key) ?? 0
        siblings.set(key, out.order + 1)
      }
      if (group.localUsage) {
        out.localUsage = true
        if (group.parentId === undefined) out.order = group.order ?? 1
      }
      if (group.localLocked) out.localLocked = true
      return out
    }),
    bots: bots.map((bot) => ({
      matchHandle: bot.email,
      name: bot.name,
      groupId: mapped.get(bot.groupId) ?? bot.groupId
    }))
  }
}

/** Marker in the error a 409 stale_rev turns into, so the renderer can re-plan and retry. */
export const STALE_REV_MARK = 'stale_rev'

async function postMetadata(
  base: string,
  token: string,
  payload: MetadataPayload
): Promise<{ counts: HarkMirrorCounts | null; groupsRev?: number }> {
  const posted = await call(base, '/api/v1/workspace/metadata', { method: 'POST', token, body: payload })
  if (posted.status === 409) {
    throw new Error(`${STALE_REV_MARK}: VPS 分组已被别处改过, 需要重新比对: ${JSON.stringify(posted.body).slice(0, 200)}`)
  }
  if (posted.status !== HTTP_OK) {
    throw new Error(`元数据同步返回 ${posted.status}: ${JSON.stringify(posted.body).slice(0, 200)}`)
  }
  const rev = recordOf(posted.body)['groupsRev']
  return { counts: mirrorCounts(posted.body), ...(typeof rev === 'number' && Number.isFinite(rev) ? { groupsRev: rev } : {}) }
}

/**
 * Post only the metadata patch: group names, bot names and group assignments
 * matched by account handle. Local values win; no session leaves this machine.
 */
export async function mirrorMetadata(request: MirrorRequest): Promise<HarkMetadataResult> {
  const base = text(request.url).replace(/\/+$/, '')
  const token = text(request.token)
  const groups = parseGroups(request.groups)
  const bots = parseBots(request.bots)
  const extraGroups = Array.isArray(request.localUsageGroups) ? parseGroups(request.localUsageGroups) : []
  for (const g of extraGroups) if (!groups.some((x) => x.id === g.id)) groups.push(g)
  const botsByEmail = new Map(bots.map((b) => [b.email, b]))
  const extraBotByEmail = new Map<string, { email: string; groupId: string }>()
  if (Array.isArray(request.localUsageBots)) {
    for (const row of request.localUsageBots) {
      const r = row as { email?: unknown; groupId?: unknown } | null
      const email = text(r?.email).toLowerCase()
      const groupId = text(r?.groupId)
      if (email && groupId) extraBotByEmail.set(email, { email, groupId })
    }
  }
  const extraPlaceByEmail = new Map(extraBotByEmail)
  for (const [email, row] of extraBotByEmail) {
    const existingBot = botsByEmail.get(email)
    if (existingBot && !existingBot.localLocked) {
      // Move only into a localUsage leaf (never steal a normal user group slot unexpectedly: caller opts in via localUsageBots).
      existingBot.groupId = row.groupId
    }
  }
  for (const [, row] of extraPlaceByEmail) {
    if (!botsByEmail.has(row.email)) {
      botsByEmail.set(row.email, { email: row.email, name: row.email.split('@')[0] || row.email, groupId: row.groupId })
    }
  }
  if (!base || !token) throw new Error('VPS 地址或 API Key 为空')
  if (botsByEmail.size === 0) throw new Error('没有可同步的 Hark bot')
  const mergedBots = [...botsByEmail.values()]
  const rawWs = await readJson(base, token, '/api/v1/workspace')
  const existing = workspaceOf(rawWs)
  const locks = new Set<string>()
  const prevLocks = recordOf(recordOf(rawWs).workspace ?? rawWs)['localLocks']
  if (Array.isArray(prevLocks)) for (const h of prevLocks) if (typeof h === 'string' && h.trim()) locks.add(h.trim().toLowerCase())
  if (Array.isArray(request.localLocks)) {
    locks.clear()
    for (const h of request.localLocks) if (typeof h === 'string' && h.trim()) locks.add(h.trim().toLowerCase())
  }
  const lockList = [...locks].sort()
  const localGroupIds = new Set(groups.filter((g) => g.localUsage).map((g) => g.id))
  for (let changed = true; changed; ) {
    changed = false
    for (const g of groups) {
      if (g.parentId && localGroupIds.has(g.parentId) && !localGroupIds.has(g.id)) {
        localGroupIds.add(g.id)
        changed = true
      }
    }
  }
  const effectiveGroups = groups.map((g) => ({
    ...g,
    localUsage: g.localUsage || localGroupIds.has(g.id) || undefined,
    localLocked: g.localLocked || undefined
  }))
  const payload = metadataPayload(effectiveGroups, mergedBots, existing.groups, parseQuotas(request.quotas))
  const leafGroup = new Map<string, boolean>()
  for (const g of effectiveGroups) if (g.localUsage || localGroupIds.has(g.id)) leafGroup.set(g.id, g.name === '本地锁定')
  for (const b of payload.bots) {
    if (locks.has(b.matchHandle) || leafGroup.get(b.groupId)) b.localLocked = true
  }
  // Marker sync writes the explicit 本地使用中 subtree; ordinary two-way sync leaves VPS marker groups untouched.
  if (extraGroups.length > 0 || request.localLocks !== undefined) {
    payload.localLocks = lockList
    payload.replaceLocalUsage = true
  }
  const deleteGroupIds = parseIds(request.deleteGroupIds).filter((id) => !localGroupIds.has(id))
  if (deleteGroupIds.length) payload.deleteGroupIds = deleteGroupIds
  if (typeof request.baseRev === 'number' && Number.isFinite(request.baseRev)) payload.baseRev = request.baseRev
  const posted = await postMetadata(base, token, payload)
  return { groups: payload.groups.length, bots: payload.bots.length, ...posted }
}

async function poolTokens(): Promise<Map<string, string>> {
  const reply = await call(GATEWAY_BASE, '/api/accounts/export?with_token=1', { method: 'GET' })
  if (reply.status !== HTTP_OK) {
    throw new Error(`Hark 网关导出返回 ${reply.status}, 先确认 8920 在运行`)
  }
  const rows = ((reply.body as { accounts?: unknown })?.accounts ?? []) as Array<{
    email?: unknown
    session_token?: unknown
  }>
  const out = new Map<string, string>()
  for (const row of rows) {
    const email = text(row.email).toLowerCase()
    const token = text(row.session_token)
    if (email && token) out.set(email, token)
  }
  return out
}

/** Target instance pre-provisioned on disk so the panel needs no typing. */
export function defaultMirrorSettings(): MirrorRequest {
  const path = join(app.getPath('userData'), DEFAULT_FILE)
  if (!existsSync(path)) return { url: '', token: '' }
  try {
    const doc = JSON.parse(readFileSync(path, 'utf8')) as MirrorRequest
    return { url: text(doc.url), token: text(doc.token) }
  } catch {
    return { url: '', token: '' }
  }
}

/**
 * Import the sessions the VPS is missing, then post one metadata patch.
 * Remote-only accounts keep their own names; nothing is deleted.
 */
export async function mirrorWorkspace(request: MirrorRequest): Promise<MirrorResult> {
  const base = text(request.url).replace(/\/+$/, '')
  const token = text(request.token)
  const groups = parseGroups(request.groups)
  const bots = parseBots(request.bots)
  if (!base || !token) throw new Error('VPS 地址或 API Key 为空')
  if (bots.length === 0) throw new Error('没有可同步的 Hark bot')

  const existing = workspaceOf(await readJson(base, token, '/api/v1/workspace'))
  const imports = (await readJson(base, token, '/api/v1/accounts/imports')) as {
    accounts?: Array<{ email?: unknown }>
  }
  for (const row of imports.accounts ?? []) {
    const email = text(row.email).toLowerCase()
    if (email) existing.handles.add(email)
  }

  const tokens = await poolTokens()
  let imported = 0
  let failed = 0
  for (const bot of bots) {
    if (existing.handles.has(bot.email)) continue
    const sessionToken = tokens.get(bot.email) ?? ''
    if (!sessionToken) {
      failed += 1
      continue
    }
    const reply = await call(base, '/api/v1/accounts/import', {
      method: 'POST',
      token,
      body: { email: bot.email, sessionToken, displayName: bot.email }
    })
    if (reply.status === HTTP_OK && (reply.body as { ok?: unknown })?.ok === true) imported += 1
    else failed += 1
  }

  if (request.metadata === false) {
    return { accounts: bots.length, imported, failed, groups: 0, bots: 0, counts: null }
  }
  const payload = metadataPayload(groups, bots, existing.groups, parseQuotas(request.quotas))
  const { counts } = await postMetadata(base, token, payload)
  return {
    accounts: bots.length,
    imported,
    failed,
    groups: payload.groups.length,
    bots: payload.bots.length,
    counts
  }
}

const COUNT_KEYS = [
  'groupsCreated',
  'groupsRenamed',
  'botsMatched',
  'botsUpdated',
  'botsCreated',
  'botsUnmatched'
] as const

/**
 * Read the per object counters the metadata patch answers with. A mirrored
 * instance that only answers ok never materialized the patch, so the caller
 * needs to tell that reply apart from a real one.
 */
function mirrorCounts(body: unknown): HarkMirrorCounts | null {
  const doc = recordOf(body)
  let seen = false
  const out = {} as HarkMirrorCounts
  for (const key of COUNT_KEYS) {
    const value = doc[key]
    if (typeof value === 'number' && Number.isFinite(value)) {
      seen = true
      out[key] = value
    } else {
      out[key] = 0
    }
  }
  return seen ? out : null
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function rowsOf(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (value && typeof value === 'object') return Object.values(value as Record<string, unknown>)
  return []
}

function handleOf(row: Record<string, unknown>): string {
  return text(row.handle || row.displayName || row.email).toLowerCase()
}

/**
 * Read groups, accounts, imports and bot names from the remote BotArk so the
 * panel can diff them against the local rows.
 */
export async function pullWorkspace(request: FleetPullRequest): Promise<RemoteWorkspaceSnapshot> {
  const base = text(request.url).replace(/\/+$/, '')
  const token = text(request.token)
  if (!base || !token) throw new Error('VPS 地址或 API Key 为空')

  const workspace = await readJson(base, token, '/api/v1/workspace')
  const imports = await readJson(base, token, '/api/v1/accounts/imports')
  const root = recordOf(recordOf(workspace).workspace ?? workspace)

  const groups = remoteTree(rowsOf(root.groups))

  const handles: string[] = []
  const byId = new Map<string, string>()
  for (const item of rowsOf(root.accounts)) {
    const row = recordOf(item)
    const id = text(row.id)
    const handle = handleOf(row)
    if (!handle) continue
    handles.push(handle)
    if (id) byId.set(id, handle)
  }

  const bots: RemoteWorkspaceSnapshot['bots'] = []
  for (const item of rowsOf(root.bots)) {
    const row = recordOf(item)
    const handle = byId.get(text(row.activeAccountId)) ?? ''
    if (!handle) continue
    bots.push({ handle, name: text(row.name), groupId: text(row.groupId) })
  }

  const importHandles: string[] = []
  for (const item of rowsOf(recordOf(imports).accounts)) {
    const handle = handleOf(recordOf(item))
    if (handle) importHandles.push(handle)
  }

  const rev = root.groupsRev
  const localLocks = Array.isArray(root.localLocks)
    ? root.localLocks.filter((h): h is string => typeof h === 'string' && h.trim().length > 0).map((h) => h.trim().toLowerCase())
    : undefined
  return {
    groups,
    accounts: handles,
    imports: importHandles,
    bots,
    ...(typeof rev === 'number' && Number.isFinite(rev) ? { groupsRev: rev } : {}),
    ...(localLocks ? { localLocks } : {})
  }
}

/**
 * VPS groups with their parents, siblings sorted by the `order` key other
 * writers (HX-AIOA#906) set, falling back to array position.
 */
export function remoteTree(rows: unknown[]): RemoteWorkspaceSnapshot['groups'] {
  const parsed: Array<{ id: string; name: string; parentId?: string; order: number; at: number; localUsage?: boolean; localLocked?: boolean }> = []
  rows.forEach((item, at) => {
    const row = recordOf(item)
    const id = text(row.id)
    const name = text(row.name)
    if (!id || !name) return
    const parentId = text(row.parentId)
    const order = typeof row.order === 'number' && Number.isFinite(row.order) ? row.order : at
    parsed.push({ id, name, ...(parentId && parentId !== id ? { parentId } : {}), order, at, ...(row.localUsage === true ? { localUsage: true } : {}), ...(row.localLocked === true ? { localLocked: true } : {}) })
  })
  // Stable sort within each sibling list only; the slots each list holds stay put.
  const bySibling = new Map<string, typeof parsed>()
  for (const group of parsed) {
    const key = group.parentId ?? ''
    bySibling.set(key, [...(bySibling.get(key) ?? []), group])
  }
  for (const list of bySibling.values()) list.sort((a, b) => a.order - b.order || a.at - b.at)
  const cursor = new Map<string, number>()
  return parsed.map((slot) => {
    const key = slot.parentId ?? ''
    const index = cursor.get(key) ?? 0
    cursor.set(key, index + 1)
    const group = bySibling.get(key)![index]!
    return { id: group.id, name: group.name, ...(group.parentId ? { parentId: group.parentId } : {}), ...(group.localUsage ? { localUsage: true } : {}), ...(group.localLocked ? { localLocked: true } : {}) }
  })
}

/**
 * Cheap check before a full pull: the VPS group tree revision, or null when
 * the VPS is too old to answer it (the caller then plans in full).
 */
export async function peekGroupsRev(request: FleetPullRequest): Promise<number | null> {
  const base = text(request.url).replace(/\/+$/, '')
  const token = text(request.token)
  if (!base || !token) throw new Error('VPS 地址或 API Key 为空')
  const reply = await call(base, '/api/v1/workspace/groups', { method: 'GET', token })
  if (reply.status !== HTTP_OK) return null
  const rev = recordOf(reply.body)['groupsRev']
  return typeof rev === 'number' && Number.isFinite(rev) ? rev : null
}
