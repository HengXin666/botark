import { describe, expect, it } from 'vitest'
import { autoChoices, baseFromView, pendingItems, planSync, resolveSync, type SyncView } from './vpsSyncDiff'

const base: SyncView = {
  groups: [
    { id: 'p', name: 'Projects' },
    { id: 'p1', name: 'Pro1', parentId: 'p' },
    { id: 'p2', name: 'Pro2', parentId: 'p' },
    { id: 'w', name: 'Work' },
    { id: 'm', name: 'Misc' }
  ],
  bots: [
    { handle: 'a@x', name: 'A', groupId: 'p1' },
    { handle: 'b@x', name: 'B', groupId: 'w' },
    { handle: 'c@x', name: 'C', groupId: 'm' }
  ]
}

function edit(view: SyncView, change: (draft: SyncView) => void): SyncView {
  const draft = structuredClone(view)
  change(draft)
  return draft
}

const group = (view: SyncView, id: string) => view.groups.find((row) => row.id === id)!
const bot = (view: SyncView, handle: string) => view.bots.find((row) => row.handle === handle)!
const sides = (items: { key: string; side: string }[]) => Object.fromEntries(items.map((item) => [item.key, item.side]))

/** Run one unattended sync and return what each side holds afterwards. */
function autoSync(local: SyncView, remote: SyncView, prior = baseFromView(base)) {
  const plan = planSync(local, remote, prior)
  const out = resolveSync(plan, autoChoices(plan.items))
  return { plan, out, pending: pendingItems(plan.items) }
}

describe('three-way sync with parents', () => {
  it('a VPS-only reparent is pulled automatically', () => {
    const remote = edit(base, (d) => (group(d, 'm').parentId = 'p'))
    const { plan, out, pending } = autoSync(base, remote)
    expect(sides(plan.items)).toMatchObject({ 'group-parent:m': 'remote' })
    expect(pending).toEqual([])
    expect(group(out.local, 'm').parentId).toBe('p')
    expect(out.local.groups.map((g) => g.id)).toEqual(['p', 'p1', 'p2', 'm', 'w'])
  })

  it('a local-only reparent is pushed, including a move back to top level', () => {
    const local = edit(base, (d) => {
      delete group(d, 'p2').parentId
      group(d, 'w').parentId = 'p'
    })
    const { plan, out, pending } = autoSync(local, base)
    expect(sides(plan.items)).toMatchObject({ 'group-parent:p2': 'local', 'group-parent:w': 'local' })
    expect(pending).toEqual([])
    expect(group(out.push, 'p2').parentId).toBeUndefined()
    expect(group(out.push, 'w').parentId).toBe('p')
    // Next round both sides agree.
    expect(planSync(out.local, out.push, out.base).items).toEqual([])
  })

  it('both sides moving the same group to different parents is pending', () => {
    const local = edit(base, (d) => (group(d, 'm').parentId = 'w'))
    const remote = edit(base, (d) => (group(d, 'm').parentId = 'p'))
    const { out, pending } = autoSync(local, remote)
    expect(pending.map((item) => [item.key, item.side, item.choice])).toEqual([['group-parent:m', 'both', 'skip']])
    expect(group(out.local, 'm').parentId).toBe('w')
    expect(group(out.push, 'm').parentId).toBe('p')
    expect(pendingItems(planSync(out.local, out.push, out.base).items).map((item) => item.key)).toEqual(['group-parent:m'])
  })

  it('a sibling reorder under a parent is its own item and moves with the side that made it', () => {
    const remote = edit(base, (d) => {
      const [p1, p2] = [group(d, 'p1'), group(d, 'p2')]
      d.groups.splice(1, 2, p2, p1)
    })
    const { plan, out } = autoSync(base, remote)
    expect(plan.items.map((item) => [item.key, item.side])).toEqual([['order:p', 'remote']])
    expect(out.local.groups.map((g) => g.id)).toEqual(['p', 'p2', 'p1', 'w', 'm'])
  })

  it('a reparent on one side and a top-level reorder on the other do not conflict', () => {
    const local = edit(base, (d) => d.groups.reverse())
    const remote = edit(base, (d) => (group(d, 'm').parentId = 'p'))
    const { out, pending } = autoSync(local, remote)
    expect(pending).toEqual([])
    expect(group(out.local, 'm').parentId).toBe('p')
    expect(out.push.groups.filter((g) => !g.parentId).map((g) => g.id)).toEqual(['w', 'p'])
    expect(group(out.push, 'm').parentId).toBe('p')
  })

  it('opposite reparents that would form a cycle are cut the same way on both sides', () => {
    const local = edit(base, (d) => (group(d, 'w').parentId = 'm'))
    const remote = edit(base, (d) => (group(d, 'm').parentId = 'w'))
    const { out, pending } = autoSync(local, remote)
    expect(pending).toEqual([])
    // The cut lands on the smallest id in the loop, whoever runs it.
    for (const view of [out.local, out.push]) {
      expect(group(view, 'w').parentId).toBe('m')
      expect(group(view, 'm').parentId).toBeUndefined()
    }
    expect(planSync(out.local, out.push, out.base).items).toEqual([])
  })

  it('a base from before nesting reads every group as top level', () => {
    const flat = edit(base, (d) => d.groups.forEach((g) => delete g.parentId))
    const legacy = Object.fromEntries(Object.entries(baseFromView(flat)).filter(([key]) => !key.startsWith('group-parent:')))
    const { plan, out, pending } = autoSync(flat, base, legacy)
    expect(pending).toEqual([])
    expect(plan.items.every((item) => item.side === 'remote')).toBe(true)
    expect(group(out.local, 'p1').parentId).toBe('p')
  })

  it('a group new on the VPS comes down with its parent', () => {
    const remote = edit(base, (d) => {
      d.groups.push({ id: 'p3', name: 'Pro3', parentId: 'p' })
    })
    const { plan, out } = autoSync(base, remote)
    expect(plan.items.map((item) => [item.key, item.side])).toEqual([['group:p3', 'remote']])
    expect(group(out.local, 'p3').parentId).toBe('p')
    expect(planSync(out.local, out.push, out.base).items).toEqual([])
  })
})

