/** HX-AIOA #906 usage roots that live only on the VPS workspace. */
export const AIOA_ROOT_GROUP_IDS = ['g_root_aioa', 'g_root_local', 'g_root_idle'] as const
const AIOA_ROOT_IDS: ReadonlySet<string> = new Set(AIOA_ROOT_GROUP_IDS)
/** Platform groups v1.13.7 synthesised under the usage roots. */
export const AIOA_PLATFORM_GROUP_NAMES = ['Antigravity', 'Meta Muse', 'Grok Bot', 'Dot', 'Hark', 'Hermes', 'Hey Momo'] as const
const PLATFORM_NAMES: ReadonlySet<string> = new Set(AIOA_PLATFORM_GROUP_NAMES.map((name) => name.toLowerCase()))
/** Usage-state leaves v1.13.7 synthesised below a platform group (or left at top level). */
export const AIOA_STATE_GROUP_NAMES = ['使用中', '空闲'] as const
const STATE_NAMES: ReadonlySet<string> = new Set(AIOA_STATE_GROUP_NAMES)
const VPS_GROUP_ID = /^g_[0-9a-f]{6}$/

/** Creation time encoded by createId(prefix): `<prefix>_<base36 ms><counter><rand>`. */
export function createdAtFromId(id: string): number | null {
  const match = /^[a-z]+_([0-9a-z]{8})/.exec(id)
  if (!match) return null
  const ms = parseInt(match[1]!, 36)
  // Ids from the timestamp generator are at least 13 digits in base 36 (2017+).
  return Number.isFinite(ms) && ms > 1_500_000_000_000 && ms < 4_000_000_000_000 ? ms : null
}

export interface AioaLikeGroup {
  id: string
  name?: string
  parentId?: string
  localUsage?: boolean
}

export function isAioaRootGroupId(id: string): boolean {
  return AIOA_ROOT_IDS.has(id)
}

/** VPS-side group ids only: the three usage roots and the `g_<hex>` groups. */
export function isAioaOwnedGroupId(id: string): boolean {
  return AIOA_ROOT_IDS.has(id) || VPS_GROUP_ID.test(id)
}

export function isAioaPlatformGroupName(name: string | undefined): boolean {
  return Boolean(name) && PLATFORM_NAMES.has((name ?? '').trim().toLowerCase())
}

export function isAioaStateGroupName(name: string | undefined): boolean {
  return Boolean(name) && STATE_NAMES.has((name ?? '').trim())
}

/**
 * Every group id the desktop must never delete, rename, pull in or list as
 * retired: the VPS usage tree and the platform/state groups v1.13.7 made.
 * Real user groups (待命, Workspace, Pro1, mmee, ...) are not matched.
 */
export function aioaOwnedGroupIds(
  groups: ReadonlyArray<AioaLikeGroup>,
  options: { requireRoot?: boolean } = {}
): Set<string> {
  const byId = new Map(groups.map((group) => [group.id, group]))
  const owned = new Set<string>()
  const hasRoot = groups.some((group) => AIOA_ROOT_IDS.has(group.id))
  // A sync base left from v1.13.7 may already have lost its roots to an earlier
  // cleanup; its platform/state rows (parent now missing) are still synthetic.
  if (!hasRoot && options.requireRoot !== false) return owned
  if (hasRoot) {
    // One root means the v1.13.7 usage tree: all three roots are synthetic, even
    // when only one of them still has a row (older bases kept references only).
    for (const id of AIOA_ROOT_IDS) owned.add(id)
  }
  // Desktop-written 本地使用中 marker groups carry localUsage: true (and their descendants).
  const localUsageIds = new Set<string>()
  for (const g of groups) if (g.localUsage) localUsageIds.add(g.id)
  for (let grew = true; grew; ) {
    grew = false
    for (const g of groups) {
      if (g.parentId && localUsageIds.has(g.parentId) && !localUsageIds.has(g.id)) {
        localUsageIds.add(g.id)
        grew = true
      }
    }
  }
  const parentIsRootOrMissing = (group: AioaLikeGroup): boolean => {
    if (!group.parentId) return true
    return AIOA_ROOT_IDS.has(group.parentId) || !byId.has(group.parentId)
  }
  for (const group of groups) {
    if (localUsageIds.has(group.id)) continue
    if (isAioaOwnedGroupId(group.id)) {
      owned.add(group.id)
      continue
    }
    const parent = group.parentId ? byId.get(group.parentId) : undefined
    if (isAioaPlatformGroupName(group.name) && parentIsRootOrMissing(group)) {
      owned.add(group.id)
      continue
    }
    if (
      isAioaStateGroupName(group.name) &&
      (!parent || AIOA_ROOT_IDS.has(parent.id) || isAioaPlatformGroupName(parent.name))
    ) {
      owned.add(group.id)
    }
  }
  // Empty top-level 使用中/空闲 leftovers from the same v1.13.7 batch: created
  // no earlier than the oldest synthetic platform/state group.
  let batchStart: number | null = null
  for (const id of owned) {
    const at = createdAtFromId(id)
    if (at !== null && (batchStart === null || at < batchStart)) batchStart = at
  }
  if (batchStart !== null) {
    for (const group of groups) {
      if (owned.has(group.id) || group.parentId || !isAioaStateGroupName(group.name)) continue
      const at = createdAtFromId(group.id)
      if (at !== null && at >= batchStart) owned.add(group.id)
    }
  }
  return owned
}

export function isAioaOwnedGroup(group: AioaLikeGroup, all: ReadonlyArray<AioaLikeGroup>): boolean {
  return aioaOwnedGroupIds(all).has(group.id)
}

/**
 * The whole VPS HX-AIOA tree that must survive desktop sync untouched: every
 * synthetic group plus every real group nested under an AIOA root (待命,
 * HX-Pxy, Pro2, 定时任务, mmee, ...). Never delete or flatten these from a
 * sync or metadata patch: the desktop does not hold the roots and would
 * otherwise send them as top-level groups.
 */
export function aioaProtectedGroupIds(groups: ReadonlyArray<AioaLikeGroup>): Set<string> {
  const owned = aioaOwnedGroupIds(groups)
  const out = new Set<string>(owned)
  let grew = true
  while (grew) {
    grew = false
    for (const group of groups) {
      if (group.parentId && out.has(group.parentId) && !out.has(group.id)) {
        out.add(group.id)
        grew = true
      }
    }
  }
  return out
}

/**
 * Subset of AIOA groups whose bots are truly VPS/AIOA-owned (never reclassified
 * as desktop-local): groups strictly under the AIOA使用中 root (`g_root_aioa`).
 * Bots under 未使用/本地使用中 or plain user groups (Workspace, mmee, Pro1...) are
 * normal desktop bots even when HX-AIOA mounted them under a root.
 */
export function vpsExclusiveAioaGroupIds(groups: ReadonlyArray<AioaLikeGroup>): Set<string> {
  const out = new Set<string>()
  const hasAioaRoot = groups.some((g) => g.id === 'g_root_aioa')
  if (!hasAioaRoot) return out
  const outIds = new Set<string>(['g_root_aioa'])
  let grew = true
  while (grew) {
    grew = false
    for (const g of groups) {
      if (g.parentId && outIds.has(g.parentId) && !outIds.has(g.id)) {
        outIds.add(g.id)
        out.add(g.id)
        grew = true
      }
    }
  }
  return out
}
