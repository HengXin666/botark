import { useEffect } from 'react'
import type { QuotaSample } from '@shared/quotaUsage'
import { getBridge } from '@/lib/bridge'
import { loadQuotaSamples, recordQuotaSamples } from '@/lib/quotaUsageHistory'
import { loadQuotaFetchStatus, recordQuotaFetchStatus, type QuotaFetchStatus } from '@/lib/quotaFetchStatus'
import { samplesFromDotRateLimits, samplesFromHarkSummary, samplesFromMuseSnapshot } from '@/lib/quotaUsageSources'
import { useBotStore } from '@/store/botStore'
import { MIRRORED_QUOTA_FRESH_MS } from '@shared/workspaceMetadata'

export interface QuotaCollectReport {
  samples: QuotaSample[]
  attempted: number
  failed: number
  /** Supported accounts skipped because they are offline/error. */
  offline: number
  /** Accounts whose platform exposes no quota API. */
  unsupported: number
}

function accountName(account: { displayName?: string; handle?: string; id: string }): string {
  return account.displayName?.trim() || account.handle?.trim() || account.id
}

interface CollectOptions {
  /** Skip accounts read (successfully or not) within this window; 0 reads everything. */
  skipReadWithin?: number
  /** Called with each account's result as soon as it arrives. */
  onAccount?: (accountId: string, samples: QuotaSample[], error?: string) => void
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 160)
}

async function readAccount(
  account: { id: string; platformId: string; displayName?: string; handle?: string },
  now: number
): Promise<QuotaSample[] | null> {
  const name = accountName(account)
  if (account.platformId === 'meta-muse') {
    const muse = getBridge()?.muse
    if (!muse?.refreshQuota) return null
    return samplesFromMuseSnapshot(account.id, name, await muse.refreshQuota(account.id), now)
  }
  if (account.platformId === 'hark') {
    const hark = getBridge()?.hark
    if (!hark?.rpc) return null
    const result = await hark.rpc({ accountId: account.id, op: 'call', method: 'GET', path: '/billing/summary' })
    if (!result.ok) throw new Error(result.message || 'Hark billing unavailable')
    return samplesFromHarkSummary(account.id, name, result.data, now)
  }
  if (account.platformId === 'dot') {
    const dot = getBridge()?.dot
    if (!dot?.rpc) return null
    const result = await dot.rpc({ accountId: account.id, op: 'rateLimits' })
    if (!result.ok) throw new Error(result.message || 'Dot rate limits unavailable')
    return samplesFromDotRateLimits(account.id, name, result.data, now)
  }
  return null
}

/**
 * Probe whichever quota APIs the current shell exposes, stalest account first.
 * Desktop has Muse, Hark and Dot bridges; the Android shell exposes Hark directly.
 * Unsupported platforms are skipped rather than reported as errors.
 */
export async function collectQuotaUsage(now = Date.now(), options: CollectOptions = {}): Promise<QuotaCollectReport> {
  const state = useBotStore.getState()
  const supported = Object.values(state.accounts).filter(
    (account) =>
      account.platformId === 'meta-muse' || account.platformId === 'hark' || account.platformId === 'dot'
  )
  // Quota pages must account for every account. Offline rows are reported as
  // offline instead of disappearing; only connected accounts are probed.
  const connected = supported.filter(
    (account) => account.status === 'online' || account.status === 'busy' || account.status === 'attention'
  )
  const lastRead = new Map<string, number>()
  const mirroredAt = new Map<string, number>()
  for (const sample of loadQuotaSamples()) {
    lastRead.set(sample.accountId, Math.max(lastRead.get(sample.accountId) ?? 0, sample.capturedAt))
    if (sample.source === 'mirror') {
      mirroredAt.set(sample.accountId, Math.max(mirroredAt.get(sample.accountId) ?? 0, sample.capturedAt))
    }
  }
  for (const [accountId, status] of Object.entries(loadQuotaFetchStatus())) {
    lastRead.set(accountId, Math.max(lastRead.get(accountId) ?? 0, status.at))
  }
  const skipWithin = options.skipReadWithin ?? 0
  // A periodic sweep trusts a reading the desktop pushed until it ages out;
  // a manual refresh (skipWithin 0) always asks the provider.
  const due = (account: { id: string }): boolean =>
    now - (lastRead.get(account.id) ?? 0) >= skipWithin &&
    now - (mirroredAt.get(account.id) ?? 0) >= MIRRORED_QUOTA_FRESH_MS
  const accounts = connected
    .filter((account) => skipWithin <= 0 || due(account))
    .sort((left, right) => (lastRead.get(left.id) ?? 0) - (lastRead.get(right.id) ?? 0))
  const collected: QuotaSample[] = []
  let attempted = 0
  let failed = 0

  const run = async (account: (typeof accounts)[number]): Promise<void> => {
    try {
      const samples = await readAccount(account, now)
      if (samples === null) return
      attempted += 1
      collected.push(...samples)
      options.onAccount?.(account.id, samples)
    } catch (error) {
      attempted += 1
      failed += 1
      options.onAccount?.(account.id, [], errorText(error))
    }
  }

  // Keep Hark's 80 accounts from opening 80 TLS/keychain requests at once.
  const concurrency = 6
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < accounts.length) {
      const account = accounts[cursor++]
      if (account) await run(account)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, accounts.length) }, () => worker()))
  return {
    samples: collected,
    attempted,
    failed,
    offline: supported.length - connected.length,
    unsupported: Object.values(state.accounts).length - supported.length
  }
}

const FLUSH_MS = 1_000
let running: Promise<QuotaCollectReport> | null = null

/** Read quotas and persist each account's result within a second of it arriving, one sweep at a time. */
export function collectAndRecordQuotaUsage(now = Date.now(), skipReadWithin = 0): Promise<QuotaCollectReport> {
  if (running) return running
  let samples: QuotaSample[] = []
  let statuses: Record<string, QuotaFetchStatus> = {}
  let timer: ReturnType<typeof setTimeout> | null = null
  const flush = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
    if (samples.length > 0) recordQuotaSamples(samples, Date.now())
    if (Object.keys(statuses).length > 0) recordQuotaFetchStatus(statuses)
    samples = []
    statuses = {}
  }
  running = collectQuotaUsage(now, {
    skipReadWithin,
    onAccount: (accountId, accountSamples, error) => {
      samples.push(...accountSamples)
      statuses[accountId] = error ? { at: Date.now(), ok: false, error } : { at: Date.now(), ok: true }
      if (!timer) timer = setTimeout(flush, FLUSH_MS)
    }
  }).finally(() => {
    flush()
    running = null
  })
  return running
}

/** Sample on mount and every few minutes while a shell is open; accounts read recently are not read again. */
export function useQuotaUsageCollector(intervalMs = 5 * 60_000): void {
  useEffect(() => {
    let disposed = false
    const run = () => {
      if (disposed) return
      void collectAndRecordQuotaUsage(Date.now(), intervalMs - 30_000)
    }
    run()
    const timer = window.setInterval(run, intervalMs)
    return () => {
      disposed = true
      window.clearInterval(timer)
    }
  }, [intervalMs])
}
