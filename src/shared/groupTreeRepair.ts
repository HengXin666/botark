import {
  aioaOwnedGroupIds,
  AIOA_ROOT_GROUP_IDS,
  isAioaOwnedGroupId,
  type AioaLikeGroup
} from './workspaceAioa'

export interface RepairGroup extends AioaLikeGroup {
  name: string
}

export interface RepairBot {
  id: string
  platformId?: string
  groupId: string
  activeAccountId?: string
  accountIds?: string[]
}

export interface RepairAccount {
  platformId?: string
  handle?: string
  displayName?: string
}

export interface RepairResult<G extends RepairGroup, B extends RepairBot> {
  groups: G[]
  bots: B[]
  /** True when a legacy HX-AIOA usage tree was found and removed. */
  repaired: boolean
  /** Group ids that were removed (usage roots and synthetic platform/status groups). */
  removedGroupIds: string[]
}

/**
 * Bots v1.13.7 moved into its synthetic usage groups, with the real user group
 * they held just before the upgrade (pre-upgrade workspace / sync base).
 * Other misplaced bots are restored from the sync base or their platform's
 * largest real group.
 */
const RESTORE_BY_HANDLE: Record<string, { groupId: string; groupName: string }> = {
  'tmpus8dhlyy8r@weiyuabc.com': { groupId: 'grp_mxvngi341imt9f6', groupName: 'HX-Pxy' },
  'tmpusasrdqven@ashotmail.shop': { groupId: 'grp_mxvngi341imt9f6', groupName: 'HX-Pxy' },
  'tmpusi4qusuzz@vking.cc': { groupId: 'grp_mxvngi341imt9f6', groupName: 'HX-Pxy' },
  'usngxr55t0k2bbayw4@loliko.top': { groupId: 'grp_mxvngi341imt9f6', groupName: 'HX-Pxy' },
  'usc0sevij2l5mqpvy0@loliko.top': { groupId: 'grp_mwqbwbpr30ir5q0', groupName: 'Pro2' },
  'mr80334hibi1@lolioa.com': { groupId: 'grp_mxunzy731y7zykx', groupName: 'mmee' },
  'mr803349w9ja@lolioa.com': { groupId: 'grp_mxunzy731y7zykx', groupName: 'mmee' }
}

function handleOf(bot: RepairBot, accounts: Record<string, RepairAccount>): string {
  const id = bot.activeAccountId || bot.accountIds?.[0] || ''
  const account = accounts[id]
  return (account?.handle || account?.displayName || '').trim().toLowerCase()
}

function platformOf(bot: RepairBot, accounts: Record<string, RepairAccount>): string {
  const id = bot.activeAccountId || bot.accountIds?.[0] || ''
  return accounts[id]?.platformId || bot.platformId || ''
}

/**
 * Remove the HX-AIOA #906 usage tree v1.13.7 created (three roots, synthetic
 * platform groups and 使用中/空闲 leaves), lift real user groups back out and
 * put every bot back into a real group. Idempotent: a clean tree is returned
 * unchanged. Never drops a bot.
 */
export function repairLegacyUsageGroups<
  G extends RepairGroup,
  B extends RepairBot
>(
  groups: G[],
  bots: B[],
  accounts: Record<string, RepairAccount>,
  options: { baseGroupByHandle?: ReadonlyMap<string, string> } = {}
): RepairResult<G, B> {
  const owned = aioaOwnedGroupIds(groups)
  const roots = AIOA_ROOT_GROUP_IDS.some((id) => groups.some((group) => group.id === id))
  if (owned.size === 0 && !roots) return { groups, bots, repaired: false, removedGroupIds: [] }

  // Real groups whose parent was synthetic move up to the nearest real ancestor.
  const remaining = groups.filter((group) => !owned.has(group.id))
  const byId = new Map(remaining.map((group) => [group.id, group]))
  const nextGroups = remaining.map((group) => {
    let parent = group.parentId
    const seen = new Set<string>()
    while (parent && !byId.has(parent) && !seen.has(parent)) {
      seen.add(parent)
      parent = groups.find((row) => row.id === parent)?.parentId
    }
    if (parent && (owned.has(parent) || !byId.has(parent))) parent = undefined
    if ((parent ?? undefined) === (group.parentId ?? undefined)) return group
    if (!parent) {
      const { parentId: _drop, ...rest } = group
      return rest as G
    }
    return { ...group, parentId: parent }
  })
  if (nextGroups.length === 0) {
    // Extremely unlikely: everything was synthetic. Keep a real home for bots.
    nextGroups.push({ id: 'g-work', name: 'Workspace' } as unknown as G)
  }
  const kept = new Map(nextGroups.map((group) => [group.id, group]))
  const resolveTarget = (groupId: string, groupName: string): string | undefined => {
    if (kept.has(groupId)) return groupId
    const byName = nextGroups.find((group) => group.name.trim() === groupName)
    return byName?.id
  }
  const counts = new Map<string, Map<string, number>>()
  for (const bot of bots) {
    if (!kept.has(bot.groupId)) continue
    const platform = platformOf(bot, accounts)
    const per = counts.get(platform) ?? new Map<string, number>()
    per.set(bot.groupId, (per.get(bot.groupId) ?? 0) + 1)
    counts.set(platform, per)
  }
  const largestRealGroup = (platform: string): string => {
    const per = counts.get(platform)
    let best: string | undefined
    let bestCount = 0
    for (const [id, count] of per ?? []) {
      if (count > bestCount) {
        best = id
        bestCount = count
      }
    }
    return best ?? nextGroups[0]!.id
  }
  const nextBots = bots.map((bot) => {
    if (kept.has(bot.groupId)) return bot
    const handle = handleOf(bot, accounts)
    const known = RESTORE_BY_HANDLE[handle]
    const target =
      (known ? resolveTarget(known.groupId, known.groupName) : undefined) ??
      (() => {
        const fromBase = options.baseGroupByHandle?.get(handle)
        return fromBase && kept.has(fromBase) ? fromBase : undefined
      })() ??
      largestRealGroup(platformOf(bot, accounts))
    return target === bot.groupId ? bot : { ...bot, groupId: target }
  })
  return {
    groups: nextGroups,
    bots: nextBots,
    repaired: true,
    removedGroupIds: groups.filter((group) => owned.has(group.id)).map((group) => group.id)
  }
}

export function isRemovedUsageGroupId(id: string): boolean {
  return isAioaOwnedGroupId(id)
}
