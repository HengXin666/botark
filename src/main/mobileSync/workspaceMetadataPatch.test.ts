import { describe, expect, it } from 'vitest'
import type { MobileWorkspaceSnapshot } from '@shared/mobileSync'
import { applyWorkspaceMetadataPatch, keepGroupTree, staleGroupsRev } from './workspaceMetadataPatch'

function baseSnapshot(): MobileWorkspaceSnapshot {
  return {
    version: 1,
    updatedAtMs: 1,
    hostName: 'test',
    selectedBotId: null,
    groups: [{ id: 'g-work', name: 'Workspace', collapsed: true }],
    bots: [
      {
        id: 'bot_acc_hark_hk052n7xhb_crying_top',
        platformId: 'hark',
        name: 'OA3/HX-CR',
        groupId: 'g-work',
        activeAccountId: 'acc_hark_hk052n7xhb_crying_top',
        lastActivityAt: 1
      },
      {
        id: 'bot_acc_hark_hk16nirssk_crying_top',
        platformId: 'hark',
        name: 'Hark hk16nirssk',
        groupId: 'g-work',
        activeAccountId: 'acc_hark_hk16nirssk_crying_top',
        lastActivityAt: 1
      }
    ],
    accounts: {
      acc_hark_hk052n7xhb_crying_top: {
        id: 'acc_hark_hk052n7xhb_crying_top',
        platformId: 'hark',
        displayName: 'hk052n7xhb@crying.top',
        handle: 'hk052n7xhb@crying.top',
        status: 'online'
      },
      acc_hark_hk16nirssk_crying_top: {
        id: 'acc_hark_hk16nirssk_crying_top',
        platformId: 'hark',
        displayName: 'hk16nirssk@crying.top',
        handle: 'hk16nirssk@crying.top',
        status: 'online'
      }
    },
    messages: {},
    approvals: {}
  }
}

const payload = {
  groups: [
    { id: 'grp_pro2', name: 'Pro2', collapsed: false },
    { id: 'grp_pro1', name: 'Pro1' }
  ],
  bots: [
    { matchHandle: 'hk052n7xhb@crying.top', name: 'HX-A', groupId: 'grp_pro2' },
    { matchHandle: 'hk16nirssk@crying.top', name: 'HX-B', groupId: 'grp_pro1' }
  ]
}

