/**
 * Distributed Muse session vault.
 *
 * The primary (the VPS deployment) is the only source of truth for Muse
 * sessions. It exports the cookies of every account that currently has a
 * non-empty hatch_sess; replicas replace their local copy with that snapshot.
 * Replicas never log in on their own: a second Muse login revokes the token
 * the other node is using.
 */
import { session as electronSession } from 'electron'
import { partitionForAccount } from '../webContentsViewManager'

export interface MuseVaultCookie {
  name: string
  value: string
  domain?: string
  path?: string
  expires?: number
  secure?: boolean
  httpOnly?: boolean
  sameSite?: string
}

export interface MuseVaultEntry {
  platformId: 'meta-muse'
  cookies: MuseVaultCookie[]
}

export type MuseVault = Record<string, MuseVaultEntry>

export const AUTH_COOKIE_NAMES = ['hatch_sess', 'hatch_gw', 'hatch_vml'] as const
const AUTH_NAMES = new Set<string>(AUTH_COOKIE_NAMES)

/** Partitions this process has already rewritten through clearStorageData. */
const cleanedPartitions = new Set<string>()

function isAuthCookie(name: string, domain: string | undefined): boolean {
  return AUTH_NAMES.has(name) && isMuseDomain(domain)
}

/**
 * Rebuild the cookie jar with the given muse.ai auth rows and keep every other
 * cookie. `cookies.remove` cannot delete a hidden duplicate row (it is keyed by
 * name + domain + path + cross-site-ancestor flag), so a stale hatch_sess can
 * survive a write and later be served back as the session. Wiping the cookie
 * store and writing the non-auth rows back is the only way to make the auth
 * set exact.
 */
export async function replaceMuseAuthCookies(
  ses: Electron.Session,
  authRows: MuseVaultCookie[],
  cacheKey?: string
): Promise<number> {
  const existing = await ses.cookies.get({}).catch(() => [])
  const existingAuth = existing.filter((cookie) => isAuthCookie(cookie.name, cookie.domain))
  const same =
    existingAuth.length === authRows.length &&
    existingAuth.every((cookie) => typeof cookie.expirationDate === 'number' && cookie.expirationDate > 0) &&
    authRows.every((row) =>
      existingAuth.some(
        (cookie) =>
          cookie.name === row.name &&
          cookie.value === row.value &&
          (cookie.domain || '') === (row.domain || '') &&
          (cookie.path || '/') === (row.path || '/')
      )
    )
  if (same && (!cacheKey || cleanedPartitions.has(cacheKey))) return 0
  const keep = existing.filter((cookie) => !isAuthCookie(cookie.name, cookie.domain))
  await ses.clearStorageData({ storages: ['cookies'] })
  const seen = new Set<string>()
  for (const cookie of keep) {
    if (!cookie.name || !cookie.value) continue
    const key = `${cookie.name}|${cookie.domain || ''}|${cookie.path || '/'}`
    if (seen.has(key)) continue
    seen.add(key)
    const host = (cookie.domain || 'muse.ai').replace(/^\./, '')
    try {
      await ses.cookies.set({
        url: `https://${host}${cookie.path || '/'}`,
        name: cookie.name,
        value: cookie.value,
        ...(cookie.domain ? { domain: cookie.domain } : {}),
        path: cookie.path || '/',
        secure: cookie.secure !== false,
        httpOnly: cookie.httpOnly === true,
        sameSite: mapSameSite(cookie.sameSite),
        ...(cookie.expirationDate ? { expirationDate: cookie.expirationDate } : {})
      })
    } catch {
      /* keep going; unrelated malformed cookies must not block the session */
    }
  }
  let applied = 0
  // Electron treats a cookie that is stored without expirationDate as a
  // session cookie; SQLite keeps has_expires=0 and Chromium drops it when the
  // network service restarts (container restart, app quit). Muse's hatch_* auth
  // cookies are therefore written as 30-day persistent cookies so the
  // authoritative VPS session survives a restart.
  const persistentExpiry = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30
  for (const row of authRows) {
    const host = (row.domain || '.muse.ai').replace(/^\./, '')
    try {
      await ses.cookies.set({
        url: 'https://' + host + (row.path || '/'),
        name: row.name,
        value: row.value,
        domain: row.domain,
        path: row.path || '/',
        secure: row.secure !== false,
        httpOnly: row.httpOnly === true,
        sameSite: mapSameSite(row.sameSite),
        expirationDate: row.expires && row.expires > Date.now() / 1000 ? row.expires : persistentExpiry
      })
      applied += 1
    } catch {
      /* skip an individual malformed cookie */
    }
  }
  await ses.cookies.flushStore().catch(() => undefined)
  if (cacheKey) cleanedPartitions.add(cacheKey)
  return applied
}

