import { describe, expect, it } from 'vitest'
import type { QuotaSample } from './quotaUsage'
import {
  accountQuotaAvailability,
  availabilityBand,
  bindingSample,
  quotaRefreshHint,
  quotaRefreshShort,
  quotaWindowLines,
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

describe('quota refresh hints', () => {
  const base = (metricKey: string, used: number, limit: number, periodEnd: number) => ({
    accountId: 'a',
    platformId: 'hark',
    accountName: 'a',
    metricKey,
    metricLabel: metricKey,
    unit: 'tokens' as const,
    used,
    limit,
    periodEnd,
    capturedAt: Date.now()
  })
  const now = Date.UTC(2026, 10, 29, 4, 0, 0)

  it('says how many hours until a daily reset', () => {
    const quota = accountQuotaAvailability(
      [base('hark-daily', 8_800_000, 16_000_000, now + 5.2 * 3_600_000)],
      'a',
      now
    )
    expect(quota && quotaRefreshHint(quota, now)).toContain('5.2 小时后刷新')
    expect(quota && quotaRefreshShort(quota, now)).toBe('5.2h')
  })

  it('falls back to the month date when the month is the binding window', () => {
    const quota = accountQuotaAvailability(
      [
        base('hark-daily', 1_000_000, 16_000_000, now + 3 * 3_600_000),
        base('hark-pool', 70_000_000, 80_000_000, now + 20 * 24 * 3_600_000)
      ],
      'a',
      now
    )
    expect(quota && quotaRefreshHint(quota, now)).toContain('本月剩余')
    expect(quota && quotaRefreshShort(quota, now)).toMatch(/\d+-\d+/)
  })

  it('marks a spent month with the next refresh date', () => {
    const quota = accountQuotaAvailability(
      [base('hark-pool', 80_000_000, 80_000_000, now + 20 * 24 * 3_600_000)],
      'a',
      now
    )
    expect(quota && quotaRefreshHint(quota, now)).toContain('本月额度已用完')
    expect(quota && quotaRefreshShort(quota, now)).toBe('已用完')
  })
})

describe('quotaWindowLines', () => {
  const now = Date.UTC(2026, 10, 29, 4, 0, 0)
  const hours = (n: number) => n * 3_600_000
  const meter = (metricKey: string, used: number, periodEnd: number): QuotaSample =>
    sample({ accountId: 'a', metricKey, used, limit: 100, periodEnd, capturedAt: now })

  it('keeps day and month apart instead of only the tighter one', () => {
    const quota = accountQuotaAvailability(
      [meter('hark-daily', 70, now + hours(5.2)), meter('hark-pool', 28, now + hours(24 * 17))],
      'a',
      now
    )
    const lines = quota ? quotaWindowLines(quota, now) : []
    expect(lines.map((line) => [line.kind, line.remainingPct, line.band, line.reset])).toEqual([
      ['day', 30, 'low', '5.2h'],
      ['month', 72, 'watch', expect.stringMatching(/^\d+-\d+$/)]
    ])
  })

  it('reads a short window that resets days away as weekly', () => {
    const quota = accountQuotaAvailability(
      [meter('hark-daily', 10, now + hours(24 * 3.5)), meter('hark-pool', 50, now + hours(24 * 20))],
      'a',
      now
    )
    const [short] = quota ? quotaWindowLines(quota, now) : []
    expect(short?.kind).toBe('week')
    expect(short?.reset).toBe('3.5d')
  })

  it('returns no lines for an account with a single meter', () => {
    const daily = accountQuotaAvailability([meter('hark-daily', 10, now + hours(3))], 'a', now)
    const monthly = accountQuotaAvailability([meter('hark-pool', 10, now + hours(300))], 'a', now)
    expect(daily && quotaWindowLines(daily, now)).toEqual([])
    expect(monthly && quotaWindowLines(monthly, now)).toEqual([])
  })
})