describe('applyWorkspaceMetadataPatch', () => {
  it('rewrites bot names and group ids on the snapshot and creates groups', () => {
    const { snapshot, result } = applyWorkspaceMetadataPatch(baseSnapshot(), payload)
    expect(result).toMatchObject({ groupsCreated: 2, groupsRenamed: 0, botsMatched: 2, botsUpdated: 2, botsCreated: 0 })
    expect(snapshot.groups).toEqual([
      { id: 'g-work', name: 'Workspace', collapsed: true },
      { id: 'grp_pro2', name: 'Pro2', collapsed: false },
      { id: 'grp_pro1', name: 'Pro1', collapsed: false }
    ])
    expect(snapshot.bots[0]).toMatchObject({ name: 'HX-A', groupId: 'grp_pro2' })
    expect(snapshot.bots[1]).toMatchObject({ name: 'HX-B', groupId: 'grp_pro1' })
    expect(snapshot.bots[0]!.activeAccountId).toBe('acc_hark_hk052n7xhb_crying_top')
  })

  it('renames an existing group instead of duplicating it', () => {
    const patch = { groups: [{ id: 'g-work', name: 'Pro' }], bots: [] }
    const { snapshot, result } = applyWorkspaceMetadataPatch(baseSnapshot(), patch)
    expect(result).toMatchObject({ groupsCreated: 0, groupsRenamed: 1 })
    expect(snapshot.groups).toEqual([{ id: 'g-work', name: 'Pro', collapsed: true }])
  })

  it('is idempotent and can be reverted to the original values', () => {
    const first = applyWorkspaceMetadataPatch(baseSnapshot(), payload).snapshot
    const again = applyWorkspaceMetadataPatch(first, payload)
    expect(again.result).toMatchObject({ botsUpdated: 0, groupsCreated: 0, groupsRenamed: 0 })
    const revert = applyWorkspaceMetadataPatch(again.snapshot, {
      groups: [{ id: 'g-work', name: 'Workspace' }],
      bots: [
        { matchHandle: 'hk052n7xhb@crying.top', name: 'OA3/HX-CR', groupId: 'g-work' },
        { matchHandle: 'hk16nirssk@crying.top', name: 'Hark hk16nirssk', groupId: 'g-work' }
      ]
    })
    expect(revert.snapshot.bots.map((bot) => [bot.name, bot.groupId])).toEqual([
      ['OA3/HX-CR', 'g-work'],
      ['Hark hk16nirssk', 'g-work']
    ])
  })

  it('materialises a bot for an imported account that has none yet', () => {
    const { snapshot, result } = applyWorkspaceMetadataPatch(
      baseSnapshot(),
      {
        groups: [{ id: 'grp_pro2', name: 'Pro2' }],
        bots: [{ matchHandle: 'us2nseymo05mfz8r6d@loliko.top', name: 'HX-C', groupId: 'grp_pro2' }]
      },
      {
        createMissingBots: true,
        knownAccounts: [
          {
            accountId: 'acc_hark_us2nseymo05mfz8r6d_loliko_top',
            handle: 'us2nseymo05mfz8r6d@loliko.top',
            displayName: 'us2nseymo05mfz8r6d@loliko.top'
          }
        ]
      }
    )
    expect(result).toMatchObject({ botsMatched: 0, botsCreated: 1 })
    const created = snapshot.bots.find((bot) => bot.id === 'bot_acc_hark_us2nseymo05mfz8r6d_loliko_top')
    expect(created).toMatchObject({
      platformId: 'hark',
      name: 'HX-C',
      groupId: 'grp_pro2',
      activeAccountId: 'acc_hark_us2nseymo05mfz8r6d_loliko_top'
    })
    expect(snapshot.accounts['acc_hark_us2nseymo05mfz8r6d_loliko_top']).toMatchObject({
      platformId: 'hark',
      status: 'offline'
    })
  })

  it('keeps bots whose handle has no patch and never deletes remote-only bots', () => {
    const snapshot = baseSnapshot()
    snapshot.bots.push({
      id: 'bot_remote_only',
      platformId: 'hark',
      name: 'Remote Only',
      groupId: 'grp_remote',
      activeAccountId: 'acc_remote',
      lastActivityAt: 1
    })
    snapshot.accounts['acc_remote'] = {
      id: 'acc_remote',
      platformId: 'hark',
      displayName: 'remote@example.com',
      handle: 'remote@example.com',
      status: 'offline'
    }
    const { snapshot: next, result } = applyWorkspaceMetadataPatch(snapshot, payload)
    expect(result.botsUnmatched).toBe(1)
    expect(next.bots.find((bot) => bot.id === 'bot_remote_only')).toMatchObject({
      name: 'Remote Only',
      groupId: 'grp_remote'
    })
  })
})

describe('ghost groups after a mirror patch', () => {
  function vpsSnapshot(): MobileWorkspaceSnapshot {
    const snapshot = baseSnapshot()
    snapshot.groups.push(
      { id: 'grp_stage', name: 'Hark 远程同步', collapsed: false },
      { id: 'grp_hand', name: 'VPS 手建', collapsed: false },
      { id: 'grp_old', name: 'Old', collapsed: false }
    )
    snapshot.bots[1]!.groupId = 'grp_stage'
    return snapshot
  }

  it('drops the emptied staging group and groups the mirror stopped sending, keeps hand-made ones', () => {
    const { snapshot } = applyWorkspaceMetadataPatch(vpsSnapshot(), { ...payload, retiredGroupIds: ['grp_old'] })
    expect(snapshot.groups.map((group) => group.id)).toEqual(['g-work', 'grp_hand', 'grp_pro2', 'grp_pro1'])
  })

  it('keeps a staging group that still holds an unplaced bot', () => {
    const partial = { groups: payload.groups, bots: [payload.bots[0]!] }
    const { snapshot } = applyWorkspaceMetadataPatch(vpsSnapshot(), partial)
    expect(snapshot.groups.map((group) => group.id)).toContain('grp_stage')
  })

  it('prunes nothing when the patch carries no group list', () => {
    const { snapshot } = applyWorkspaceMetadataPatch(vpsSnapshot(), { groups: [], bots: payload.bots, retiredGroupIds: ['grp_old'] })
    expect(snapshot.groups.map((group) => group.id)).toEqual(['g-work', 'grp_stage', 'grp_hand', 'grp_old'])
  })
})

describe('group order', () => {
  it('takes the desktop order and keeps groups only the VPS has in their slot', () => {
    const snapshot = {
      ...baseSnapshot(),
      groups: [
        { id: 'grp_pro1', name: 'Pro1', collapsed: false },
        { id: 'g-work', name: 'Workspace', collapsed: false },
        { id: 'grp_pro2', name: 'Pro2', collapsed: false }
      ]
    }
    const { snapshot: next } = applyWorkspaceMetadataPatch(snapshot, payload)
    expect(next.groups.map((group) => group.id)).toEqual(['grp_pro2', 'g-work', 'grp_pro1'])
  })
})

