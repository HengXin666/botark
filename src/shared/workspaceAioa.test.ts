import { describe, expect, it } from 'vitest'
import { aioaOwnedGroupIds, isAioaOwnedGroupId } from './workspaceAioa'
import { planSync, resolveSync, stripAioaFromSyncBase } from './vpsSyncDiff'
import { stripAioaFromPayload, syncedGroupsToPrune } from './workspaceMetadata'

describe('AIOA-owned groups', () => {
  const groups = [
    { id: 'g_root_aioa', name: 'AIOA使用中' },
    { id: 'g_root_local', name: '本地使用中' },
    { id: 'g_root_idle', name: '未使用' },
    { id: 'grp_my07q6606yavlpa', name: '使用中' },
    { id: 'grp_mwrf7gb41twrksl', name: 'Pro1', parentId: 'g_root_idle' },
    { id: 'grp_mxvlvq0mjt7koap', name: '待命', parentId: 'g_root_aioa' },
    { id: 'g_1cbc9c', name: '\u0000unknown' }
  ]

  it('marks the roots and VPS synthetic groups but not real user groups', () => {
    const owned = aioaOwnedGroupIds(groups)
    expect(owned.has('g_root_aioa')).toBe(true)
    expect(owned.has('grp_my07q6606yavlpa')).toBe(true)
    expect(owned.has('g_1cbc9c')).toBe(true)
    expect(owned.has('grp_mwrf7gb41twrksl')).toBe(false)
    expect(owned.has('grp_mxvlvq0mjt7koap')).toBe(false)
    expect(isAioaOwnedGroupId('g_root_local')).toBe(true)
    expect(isAioaOwnedGroupId('g-work')).toBe(false)
  })

  it('never plans deleting VPS-owned groups, even when local dropped them', () => {
    const local = { groups: [{ id: 'grp_mwrf7gb41twrksl', name: 'Pro1' }], bots: [{ handle: 'x@y', name: 'x', groupId: 'grp_mwrf7gb41twrksl' }] }
    const remote = {
      groups: [
        ...groups,
        { id: 'grp_mwrf7gb41twrksl', name: 'Pro1' }
      ],
      bots: [{ handle: 'x@y', name: 'x', groupId: 'grp_mwrf7gb41twrksl' }]
    }
    const plan = planSync(local, remote, null)
    expect(plan.items.some((item) => item.subject.startsWith('g_root_') || item.subject.startsWith('grp_my0'))).toBe(false)
    const resolved = resolveSync(plan, plan.items.map((item) => ({ ...item, choice: 'local' as const })))
    // A real user group missing locally may be deleted, but never a VPS-owned one.
    expect(resolved.deleteGroupIds.filter((id) => id.startsWith('g_root_') || /^g_[0-9a-f]{6}$/.test(id) || id.startsWith('grp_my0'))).toEqual([])
    expect(resolved.push.groups.map((group) => group.id)).not.toContain('g_root_aioa')
  })

  it('strips the VPS-only tree from metadata patches and sync bases', () => {
    const payload = stripAioaFromPayload({
      groups: groups.map((group) => ({ ...group })),
      bots: [
        { matchHandle: 'a@b', name: 'a', groupId: 'grp_my07q6606yavlpa' },
        { matchHandle: 'c@d', name: 'c', groupId: 'grp_mwrf7gb41twrksl' }
      ],
      retiredGroupIds: ['g_root_aioa', 'grp_mwrf7gb41twrksl'],
      deleteGroupIds: ['g_root_idle']
    }) as Record<string, unknown>
    expect((payload.groups as Array<{ id: string }>).map((group) => group.id)).toEqual(['grp_mwrf7gb41twrksl', 'grp_mxvlvq0mjt7koap'])
    expect((payload.bots as Array<{ matchHandle: string }>).map((bot) => bot.matchHandle)).toEqual(['c@d'])
    expect(payload.retiredGroupIds).toEqual(['grp_mwrf7gb41twrksl'])
    expect(payload.deleteGroupIds).toEqual([])

    const base = stripAioaFromSyncBase({
      order: 'g_root_aioa\ngrp_mxvngi341imt9f6\ng_root_idle',
      'group:g_root_aioa': 'AIOA使用中',
      'group-parent:grp_mxvlvq0mjt7koap': 'g_root_aioa',
      'group:grp_mxvngi341imt9f6': 'HX-Pxy',
      'bot-group:a@b': 'g_root_idle',
      'bot-group:c@d': 'grp_mxvngi341imt9f6'
    })
    expect(Object.keys(base!).sort()).toEqual(['bot-group:c@d', 'group:grp_mxvngi341imt9f6', 'order'])
    expect(base!.order).toBe('grp_mxvngi341imt9f6')

    // v1.13.7 also stored its synthetic platform/state groups under the roots.
    const repo = stripAioaFromSyncBase({
      'group:g_root_aioa': 'AIOA使用中',
      'group:g_root_local': '本地使用中',
      'group:g_root_idle': '未使用',
      'group:grp_mx07hark': 'Hark',
      'group:grp_mx07muse': 'Meta Muse',
      'group:grp_mx07use': '使用中',
      'group:grp_mx07idle': '空闲',
      'group-parent:grp_mx07hark': 'g_root_local',
      'group-parent:grp_mx07muse': 'g_root_idle',
      'group-parent:grp_mx07use': 'grp_mx07hark',
      'group-parent:grp_mx07idle': 'grp_mx07muse',
      'order': 'g_root_aioa\ng_root_idle',
      'order:g_root_local': 'grp_mx07hark\ngrp_mx07muse',
      'order:grp_mx07hark': 'grp_mx07use',
      'group:grp_real': 'Pro1',
      'group-parent:grp_real': 'g_root_idle',
      'bot-group:a@b': 'grp_mx07use',
      'bot-group:c@d': 'grp_real'
    })
    expect(Object.keys(repo!).sort()).toEqual(['bot-group:c@d', 'group:grp_real', 'order'])
    expect(repo!.order).toBe('')
  })

  it('does not prune AIOA-owned or staging groups', () => {
    const prune = syncedGroupsToPrune(
      [
        { id: 'g_root_aioa', name: 'AIOA使用中' },
        { id: 'grp_old', name: 'Old' },
        { id: 'muse', name: 'muse', parentId: undefined }
      ],
      new Set(),
      { groups: [{ id: 'g-work' }], retiredGroupIds: ['g_root_aioa', 'grp_old'] }
    )
    expect([...prune].sort()).toEqual(['grp_old', 'muse'])
  })
})
