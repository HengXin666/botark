import { describe, expect, it } from 'vitest'
import type { QuotaSample } from './quotaUsage'
import {
  accountQuotaAvailability,
  availabilityBand,
  bindingSample,
  remainingPercent
} from './quotaAvailability'

const NOW = new Date('2026-11-25T12:00:00+08:00').getTime()

function sample(overrides: Partial<QuotaSample> = {}): QuotaSample {
  return {
    accountId: 'acc-1',
    platformId: 'hark',
    accountName: 'Hark 秘书',
    metricKey: 'hark-daily',
    metricLabel: '今日额度',
    unit: 'tokens',
    used: 20,
    limit: 100,
    capturedAt: NOW,
    ...overrides
  }
}

describe('availabilityBand', () => {
  it('covers the 80, 60, 20 and 5 boundaries', () => {
    expect(availabilityBand(100)).toBe('healthy')
    expect(availabilityBand(80)).toBe('healthy')
    expect(availabilityBand(79.9)).toBe('watch')
    expect(availabilityBand(60)).toBe('watch')
    expect(availabilityBand(59.9)).toBe('low')
    expect(availabilityBand(20)).toBe('low')
    expect(availabilityBand(19.9)).toBe('critical')
    expect(availabilityBand(5)).toBe('critical')
    expect(availabilityBand(4.9)).toBe('unavailable')
  })

  it('treats missing values as unavailable', () => {
    expect(availabilityBand(0)).toBe('unavailable')
    expect(availabilityBand(Number.NaN)).toBe('unavailable')
  })
})

describe('remainingPercent', () => {
  it('converts token and percent samples into a remaining share', () => {
    expect(remainingPercent(sample({ used: 25, limit: 100 }))).toBe(75)
    expect(remainingPercent(sample({ unit: 'percent', used: 42, limit: 100 }))).toBe(58)
    expect(remainingPercent(sample({ used: 200, limit: 100 }))).toBe(0)
  })
})

describe('bindingSample', () => {
  it('returns the sample that runs out first', () => {
    const daily = sample({ metricKey: 'hark-daily', used: 60, limit: 100 })
    const monthly = sample({ metricKey: 'hark-pool', used: 90, limit: 100 })
    expect(bindingSample([daily, monthly])).toBe(monthly)
    expect(bindingSample([])).toBeNull()
  })

  it('keeps the first sample on a tie', () => {
    const daily = sample({ metricKey: 'hark-daily', used: 50, limit: 100 })
    const monthly = sample({ metricKey: 'hark-pool', used: 50, limit: 100 })
    expect(bindingSample([daily, monthly])).toBe(daily)
  })
})

describe('accountQuotaAvailability', () => {
  it('joins the latest daily and monthly samples of one account', () => {
    const old = sample({ capturedAt: NOW - 60_000, used: 10, limit: 100 })
    const daily = sample({ capturedAt: NOW, used: 70, limit: 100 })
    const monthly = sample({ metricKey: 'hark-pool', metricLabel: '本月额度', used: 20, limit: 100 })
    const other = sample({ accountId: 'acc-2', used: 100, limit: 100 })
    const result = accountQuotaAvailability([old, daily, monthly, other], 'acc-1')
    expect(result?.daily).toBe(daily)
    expect(result?.monthly).toBe(monthly)
    expect(result?.binding).toBe(daily)
    expect(result?.remainingPct).toBe(30)
    expect(result?.band).toBe('low')
  })

  it('uses the tighter meter whichever window it belongs to', () => {
    const daily = sample({ used: 10, limit: 100 })
    const monthly = sample({ metricKey: 'hark-pool', used: 96, limit: 100 })
    const result = accountQuotaAvailability([daily, monthly], 'acc-1')
    expect(result?.binding).toBe(monthly)
    expect(result?.remainingPct).toBe(4)
    expect(result?.band).toBe('unavailable')
  })

  it('returns null when the account has no samples', () => {
    expect(accountQuotaAvailability([sample()], 'acc-missing')).toBeNull()
  })
})
