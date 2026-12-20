import { describe, expect, it } from 'vitest'
import { retiredGroupIds, SYNC_STAGING_GROUPS, syncedGroupsToPrune } from './workspaceMetadata'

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