describe('desktop offline while the VPS moved on', () => {
  it('merges several changes on each side, pulls and pushes, and leaves only the real conflict', () => {
    // The desktop was off; meanwhile the VPS renamed Work, nested Misc under Projects,
    // moved bot B, and renamed bot C. The desktop renamed Pro1, moved bot A to Work,
    // created a group, and also renamed bot C.
    const remote = edit(base, (d) => {
      group(d, 'w').name = 'Work VPS'
      group(d, 'm').parentId = 'p'
      bot(d, 'b@x').groupId = 'p2'
      bot(d, 'c@x').name = 'C VPS'
    })
    const local = edit(base, (d) => {
      group(d, 'p1').name = 'Pro1 本地'
      bot(d, 'a@x').groupId = 'w'
      d.groups.push({ id: 'n', name: 'New', parentId: 'w' })
      bot(d, 'c@x').name = 'C 本地'
    })
    const { plan, out, pending } = autoSync(local, remote)
    expect(sides(plan.items)).toMatchObject({
      'group:w': 'remote',
      'group-parent:m': 'remote',
      'bot-group:b@x': 'remote',
      'group:p1': 'local',
      'bot-group:a@x': 'local',
      'group:n': 'local',
      'bot-name:c@x': 'both'
    })
    expect(pending.map((item) => item.key)).toEqual(['bot-name:c@x'])

    expect(group(out.local, 'w').name).toBe('Work VPS')
    expect(group(out.local, 'm').parentId).toBe('p')
    expect(bot(out.local, 'b@x').groupId).toBe('p2')
    expect(bot(out.local, 'c@x').name).toBe('C 本地')

    expect(group(out.push, 'p1').name).toBe('Pro1 本地')
    expect(group(out.push, 'n')).toEqual({ id: 'n', name: 'New', parentId: 'w' })
    expect(bot(out.push, 'a@x').groupId).toBe('w')
    expect(bot(out.push, 'c@x').name).toBe('C VPS')

    const next = planSync(out.local, out.push, out.base)
    expect(next.items.map((item) => [item.key, item.side])).toEqual([['bot-name:c@x', 'both']])
  })
})

describe('cheap skip', () => {
  it('skips only when the VPS rev and local signature match a recent sync', async () => {
    const { syncUnchanged, SYNC_FORCE_AFTER_MS } = await import('./vpsSyncDiff')
    const state = { rev: 4, signature: 'sig', at: 1_000 }
    expect(syncUnchanged(state, 4, 'sig', 2_000)).toBe(true)
    expect(syncUnchanged(state, 5, 'sig', 2_000)).toBe(false)
    expect(syncUnchanged(state, 4, 'other', 2_000)).toBe(false)
    expect(syncUnchanged(state, null, 'sig', 2_000)).toBe(false)
    expect(syncUnchanged(undefined, 4, 'sig', 2_000)).toBe(false)
    expect(syncUnchanged(state, 4, 'sig', 1_000 + SYNC_FORCE_AFTER_MS)).toBe(false)
  })
})
