import { describe, expect, it } from 'vitest'
import { migrateUsageGroupTree, treeRows, usageRootOf } from '@shared/groupTree'
import { useBotStore } from './botStore'

describe('HX-AIOA #906 usage roots in BotArk', () => {
  it('adds the three fixed roots and hangs flat groups under them without losing ids', () => {
    const flat: Array<{ id: string; name: string; parentId?: string }> = [
      { id: 'work', name: 'Workspace' },
      { id: 'aioa', name: 'AIOA' },
      { id: 'zero', name: '额度0' },
      { id: 'full', name: '满额度' }
    ]
    const next = migrateUsageGroupTree(flat)
    expect(next.filter((group) => !group.parentId).map((group) => group.id)).toEqual([
      'g_root_aioa',
      'g_root_local',
      'g_root_idle'
    ])
    expect(next.find((group) => group.id === 'g_root_aioa')!.name).toBe('AIOA使用中')
    expect(next.find((group) => group.id === 'g_root_local')!.name).toBe('本地使用中')
    expect(next.find((group) => group.id === 'g_root_idle')!.name).toBe('未使用')
    expect(next.find((group) => group.id === 'aioa')!.parentId).toBe('g_root_aioa')
    expect(next.find((group) => group.id === 'zero')!.parentId).toBe('g_root_idle')
    expect(next.find((group) => group.id === 'work')!.parentId).toBe('g_root_idle')
    expect(next.some((group) => group.id === 'work')).toBe(true)
    expect(migrateUsageGroupTree(next)).toBe(next)
    expect(treeRows(next).filter((row) => row.depth === 0).map((row) => row.group.id)).toEqual([
      'g_root_aioa',
      'g_root_local',
      'g_root_idle'
    ])
  })

  it('moves a newly selected bot into 本地使用中 and the previous selection back to 未使用', () => {
    const groups = migrateUsageGroupTree([{ id: 'g-work', name: 'Workspace' }])
    const bots = [
      { id: 'b1', platformId: 'dot', groupId: 'g-work', accountIds: [], activeAccountId: 'a1' },
      { id: 'b2', platformId: 'grok', groupId: 'g-work', accountIds: [], activeAccountId: 'a2' }
    ] as never
    useBotStore.setState({ groups, bots, selectedBotId: null, accounts: {} })

    useBotStore.getState().selectBot('b1')
    let state = useBotStore.getState()
    expect(usageRootOf(state.groups, state.bots.find((bot) => bot.id === 'b1')!.groupId)).toBe('g_root_local')
    const path = (() => {
      const out: string[] = []
      let id: string | undefined = state.bots.find((bot) => bot.id === 'b1')!.groupId
      while (id) {
        const group = state.groups.find((g) => g.id === id)
        if (!group) break
        out.unshift(group.name)
        id = group.parentId
      }
      return out
    })()
    expect(path).toEqual(['本地使用中', 'Dot', '使用中'])

    useBotStore.getState().selectBot('b2')
    state = useBotStore.getState()
    expect(usageRootOf(state.groups, state.bots.find((bot) => bot.id === 'b1')!.groupId)).toBe('g_root_idle')
    expect(usageRootOf(state.groups, state.bots.find((bot) => bot.id === 'b2')!.groupId)).toBe('g_root_local')
  })
})