// botark#75: nested user groups travel through metadata patches; the VPS-owned
// HX-AIOA usage tree is stripped and never stored.
describe('group tree fields', () => {
  const tree = {
    groups: [
      { id: 'grp_pro2', name: 'Pro2', order: 0 },
      { id: 'grp_tasks', name: '定时任务', parentId: 'grp_pro2' },
      { id: 'g-work', name: 'Workspace', parentId: 'grp_tasks', order: 3 }
    ],
    bots: []
  }

  it('stores parentId and order on created and existing groups', () => {
    const { snapshot } = applyWorkspaceMetadataPatch(baseSnapshot(), tree)
    const byId = new Map(snapshot.groups.map((group) => [group.id, group]))
    expect(byId.get('grp_tasks')?.parentId).toBe('grp_pro2')
    expect(byId.get('grp_pro2')?.order).toBe(0)
    expect(byId.get('grp_pro2')?.parentId).toBeUndefined()
    expect(byId.get('g-work')).toMatchObject({ parentId: 'grp_tasks', order: 3 })
  })

  it('keeps the tree when an older desktop sends flat groups', () => {
    const { snapshot: nested } = applyWorkspaceMetadataPatch(baseSnapshot(), tree)
    const { snapshot } = applyWorkspaceMetadataPatch(nested, { groups: [{ id: 'g-work', name: 'Workspace 2' }], bots: [] })
    expect(snapshot.groups.find((group) => group.id === 'g-work')).toMatchObject({ name: 'Workspace 2', parentId: 'grp_tasks', order: 3 })
  })

  it('clears parentId on null and ignores a self parent', () => {
    const { snapshot: nested } = applyWorkspaceMetadataPatch(baseSnapshot(), tree)
    const { snapshot } = applyWorkspaceMetadataPatch(nested, { groups: [{ id: 'g-work', name: 'Workspace', parentId: null }, { id: 'grp_tasks', name: '定时任务', parentId: 'grp_tasks' }, { id: 'g-work2', name: 'W2', parentId: 'grp_tasks' }], bots: [] })
    expect(snapshot.groups.find((group) => group.id === 'g-work')?.parentId).toBeUndefined()
    expect(snapshot.groups.find((group) => group.id === 'grp_tasks')?.parentId).toBeUndefined()
    expect(snapshot.groups.find((group) => group.id === 'g-work2')?.parentId).toBe('grp_tasks')
  })

  it('a browser snapshot without tree fields keeps the stored tree', () => {
    const before = [{ id: 'g-work', name: 'Workspace', collapsed: false, parentId: 'grp_pro2', order: 3 }]
    const kept = keepGroupTree(before, [{ id: 'g-work', name: 'Workspace', collapsed: true }, { id: 'g-new', name: 'New', collapsed: false }])
    expect(kept).toEqual([
      { id: 'g-work', name: 'Workspace', collapsed: true, parentId: 'grp_pro2', order: 3 },
      { id: 'g-new', name: 'New', collapsed: false }
    ])
  })
})

// botark#75: groupsRev guards the tree against writers that read an old copy
describe('groups rev', () => {
  it('bumps groupsRev on a patch with groups and keeps it on one without', () => {
    const one = applyWorkspaceMetadataPatch(baseSnapshot(), { groups: [{ id: 'g-work', name: 'Workspace' }], bots: [] })
    expect([one.snapshot.groupsRev, one.result.groupsRev]).toEqual([1, 1])
    const two = applyWorkspaceMetadataPatch(one.snapshot, { groups: [], bots: [] })
    expect(two.snapshot.groupsRev).toBe(1)
  })

  it('flags a writer whose baseRev is behind and lets older writers through', () => {
    const snapshot = { ...baseSnapshot(), groupsRev: 4 }
    expect(staleGroupsRev(snapshot, { baseRev: 3, groups: [] })).toBe(4)
    expect(staleGroupsRev(snapshot, { baseRev: 4, groups: [] })).toBeNull()
    expect(staleGroupsRev(snapshot, { groups: [] })).toBeNull()
    expect(staleGroupsRev(baseSnapshot(), { baseRev: 0 })).toBeNull()
    expect(staleGroupsRev(null, { baseRev: 1 })).toBe(0)
  })
})
