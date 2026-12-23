import { describe, expect, it } from 'vitest'
import { repairLegacyUsageGroups } from './groupTreeRepair'

const accounts = {
  a1: { platformId: 'hark', handle: 'tmpusi4qusuzz@vking.cc' },
  a2: { platformId: 'hark', handle: 'tmpus8dhlyy8r@weiyuabc.com' },
  a3: { platformId: 'meta-muse', handle: 'mr80334hibi1@lolioa.com' },
  a4: { platformId: 'meta-muse', handle: 'mr99999unknown@lolioa.com' }
}

const badGroups = [
  { id: 'g_root_aioa', name: 'AIOA使用中' },
  { id: 'grp_mxvngi341imt9f6', name: 'HX-Pxy', parentId: 'g_root_local' },
  { id: 'g_root_local', name: '本地使用中' },
  { id: 'grp_mwqbwbpr30ir5q0', name: 'Pro2', parentId: 'g_root_local' },
  { id: 'grp_mx0ekkbu1jpbta9m', name: '定时任务', parentId: 'grp_mwqbwbpr30ir5q0' },
  { id: 'grp_my07p8ty1buuqo7', name: 'Meta Muse', parentId: 'g_root_local' },
  { id: 'grp_my07q6605gl9mz4', name: 'Hark', parentId: 'g_root_local' },
  { id: 'grp_my0ampejrnc37ab', name: '使用中', parentId: 'grp_my07q6605gl9mz4' },
  { id: 'g_root_idle', name: '未使用' },
  { id: 'g-work', name: 'Workspace', parentId: 'g_root_idle' },
  { id: 'grp_mwrf7gb41twrksl', name: 'Pro1', parentId: 'g_root_idle' },
  { id: 'grp_mxunzy731y7zykx', name: 'mmee', parentId: 'g_root_idle' },
  { id: 'grp_my07pkwc3ahs0if', name: 'Meta Muse', parentId: 'g_root_idle' },
  { id: 'grp_my07pkwc48fvq1c', name: '空闲', parentId: 'grp_my07pkwc3ahs0if' },
  { id: 'grp_mxvlvq0mjt7koap', name: '待命', parentId: 'g_root_aioa' }
]

const badBots = [
  { id: 'b1', platformId: 'hark', groupId: 'grp_my0ampejrnc37ab', activeAccountId: 'a1' },
  { id: 'b2', platformId: 'hark', groupId: 'g_root_aioa', activeAccountId: 'a2' },
  { id: 'b3', platformId: 'meta-muse', groupId: 'grp_my07pkwc48fvq1c', activeAccountId: 'a3' },
  { id: 'b4', platformId: 'meta-muse', groupId: 'grp_my07pkwc48fvq1c', activeAccountId: 'a4' }
  ,
  { id: 'b5', platformId: 'meta-muse', groupId: 'grp_mxunzy731y7zykx', activeAccountId: 'a5' }
]

describe('repairLegacyUsageGroups', () => {
  it('removes the usage tree, lifts real groups and restores misplaced bots', () => {
    const out = repairLegacyUsageGroups(badGroups, badBots, accounts)
    expect(out.repaired).toBe(true)
    expect(out.groups.map((group) => group.id)).toEqual([
      'grp_mxvngi341imt9f6',
      'grp_mwqbwbpr30ir5q0',
      'grp_mx0ekkbu1jpbta9m',
      'g-work',
      'grp_mwrf7gb41twrksl',
      'grp_mxunzy731y7zykx',
      'grp_mxvlvq0mjt7koap'
    ])
    expect(out.groups.find((group) => group.id === 'grp_mxvngi341imt9f6')?.parentId).toBeUndefined()
    expect(out.groups.find((group) => group.id === 'grp_mx0ekkbu1jpbta9m')?.parentId).toBe('grp_mwqbwbpr30ir5q0')
    expect(out.groups.find((group) => group.id === 'g-work')?.parentId).toBeUndefined()
    expect(out.bots.find((bot) => bot.id === 'b1')?.groupId).toBe('grp_mxvngi341imt9f6')
    expect(out.bots.find((bot) => bot.id === 'b2')?.groupId).toBe('grp_mxvngi341imt9f6')
    expect(out.bots.find((bot) => bot.id === 'b3')?.groupId).toBe('grp_mxunzy731y7zykx')
    // Unknown bot falls back to the largest real group of its platform (muse: mmee).
    expect(out.bots.find((bot) => bot.id === 'b4')?.groupId).toBe('grp_mxunzy731y7zykx')
    expect(out.bots).toHaveLength(5)
  })

  it('uses the sync base for a bot whose original group is still alive', () => {
    const out = repairLegacyUsageGroups(
      badGroups,
      badBots,
      accounts,
      { baseGroupByHandle: new Map([['mr99999unknown@lolioa.com', 'grp_mxunzy731y7zykx']]) }
    )
    expect(out.bots.find((bot) => bot.id === 'b4')?.groupId).toBe('grp_mxunzy731y7zykx')
  })

  it('is idempotent', () => {
    const once = repairLegacyUsageGroups(badGroups, badBots, accounts)
    const twice = repairLegacyUsageGroups(once.groups, once.bots, accounts)
    expect(twice.repaired).toBe(false)
    expect(twice.groups).toBe(once.groups)
    expect(twice.bots).toBe(once.bots)
  })

  it('leaves a clean tree untouched', () => {
    const groups = [{ id: 'g-work', name: 'Workspace' }, { id: 'grp_p', name: 'Pro1' }]
    const bots = [{ id: 'b', platformId: 'hark', groupId: 'grp_p', activeAccountId: 'a1' }]
    const out = repairLegacyUsageGroups(groups, bots, accounts)
    expect(out.repaired).toBe(false)
    expect(out.groups).toBe(groups)
    expect(out.bots).toBe(bots)
  })
})
