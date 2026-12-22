import { describe, expect, it } from 'vitest'
import { autoChoices, baseFromView, planSync, resolveSync, type SyncView } from './vpsSyncDiff'
import { syncedGroupsToPrune } from './workspaceMetadata'

const base: SyncView = {
  groups: [
    { id: 'g1', name: 'Pro1' },
    { id: 'g2', name: 'Pro2' },
    { id: 'g3', name: 'Work' }
  ],
  bots: [
    { handle: 'a@x', name: 'A', groupId: 'g1' },
    { handle: 'b@x', name: 'B', groupId: 'g1' },
    { handle: 'c@x', name: 'C', groupId: 'g2' }
  ]
}

function edit(view: SyncView, change: (draft: SyncView) => void): SyncView {
  const draft = structuredClone(view)
  change(draft)
  return draft
}

const bot = (view: SyncView, handle: string) => view.bots.find((row) => row.handle === handle)!

// Local renames group g1 (A side), VPS moves bot b (B side), both rename bot c (conflict C).
const local = edit(base, (d) => {
  d.groups[0]!.name = 'Pro1 本地'
  bot(d, 'c@x').name = 'C 本地'
})
const remote = edit(base, (d) => {
  bot(d, 'b@x').groupId = 'g3'
  bot(d, 'c@x').name = 'C VPS'
})

describe('planSync', () => {
  it('sides follow whoever changed since the base; conflicts default to skip', () => {
    const plan = planSync(local, remote, baseFromView(base))
    const byKey = Object.fromEntries(plan.items.map((item) => [item.key, [item.side, item.choice]]))
    expect(byKey).toEqual({
      'group:g1': ['local', 'local'],
      'bot-group:b@x': ['remote', 'remote'],
      'bot-name:c@x': ['both', 'skip']
    })
  })

  it('without a base every difference is a conflict', () => {
    const plan = planSync(local, remote, null)
    expect(plan.items.map((item) => item.side)).toEqual(['both', 'both', 'both'])
  })

  it('applies picks both ways and keeps a skipped conflict for the next sync', () => {
    const plan = planSync(local, remote, baseFromView(base))
    const out = resolveSync(plan, plan.items)
    expect(bot(out.local, 'b@x').groupId).toBe('g3')
    expect(out.push.groups.find((g) => g.id === 'g1')!.name).toBe('Pro1 本地')
    expect(bot(out.push, 'b@x').groupId).toBe('g3')
    expect(bot(out.push, 'c@x').name).toBe('C VPS')
    expect(bot(out.local, 'c@x').name).toBe('C 本地')
    const next = planSync(out.local, out.push, out.base)
    expect(next.items.map((item) => [item.key, item.side])).toEqual([['bot-name:c@x', 'both']])
  })

  it('an item skipped before any base existed stays a conflict', () => {
    const plan = planSync(local, remote, null)
    const out = resolveSync(plan, plan.items.map((item) => ({ ...item, choice: 'skip' })))
    const next = planSync(local, remote, out.base)
    expect(next.items.every((item) => item.side === 'both')).toBe(true)
  })

  it('a reorder on one side is pushed in that order', () => {
    const reordered = edit(base, (d) => d.groups.reverse())
    const plan = planSync(reordered, base, baseFromView(base))
    expect(plan.items.map((item) => [item.kind, item.side])).toEqual([['group-order', 'local']])
    expect(resolveSync(plan, plan.items).push.groups.map((g) => g.id)).toEqual(['g3', 'g2', 'g1'])
  })

  it('a group added on one side is not taken for a reorder', () => {
    const added = edit(base, (d) => d.groups.push({ id: 'g5', name: 'New' }))
    const vps = edit(added, (d) => d.groups.reverse())
    const plan = planSync(added, vps, baseFromView(base))
    const order = plan.items.find((item) => item.kind === 'group-order')!
    expect(order.side).toBe('remote')
  })

  it('a VPS-only group can be pulled or deleted on the VPS; staging groups are left to pruning', () => {
    const vps = edit(base, (d) => {
      d.groups.push({ id: 'v9', name: 'VPS 手建' }, { id: 's1', name: 'Hark 远程同步' })
    })
    const plan = planSync(base, vps, baseFromView(base))
    expect(plan.items.map((item) => [item.key, item.side])).toEqual([['group:v9', 'remote']])
    expect(resolveSync(plan, plan.items).local.groups.map((g) => g.name)).toContain('VPS 手建')
    const drop = resolveSync(plan, [{ ...plan.items[0]!, choice: 'local' }])
    expect(drop.deleteGroupIds).toEqual(['v9'])
    expect(drop.push.groups.map((g) => g.id)).not.toContain('s1')
  })

  it('matches VPS groups by name and deletes them by their VPS id', () => {
    const vps = edit(base, (d) => {
      d.groups[2]!.id = 'remote-work'
      for (const row of d.bots) if (row.groupId === 'g3') row.groupId = 'remote-work'
    })
    const withoutWork = edit(base, (d) => d.groups.splice(2, 1))
    const plan = planSync(withoutWork, vps, baseFromView(base))
    expect(plan.items.map((item) => [item.key, item.side])).toEqual([['group:g3', 'local']])
    expect(resolveSync(plan, plan.items).deleteGroupIds).toEqual(['remote-work'])
  })

  it('an unattended sync pushes local-side changes, pulls VPS-side ones and leaves conflicts', () => {
    const plan = planSync(local, remote, baseFromView(base))
    expect(autoChoices(plan.items).map((item) => item.choice)).toEqual(['local', 'remote', 'skip'])
  })
})

describe('deleteGroupIds on the receiver', () => {
  it('removes a chosen group only once it is empty', () => {
    const groups = [{ id: 'keep', name: 'Keep' }, { id: 'v9', name: 'VPS 手建' }, { id: 'v8', name: '有人' }]
    const payload = { groups: [{ id: 'keep' }], deleteGroupIds: ['v9', 'v8'] }
    expect([...syncedGroupsToPrune(groups, new Set(['keep', 'v8']), payload)]).toEqual(['v9'])
  })
})
