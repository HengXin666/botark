import { quotaPercent, type QuotaSample } from './quotaUsage'

export type QuotaAvailabilityBand = 'healthy' | 'watch' | 'low' | 'critical' | 'unavailable'

export const QUOTA_DAILY_METRIC_KEY = 'hark-daily'
export const QUOTA_POOL_METRIC_KEY = 'hark-pool'

export interface AccountQuotaAvailability {
  daily?: QuotaSample
  monthly?: QuotaSample
  binding: QuotaSample
  remainingPct: number
  usedPct: number
  band: QuotaAvailabilityBand
}

/** Grade the remaining share into the five availability bands. */
export function availabilityBand(remainingPct: number): QuotaAvailabilityBand {
  const pct = Number.isFinite(remainingPct) ? remainingPct : 0
  if (pct >= 80) return 'healthy'
  if (pct >= 60) return 'watch'
  if (pct >= 20) return 'low'
  if (pct >= 5) return 'critical'
  return 'unavailable'
}

/** Remaining share of a sample, 0-100. A window that already reset reads as full. */
export function remainingPercent(
  sample: Pick<QuotaSample, 'used' | 'limit' | 'unit' | 'periodEnd'>,
  now = Date.now()
): number {
  if (sample.periodEnd && sample.periodEnd <= now) return 100
  return Math.max(0, 100 - quotaPercent(sample))
}

/** Pick the sample with the least remaining share, i.e. the one that runs out first. */
export function bindingSample(samples: QuotaSample[], now = Date.now()): QuotaSample | null {
  let binding: QuotaSample | null = null
  let lowest = Number.POSITIVE_INFINITY
  for (const sample of samples) {
    if (!sample) continue
    const remaining = remainingPercent(sample, now)
    if (remaining < lowest) {
      lowest = remaining
      binding = sample
    }
  }
  return binding
}

function latestMetricSample(
  samples: QuotaSample[],
  accountId: string,
  metricKey: string
): QuotaSample | undefined {
  let latest: QuotaSample | undefined
  for (const sample of samples) {
    if (!sample || sample.accountId !== accountId || sample.metricKey !== metricKey) continue
    if (!latest || sample.capturedAt >= latest.capturedAt) latest = sample
  }
  return latest
}

/** Daily and monthly meters of one account plus the tighter of the two. */
export function accountQuotaAvailability(
  samples: QuotaSample[],
  accountId: string,
  now = Date.now()
): AccountQuotaAvailability | null {
  const fresh = samples.filter((sample) => !sample.periodEnd || sample.periodEnd > now)
  const daily = latestMetricSample(fresh, accountId, QUOTA_DAILY_METRIC_KEY)
  const monthly = latestMetricSample(fresh, accountId, QUOTA_POOL_METRIC_KEY)
  const candidates: QuotaSample[] = []
  if (daily) candidates.push(daily)
  if (monthly) candidates.push(monthly)
  const binding = bindingSample(candidates, now)
  if (!binding) return null
  const remainingPct = remainingPercent(binding, now)
  return {
    daily,
    monthly,
    binding,
    remainingPct,
    usedPct: Math.max(0, 100 - remainingPct),
    band: availabilityBand(remainingPct)
  }
}

function formatDay(ms: number): string {
  const date = new Date(ms)
  return date.getMonth() + 1 + '月' + date.getDate() + '日'
}

function hoursUntil(ms: number, now: number): number {
  return Math.max(0, ms - now) / 3_600_000
}

/** Human sentence for when the binding quota window resets. */
export function quotaRefreshHint(quota: AccountQuotaAvailability, now = Date.now()): string {
  const end = quota.binding.periodEnd
  if (!end) return ''
  if (quota.binding.metricKey === QUOTA_POOL_METRIC_KEY) {
    if (quota.remainingPct < 5) return '本月额度已用完, ' + formatDay(end) + ' 刷新'
    return '本月剩余 ' + Math.round(quota.remainingPct) + '%, ' + formatDay(end) + ' 刷新'
  }
  const hours = hoursUntil(end, now)
  if (hours <= 0) return '即将刷新'
  if (hours < 1) return Math.max(1, Math.round(hours * 60)) + ' 分钟后刷新'
  return Math.round(hours * 10) / 10 + ' 小时后刷新'
}

function resetShort(sample: QuotaSample, remainingPct: number, now: number): string {
  const end = sample.periodEnd
  if (!end) return ''
  if (sample.metricKey === QUOTA_POOL_METRIC_KEY) {
    if (remainingPct < 5) return '已用完'
    const date = new Date(end)
    return date.getMonth() + 1 + '-' + date.getDate()
  }
  const hours = hoursUntil(end, now)
  if (hours <= 0) return '即将'
  if (hours < 1) return Math.max(1, Math.round(hours * 60)) + 'm'
  if (hours >= 24) return Math.round((hours / 24) * 10) / 10 + 'd'
  return Math.round(hours * 10) / 10 + 'h'
}

/** Very short form for the row corner, e.g. 5.2h or 12-28. */
export function quotaRefreshShort(quota: AccountQuotaAvailability, now = Date.now()): string {
  return resetShort(quota.binding, quota.remainingPct, now)
}

export type QuotaWindowKind = 'day' | 'week' | 'month'

export const QUOTA_WINDOW_LABEL: Record<QuotaWindowKind, string> = { day: '日', week: '周', month: '月' }

/** One meter of an account drawn as its own line: which window, how much is left, when it resets. */
export interface QuotaWindowLine {
  kind: QuotaWindowKind
  sample: QuotaSample
  remainingPct: number
  band: QuotaAvailabilityBand
  reset: string
}

const WEEK_WINDOW_MIN_MS = 36 * 3_600_000

/** The short meter is weekly when its reset is more than 36 hours after the read, else daily. */
export function shortWindowKind(sample: Pick<QuotaSample, 'capturedAt' | 'periodEnd'>): QuotaWindowKind {
  return sample.periodEnd && sample.periodEnd - sample.capturedAt > WEEK_WINDOW_MIN_MS ? 'week' : 'day'
}

function windowLine(kind: QuotaWindowKind, sample: QuotaSample, now: number): QuotaWindowLine {
  const remainingPct = remainingPercent(sample, now)
  return { kind, sample, remainingPct, band: availabilityBand(remainingPct), reset: resetShort(sample, remainingPct, now) }
}

/** Short window first, then the month. Empty unless the account has both, so a single meter keeps the one-bar row. */
export function quotaWindowLines(quota: AccountQuotaAvailability, now = Date.now()): QuotaWindowLine[] {
  if (!quota.daily || !quota.monthly) return []
  return [windowLine(shortWindowKind(quota.daily), quota.daily, now), windowLine('month', quota.monthly, now)]
}
