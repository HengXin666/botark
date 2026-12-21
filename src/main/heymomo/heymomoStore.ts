import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { writeJsonAtomic } from '../jsonFile'

const STORE_FILE = 'heymomo-accounts.json'

export interface StoredHeyMomoAccountRecord {
  cookie: string
  displayName?: string
  updatedAtMs: number
}

export interface ResolvedHeyMomoAccount {
  accountId: string
  cookie: string
  displayName?: string
  updatedAtMs: number
}

type StoredHeyMomoAccountMap = Record<string, StoredHeyMomoAccountRecord>

function storePath(): string {
  return join(app.getPath('userData'), STORE_FILE)
}

function readRawStore(): StoredHeyMomoAccountMap {
  try {
    if (!existsSync(storePath())) return {}
    const data = JSON.parse(readFileSync(storePath(), 'utf8')) as unknown
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {}
    return data as StoredHeyMomoAccountMap
  } catch {
    return {}
  }
}

function writeRawStore(data: StoredHeyMomoAccountMap): void {
  writeJsonAtomic(storePath(), data, 0o600)
}

export function getHeyMomoAccount(accountId: string): ResolvedHeyMomoAccount | null {
  const id = (accountId ?? '').trim()
  if (!id) return null
  const rec = readRawStore()[id]
  if (!rec?.cookie) return null
  return { accountId: id, cookie: rec.cookie, displayName: rec.displayName, updatedAtMs: rec.updatedAtMs }
}

export function listHeyMomoAccountRecords(): Array<Omit<ResolvedHeyMomoAccount, 'cookie'>> {
  return Object.entries(readRawStore())
    .filter(([, rec]) => Boolean(rec?.cookie))
    .map(([accountId, rec]) => ({
      accountId,
      displayName: rec.displayName,
      updatedAtMs: rec.updatedAtMs
    }))
}

export function saveHeyMomoAccount(args: {
  accountId: string
  cookie: string
  displayName?: string
}): ResolvedHeyMomoAccount {
  const id = args.accountId.trim()
  if (!id) throw new Error('accountId required')
  const all = readRawStore()
  const prev = all[id]
  const rec: StoredHeyMomoAccountRecord = {
    cookie: args.cookie,
    displayName: args.displayName ?? prev?.displayName,
    updatedAtMs: Date.now()
  }
  all[id] = rec
  writeRawStore(all)
  return { accountId: id, ...rec }
}

export function clearHeyMomoAccount(accountId: string): void {
  const all = readRawStore()
  if (!(accountId in all)) return
  delete all[accountId]
  writeRawStore(all)
}
