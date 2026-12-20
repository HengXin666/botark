import { describe, expect, it } from 'vitest'
import type { QuotaSample } from './quotaUsage'
import {
  MIRRORED_QUOTA_FRESH_MS,
  mirroredQuotaSamples,
  quotasToMirror,
  retiredGroupIds,
  SYNC_STAGING_GROUPS,
  syncedGroupsToPrune
} from './workspaceMetadata'

describe('retiredGroupIds', () => {
  it('remembers every id the desktop stopped sending until it comes back', () => {
    const first = { groups: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }
    const second = { groups: [{ id: 'a' }], retiredGroupIds: retiredGroupIds(first, { groups: [{ id: 'a' }] }) }
    expect(second.retiredGroupIds).toEqual(['b', 'c'])
    expect(retiredGroupIds(second, { groups: [{ id: 'a' }, { id: 'c' }] })).toEqual(['b'])
    expect(retiredGroupIds(null, { groups: [{ id: 'a' }] })).toEqual([])
  })
})

describe('syncedGroupsToPrune', () => {
  const groups = [
    { id: 'stage', name: SYNC_STAGING_GROUPS.harkImport },
    { id: 'log', name: SYNC_STAGING_GROUPS.accountLog },
    { id: 'muse', name: 'Muse' },
    { id: 'hand', name: 'VPS 手建' },
    { id: 'old', name: 'Old' },
    { id: 'kept', name: 'Pro1' }
  ]

  it('drops empty staging and retired groups but never a hand-made or occupied one', () => {
    const prune = syncedGroupsToPrune(groups, new Set(['log']), { groups: [{ id: 'kept' }], retiredGroupIds: ['old'] })
    expect([...prune].sort()).toEqual(['muse', 'old', 'stage'])
  })

  it('keeps a staging group the desktop itself sends', () => {
    const prune = syncedGroupsToPrune(groups, new Set(), { groups: [{ id: 'stage' }] })
    expect(prune.has('stage')).toBe(false)
  })
})

describe('quota mirroring', () => {
  const now = 10 * MIRRORED_QUOTA_FRESH_MS
  const sample = (over: Partial<QuotaSample>): QuotaSample => ({
    accountId: 'acc_local',
    platformId: 'hark',
    accountName: 'Local',
    metricKey: 'month',
    metricLabel: 'Month',
    unit: 'tokens',
    used: 1,
    limit: 10,
    capturedAt: now - 1000,
    ...over
  })

  it('sends the newest fresh reading per metric keyed by handle, and skips stale or foreign ones', () => {
    const quotas = quotasToMirror(
      [
        sample({ used: 1, capturedAt: now - 5000 }),
        sample({ used: 2 }),
        sample({ metricKey: 'week', capturedAt: now - MIRRORED_QUOTA_FRESH_MS - 1 }),
        sample({ accountId: 'acc_muse' })
      ],
      new Map([['acc_local', 'a@x.top']]),
      now
    )
    expect(quotas).toEqual([{ matchHandle: 'a@x.top', samples: [expect.objectContaining({ metricKey: 'month', used: 2 })] }])
    expect(quotas[0]!.samples[0]).not.toHaveProperty('accountId')
  })

  it('re-keys readings to the receiving account and marks them mirrored', () => {
    const quotas = quotasToMirror([sample({})], new Map([['acc_local', 'a@x.top']]), now)
    const samples = mirroredQuotaSamples(quotas, new Map([['a@x.top', { id: 'acc_vps', name: 'VPS' }]]))
    expect(samples).toEqual([expect.objectContaining({ accountId: 'acc_vps', accountName: 'VPS', source: 'mirror', used: 1 })])
    expect(mirroredQuotaSamples(quotas, new Map())).toEqual([])
  })
})
