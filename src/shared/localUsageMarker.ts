/**
 * HX-AIOA #906 / botark#75 本地使用中 + 本地锁定 marker.
 * The desktop computes a VPS-side subtree under 本地使用中 (g_root_local):
 *   本地使用中 / <平台> / 使用中      — bots used on this desktop
 *   本地使用中 / <平台> / 本地锁定    — bots locked for local-only use
 * Pure projection: never stored as desktop groups; sent in metadata patches.
 */
export const LOCAL_USAGE_ROOT_ID = 'g_root_local'
export const LOCAL_USAGE_ROOT_NAME = '本地使用中'
export const AIOA_USAGE_ROOT_ID = 'g_root_aioa'
export const IDLE_USAGE_ROOT_ID = 'g_root_idle'
export const LOCAL_USAGE_LEAF = '使用中'
export const LOCKED_USAGE_LEAF = '本地锁定'
export const IDLE_USAGE_LEAF = '空闲'

export interface UsageTreeGroup {
  id: string
  name: string
  parentId?: string
  order?: number
  localUsage?: boolean
  localLocked?: boolean
}

export interface LocalUsageBot {
  handle: string
  platform: string
  local: boolean
  aioa: boolean
  locked?: boolean
}

const PLATFORM_LABELS: Record<string, string> = {
  hark: 'Hark',
  'meta-muse': 'Meta Muse',
  antigravity: 'Antigravity',
  grok: 'Grok Bot',
  dot: 'Dot',
  hermes: 'Hermes',
  heymomo: 'Hey Momo'
}

export function usagePlatformLabel(platform: string): string {
  const p = (platform || '').trim()
  if (!p) return '其他'
  return PLATFORM_LABELS[p.toLowerCase()] ?? p[0]!.toUpperCase() + p.slice(1)
}

/** Deterministic non-colliding group id for a platform or leaf under g_root_local. */
export function usageGroupId(parentKey: string, name: string): string {
  const raw = `${parentKey}/${name}`.toLowerCase()
  let hash = 0x811c9dc5
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `g_lu_${hash.toString(16).padStart(8, '0')}`
}

/** True for g_root_local itself or any group nested beneath it. */
export function localUsageSubtreeIds(groups: ReadonlyArray<{ id: string; parentId?: string }>): Set<string> {
  const ids = new Set<string>([LOCAL_USAGE_ROOT_ID])
  let grew = true
  while (grew) {
    grew = false
    for (const g of groups) {
      if (g.parentId && ids.has(g.parentId) && !ids.has(g.id)) {
        ids.add(g.id)
        grew = true
      }
    }
  }
  return ids
}

export interface LocalUsageProjection {
  /** Root (if needed), platform groups and leaves to upsert on VPS. */
  groups: UsageTreeGroup[]
  /** Lowercase handle -> leaf groupId for bots that belong under 本地使用中. */
  botGroupByHandle: Record<string, string>
  /** Lowercase handles of locally-locked accounts. */
  lockedHandles: string[]
}

/**
 * Build the VPS-side 本地使用中 subtree from local bots.
 * Locked bots always go to <平台>/本地锁定 (even if AIOA uses them — lock wins).
 * Non-AIOA bots with local usage signals go to <平台>/使用中.
 */
export function buildLocalUsageProjection(
  bots: ReadonlyArray<LocalUsageBot>,
  existingGroups: ReadonlyArray<{ id: string; name: string; parentId?: string }> = []
): LocalUsageProjection {
  // Reuse existing platform group ids under g_root_local where names already match.
  const platformGroupId = new Map<string, string>()
  for (const g of existingGroups) {
    if (g.parentId === LOCAL_USAGE_ROOT_ID && g.id !== LOCAL_USAGE_ROOT_ID) {
      platformGroupId.set(g.name, g.id)
    }
  }
  const groups: UsageTreeGroup[] = []
  const botGroupByHandle: Record<string, string> = {}
  const lockedHandleSet = new Set<string>()
  const leaves = new Map<string, UsageTreeGroup>() // parentId -> (name->group) index kept via find
  void leaves

  const findOrAdd = (parentId: string, name: string, localLocked?: boolean): UsageTreeGroup => {
    const found = groups.find((g) => g.parentId === parentId && g.name === name)
    if (found) {
      if (localLocked && !found.localLocked) found.localLocked = true
      return found
    }
    const existingId = parentId === LOCAL_USAGE_ROOT_ID ? platformGroupId.get(name) : undefined
    const id = existingId ?? usageGroupId(parentId, name)
    const group: UsageTreeGroup = {
      id,
      name,
      parentId,
      localUsage: true,
      ...(localLocked ? { localLocked: true } : {})
    }
    groups.push(group)
    return group
  }

  const sorted = bots
    .filter((b) => b.handle && (b.locked || (b.local && !b.aioa)))
    .slice()
    .sort((a, b) => a.handle.localeCompare(b.handle))

  for (const b of sorted) {
    const handle = b.handle.trim().toLowerCase()
    if (!handle) continue
    const platformName = usagePlatformLabel(b.platform)
    const leafName = b.locked ? LOCKED_USAGE_LEAF : LOCAL_USAGE_LEAF
    const plat = findOrAdd(LOCAL_USAGE_ROOT_ID, platformName)
    const leaf = findOrAdd(plat.id, leafName, b.locked ? true : undefined)
    botGroupByHandle[handle] = leaf.id
    if (b.locked) lockedHandleSet.add(handle)
  }

  const outGroups: UsageTreeGroup[] = groups.length > 0
    ? [{ id: LOCAL_USAGE_ROOT_ID, name: LOCAL_USAGE_ROOT_NAME, order: 1, localUsage: true }, ...groups]
    : []
  return { groups: outGroups, botGroupByHandle, lockedHandles: [...lockedHandleSet].sort() }
}