/** Drop every muse.ai auth cookie and keep the rest of the partition cookies. */
export async function clearMuseAuthCookies(ses: Electron.Session): Promise<void> {
  await replaceMuseAuthCookies(ses, [])
}

function isMuseDomain(domain: string | undefined): boolean {
  const host = (domain || '').replace(/^\./, '').toLowerCase()
  return host === 'muse.ai' || host.endsWith('.muse.ai')
}

function mapSameSite(value: unknown): 'unspecified' | 'no_restriction' | 'lax' | 'strict' {
  const v = String(value || '').toLowerCase()
  if (v === 'strict') return 'strict'
  if (v === 'lax') return 'lax'
  if (v === 'none' || v === 'no_restriction') return 'no_restriction'
  return 'unspecified'
}

/** Cookies of one account's muse.ai session, or [] when it has no hatch_sess. */
export async function readMuseVaultCookies(accountId: string): Promise<MuseVaultCookie[]> {
  const ses = electronSession.fromPartition(partitionForAccount(accountId))
  const all = await ses.cookies.get({}).catch(() => [])
  const muse = all.filter((cookie) => cookie.name && cookie.value && AUTH_NAMES.has(cookie.name) && isMuseDomain(cookie.domain))
  if (!muse.some((cookie) => cookie.name === 'hatch_sess' && cookie.value)) return []
  return muse.map((cookie) => ({
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path || '/',
    ...(cookie.expirationDate ? { expires: cookie.expirationDate } : {}),
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite
  }))
}

/** Primary side: the current authoritative Muse sessions keyed by account key. */
export async function collectMuseVault(
  entries: Array<{ account: string; platformId: string }>,
  localIds: { get(account: string): string | undefined }
): Promise<MuseVault> {
  const out: MuseVault = {}
  for (const entry of entries) {
    if (entry.platformId !== 'meta-muse' || out[entry.account]) continue
    const accountId = localIds.get(entry.account)
    if (!accountId) continue
    try {
      const cookies = await readMuseVaultCookies(accountId)
      if (cookies.length > 0) out[entry.account] = { platformId: 'meta-muse', cookies }
    } catch {
      /* a missing partition is simply an account this node cannot share */
    }
  }
  return out
}

/** Replace one account's muse.ai auth cookies and keep the partition's other cookies. */
export async function applyMuseVaultCookies(accountId: string, rawCookies: unknown): Promise<number> {
  if (!Array.isArray(rawCookies)) return 0
  const rows: MuseVaultCookie[] = []
  for (const raw of rawCookies) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    const name = typeof row['name'] === 'string' ? row['name'] : ''
    const value = typeof row['value'] === 'string' ? row['value'] : ''
    if (!name || !value || !isMuseDomain(typeof row['domain'] === 'string' ? row['domain'] : '.muse.ai')) continue
    rows.push({
      name,
      value,
      domain: typeof row['domain'] === 'string' && row['domain'] ? row['domain'] : '.muse.ai',
      path: typeof row['path'] === 'string' && row['path'].startsWith('/') ? row['path'] : '/',
      ...(Number(row['expires'] || row['expirationDate'] || 0) > 0 ? { expires: Number(row['expires'] || row['expirationDate']) } : {}),
      secure: row['secure'] !== false,
      httpOnly: row['httpOnly'] === true,
      sameSite: String(row['sameSite'] || '')
    })
  }
  if (!rows.some((row) => row.name === 'hatch_sess' && row.value)) return 0
  // Only the session cookies are replicated; device cookies stay node-local.
  const authRows = rows.filter((row) => AUTH_NAMES.has(row.name))
  const ses = electronSession.fromPartition(partitionForAccount(accountId))
  return replaceMuseAuthCookies(ses, authRows, partitionForAccount(accountId))
}

/** Replica side: apply the primary snapshot to the accounts this node already knows. */
export async function applyMuseVaultSnapshot(
  vault: unknown,
  localIds: { get(account: string): string | undefined }
): Promise<string[]> {
  if (!vault || typeof vault !== 'object' || Array.isArray(vault)) return []
  const applied: string[] = []
  for (const [account, raw] of Object.entries(vault as Record<string, unknown>)) {
    if (!account.startsWith('meta-muse:')) continue
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const entry = raw as { platformId?: unknown; cookies?: unknown }
    if (entry.platformId !== 'meta-muse') continue
    const accountId = localIds.get(account)
    if (!accountId) continue
    try {
      const count = await applyMuseVaultCookies(accountId, entry.cookies)
      if (count > 0) applied.push(accountId)
    } catch {
      /* keep going; another account may still apply */
    }
  }
  return applied
}
