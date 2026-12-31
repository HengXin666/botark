import { describe, expect, it } from 'vitest'
import {
  looksLikeStrippedWorkspace,
  placementForRemoteGroup,
  recoverGroupsFromRemote
} from './groupRecovery'

const remoteGroups = [
  { id: 'g-work', name: 'Workspace' },
  { id: 'grp_pro1', name: 'Pro1' },
  { id: 'grp_sub', name: '定时任务', parentId: 'grp_pro1' },
  { id: 'grp_muse', name: 'muse' },
  { id: 'g_lu_hark', name: 'Hark', parentId: 'g_root_local', localUsage: true },
  { id: 'g_root_aioa', name: 'AIOA使用中' }
]

const remoteBots = [
  { handle: 'h1@x.com', name: 'Bot1', groupId: 'grp_pro1' },
  { handle: 'm1@x.com', name: 'Muse1', groupId: 'grp_muse' },
  { handle: 'h2@x.com', name: 'Bot2', groupId: 'grp_sub' }
]

describe('groupRecovery', () => {
  it('detects a workspace stripped down to Workspace + staging 同步 group', () => {
    expect(looksLikeStrippedWorkspace(
      [{ id: 'g-work', name: 'Workspace' }, { id: 'g-sync', name: '同步' }],
      Array.from({ length: 12 }, (_, i) => ({ groupId: i < 10 ? 'g-sync' : 'g-work' }))
    )).toBe(true)
    expect(looksLikeStrippedWorkspace(
      [{ id: 'grp_pro1', name: 'Pro1' }, { id: 'g-sync', name: '同步' }],
      Array.from({ length: 20 }, () => ({ groupId: 'grp_pro1' }))
    )).toBe(false)
  })

  it('places replicated adds into VPS group (with parent info) and never into staging 同步', () => {
    const byHandle = new Map([
      ['h1@x.com', { groupId: 'grp_pro1' }],
      ['h2@x.com', { groupId: 'grp_sub' }]
    ])
    const p1 = placementForRemoteGroup('h1@x.com', [{ id: 'g-work', name: 'Workspace' }, { id: 'g-sync', name: '同步' }], remoteGroups, byHandle)
    expect(p1.createGroup).toEqual({ id: 'grp_pro1', name: 'Pro1' })

    const p2 = placementForRemoteGroup('h2@x.com', [{ id: 'grp_pro1', name: 'Pro1' }], remoteGroups, byHandle)
    expect(p2.createGroup).toEqual({ id: 'grp_sub', name: '定时任务', parentId: 'grp_pro1' })

    // Unknown remote bot -> falls back to existing non-staging group, never staging '同步'
    const p3 = placementForRemoteGroup('unknown@x.com', [{ id: 'g-work', name: 'Workspace' }, { id: 'g-sync', name: '同步' }], remoteGroups, byHandle)
    expect(p3.groupId).toBe('g-work')
  })

  it('recovers full group tree and per-handle bot assignments, preserving local AIOA groups', () => {
    const { groups, botGroupByLocalBotId } = recoverGroupsFromRemote(
      [{ id: 'g-work', name: 'Workspace' }, { id: 'g-sync', name: '同步' }, { id: 'local-aioa', name: 'AIOA' }],
      [
        { id: 'bot1', groupId: 'g-sync', handle: 'h1@x.com' },
        { id: 'bot2', groupId: 'g-sync', handle: 'M1@x.com' },
        { id: 'bot3', groupId: 'g-sync', handle: 'missing@x.com' }
      ],
      remoteGroups,
      remoteBots
    )
    const ids = groups.map((g) => g.id)
    expect(ids).toContain('grp_pro1')
    expect(ids).toContain('grp_sub')
    expect(ids).toContain('grp_muse')
    expect(ids).toContain('local-aioa')
    expect(ids).not.toContain('g-sync')
    expect(ids).not.toContain('g_root_aioa')
    expect(ids).not.toContain('g_lu_hark')
    expect(botGroupByLocalBotId.get('bot1')).toBe('grp_pro1')
    expect(botGroupByLocalBotId.get('bot2')).toBe('grp_muse')
    expect(botGroupByLocalBotId.has('bot3')).toBe(false)
  })
})
