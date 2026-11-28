import { quotaPercent, type QuotaSample } from './quotaUsage'

export type QuotaAvailabilityBand = 'healthy' | 'watch' | 'low' | 'critical' | 'unavailable'

export const QUOTA_DAILY_METRIC_KEY = 'hark-daily'
export const QUOTA_POOL_METRIC_KEY = 'hark-pool'

export interface AccountQuotaAvailability {
  daily?: QuotaSample
  monthly?: QuotaSample
  binding: QuotaSample
  remainingPct: number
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

/** Remaining share of a sample, 0-100. */
export function remainingPercent(sample: Pick<QuotaSample, 'used' | 'limit' | 'unit'>): number {
  return Math.max(0, 100 - quotaPercent(sample))
}

/** Pick the sample with the least remaining share, i.e. the one that runs out first. */
export function bindingSample(samples: QuotaSample[]): QuotaSample | null {
  let binding: QuotaSample | null = null
  let lowest = Number.POSITIVE_INFINITY
  for (const sample of samples) {
    if (!sample) continue
    const remaining = remainingPercent(sample)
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
  accountId: string
): AccountQuotaAvailability | null {
  const daily = latestMetricSample(samples, accountId, QUOTA_DAILY_METRIC_KEY)
  const monthly = latestMetricSample(samples, accountId, QUOTA_POOL_METRIC_KEY)
  const candidates: QuotaSample[] = []
  if (daily) candidates.push(daily)
  if (monthly) candidates.push(monthly)
  const binding = bindingSample(candidates)
  if (!binding) return null
  const remainingPct = remainingPercent(binding)
  return { daily, monthly, binding, remainingPct, band: availabilityBand(remainingPct) }
}
