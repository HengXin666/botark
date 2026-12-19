/**
 * Remote Muse account registry.
 *
 * The Muse registration service pushes freshly registered Muse credentials over
 * the BotArk REST API.  Cookies are written straight into the account partition
 * so the account is signed in without another one-time-code round; this file
 * only remembers the non-secret metadata for the Web UI.
 */
import { app, session as electronSession } from 'electron'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { partitionForAccount } from '../webContentsViewManager'

export interface MuseRemoteCookie {
  name: string
  value: string
  domain?: string
  path?: string
  expires?: number
  secure?: boolean
  httpOnly?: boolean
  sameSite?: string
}

export interface MuseRemoteImportInput {
  accountId?: unknown
  email?: unknown
  inboxUrl?: unknown
  hatchSess?: unknown
  displayName?: unknown
  status?: unknown
  jobId?: unknown
  cookies?: unknown
}

export interface MuseRemoteImportRecord {
  accountId: string
  email: string
  inboxUrl: string
  displayName: string
  status: string
  importedAt: number
  jobId?: string
}

interface RemoteMuseFile {
  version: 1
  accounts: MuseRemoteImportRecord[]
}

const FILE_NAME = 'remote-muse-accounts.json'
const ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,100}$/

function storePath(): string {
  return join(app.getPath('userData'), FILE_NAME)
}

function emptyFile(): RemoteMuseFile {
  return { version: 1, accounts: [] }
}

function readFile(): RemoteMuseFile {
  const path = storePath()
  if (!existsSync(path)) return emptyFile()
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<RemoteMuseFile>
    return {
      version: 1,
      accounts: Array.isArray(parsed.accounts)
        ? parsed.accounts.filter((row): row is MuseRemoteImportRecord => {
            return Boolean(row) && typeof row === 'object' && typeof row.accountId === 'string' && typeof row.email === 'string'
          })
        : []
    }
  } catch {
    return emptyFile()
  }
}

function writeFile(doc: RemoteMuseFile): void {
  const path = storePath()
  mkdirSync(dirname(path), { recursive: true })
  const tmp = path + '.tmp'
  writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 })
  renameSync(tmp, path)
  try {
    chmodSync(path, 0o600)
  } catch {
    /* best effort on filesystems without POSIX modes */
  }
}

function accountIdFor(email: string): string {
  const slug = email.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  return 'acc_muse_' + (slug || 'account')
}

function emailOf(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function inboxUrlOf(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return ''
  try {
    const parsed = new URL(value.trim())
    if (parsed.protocol === 'https:') return parsed.toString()
    if (parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) return parsed.toString()
  } catch {
    return ''
  }
  return ''
}

function mapSameSite(value: unknown): 'unspecified' | 'no_restriction' | 'lax' | 'strict' {
  const v = String(value || '').toLowerCase()
  if (v === 'strict') return 'strict'
  if (v === 'lax') return 'lax'
  if (v === 'none' || v === 'no_restriction') return 'no_restriction'
  return 'unspecified'
}

/** Write registration-service cookies into the account's persist partition. */
export async function applyRemoteMuseCookies(accountId: string, rawCookies: unknown): Promise<number> {
  if (!Array.isArray(rawCookies)) return 0
  const ses = electronSession.fromPartition(partitionForAccount(accountId))
  let applied = 0
  for (const raw of rawCookies) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    const name = typeof row.name === 'string' ? row.name : ''
    const value = typeof row.value === 'string' ? row.value : ''
    if (!name || !value) continue
    const domain = typeof row.domain === 'string' && row.domain ? row.domain : '.muse.ai'
    const path = typeof row.path === 'string' && row.path.startsWith('/') ? row.path : '/'
    const host = domain.replace(/^\./, '')
    const expires = Number(row.expires || row.expirationDate || 0)
    try {
      await ses.cookies.set({
        url: 'https://' + host + path,
        name,
        value,
        domain,
        path,
        secure: row.secure !== false,
        httpOnly: row.httpOnly === true,
        sameSite: mapSameSite(row.sameSite),
        ...(expires > 0 ? { expirationDate: expires } : {})
      })
      applied += 1
    } catch {
      /* skip individual cookie errors */
    }
  }
  await ses.cookies.flushStore().catch(() => undefined)
  return applied
}

/** List accounts imported through the registration-service API, newest last. */
export function listRemoteMuseImports(): MuseRemoteImportRecord[] {
  return readFile().accounts.slice().sort((a, b) => a.importedAt - b.importedAt)
}

/** Find an existing record by email; emails are the stable external identity. */
export function findRemoteMuseImport(email: string): MuseRemoteImportRecord | undefined {
  const needle = emailOf(email)
  return readFile().accounts.find((row) => row.email.toLowerCase() === needle)
}

/** Validate and store one pushed Muse registration credential. */
export async function importRemoteMuseAccount(input: MuseRemoteImportInput): Promise<MuseRemoteImportRecord> {
  const email = emailOf(input.email)
  if (!email || !email.includes('@')) throw new Error('email 不是合法邮箱')
  const inboxUrl = inboxUrlOf(input.inboxUrl)
  if (!inboxUrl) throw new Error('inboxUrl 不是合法地址')

  const existing = findRemoteMuseImport(email)
  let accountId = typeof input.accountId === 'string' ? input.accountId.trim() : ''
  if (!ACCOUNT_ID_RE.test(accountId)) accountId = existing?.accountId || accountIdFor(email)
  if (existing) accountId = existing.accountId

  const hatchSess = typeof input.hatchSess === 'string' ? input.hatchSess.trim() : ''
  const rawCookies = Array.isArray(input.cookies)
    ? input.cookies
    : hatchSess
      ? [{ name: 'hatch_sess', value: hatchSess, domain: '.muse.ai', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]
      : []
  const cookiesApplied = await applyRemoteMuseCookies(accountId, rawCookies)
  const record: MuseRemoteImportRecord = {
    accountId,
    email,
    inboxUrl,
    displayName: (typeof input.displayName === 'string' ? input.displayName.trim() : '') || email,
    status: typeof input.status === 'string' && input.status.trim() ? input.status.trim() : 'registered',
    importedAt: Date.now(),
    ...(typeof input.jobId === 'string' && input.jobId ? { jobId: input.jobId } : {})
  }
  const doc = readFile()
  const next = doc.accounts.filter((row) => row.accountId !== accountId && row.email.toLowerCase() !== email)
  next.push(record)
  writeFile({ version: 1, accounts: next })
  // Expose cookie count only in the return value for callers that report it.
  return Object.assign({}, record, cookiesApplied ? { cookiesApplied } : {})
}
