/**
 * Hot-watch the local Hark gateway's account pool.
 *
 * Accounts can enter the pool outside the registration job: POST
 * /api/accounts/import, or editing accounts.json directly. Those paths do not
 * emit anything, so poll the gateway's export view (it re-reads the pool file
 * every call, unlike /health's cached pool) and import only emails that were
 * not in the previous snapshot.
 */
import { useBotStore } from '@/store/botStore'
import { findHarkAccountId, harkPoolAccountId } from '@shared/harkPool'
import { syncHarkPool } from './harkPoolSync'

const EXPORT_URL = 'http://localhost:8920/api/accounts/export'
const SEEN_KEY = 'botark:hark-pool-seen-v1'
const POLL_MS = 15_000

export interface HarkPoolWatchTick {
  newEmails: string[]
  added: number
  failed: number
}

function normalizeEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

export function poolEmailsFromExport(body: unknown): string[] {
  const accounts = (body as { accounts?: unknown } | null)?.accounts
  if (!Array.isArray(accounts)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const row of accounts) {
    const email = normalizeEmail((row as { email?: unknown } | null)?.email)
    if (!email || seen.has(email)) continue
    seen.add(email)
    out.push(email)
  }
  return out
}

/** Emails present in the current pool snapshot but not in the previous one. */
export function newHarkPoolEmails(emails: string[], seen: Iterable<string>): string[] {
  const known = new Set<string>()
  for (const raw of seen) known.add(normalizeEmail(raw))
  const out: string[] = []
  for (const raw of emails) {
    const email = normalizeEmail(raw)
    if (!email || known.has(email) || out.includes(email)) continue
    out.push(email)
  }
  return out
}

function readSeen(): Set<string> | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(SEEN_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return null
    return new Set(parsed.map((email) => normalizeEmail(email)).filter(Boolean))
  } catch {
    return null
  }
}

function writeSeen(emails: Iterable<string>): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(SEEN_KEY, JSON.stringify([...new Set([...emails].map((e) => normalizeEmail(e)).filter(Boolean))]))
  } catch {
    /* localStorage full or blocked: the watcher still works for this page life */
  }
}

/**
 * One watcher tick. The first successful tick records the current pool as the
 * baseline (no import); later ticks import only newly appeared emails.
 */
export async function tickHarkPoolWatch(): Promise<HarkPoolWatchTick> {
  const res = await fetch(EXPORT_URL, { cache: 'no-store' })
  if (!res.ok) throw new Error(`Hark 网关账号导出返回 ${res.status}`)
  const emails = poolEmailsFromExport(await res.json())
  const seen = readSeen()
  if (seen === null) {
    writeSeen(emails)
    return { newEmails: [], added: 0, failed: 0 }
  }
  const fresh = newHarkPoolEmails(emails, seen).filter((email) => {
    const accounts = useBotStore.getState().accounts
    return !findHarkAccountId(accounts, email) && !accounts[harkPoolAccountId(email)]
  })
  if (fresh.length === 0) {
    writeSeen(new Set([...seen, ...emails]))
    return { newEmails: [], added: 0, failed: 0 }
  }
  const result = await syncHarkPool(undefined, { emails: fresh })
  writeSeen(new Set([...seen, ...emails]))
  return { newEmails: fresh, added: result.added, failed: result.failed }
}

/** Start polling the pool while this page is alive. Returns the stop function. */
export function startHarkPoolWatch(): () => void {
  let stopped = false
  let busy = false
  const tick = async (): Promise<void> => {
    if (stopped || busy) return
    busy = true
    try {
      const result = await tickHarkPoolWatch()
      if (result.newEmails.length > 0) {
        console.info('[hark-pool] hot update', result)
      }
    } catch {
      /* gateway may not be running; try again on the next tick */
    } finally {
      busy = false
    }
  }
  void tick()
  const timer = window.setInterval(() => void tick(), POLL_MS)
  return () => {
    stopped = true
    window.clearInterval(timer)
  }
}
