/**
 * Nested sidebar sections. A group's parent is an optional `parentId`; an
 * absent or dangling one means top level, so data saved before nesting
 * existed needs no migration. Sibling order is the order of the `groups`
 * array filtered to one parent, the same rule the flat list always used.
 */
export interface TreeGroup {
  id: string
  parentId?: string
  /** Sibling sort key written by HX-AIOA (#906); lower first, absent means array order. */
  order?: number
}

/**
 * HX-AIOA #906's three usage-state roots. First level is fixed to these
 * three; the second is the platform and the third is the purpose. Keep the
 * ids identical to HX-AIOA so its metadata patches and ours land in the same
 * groups.
 */
export const USAGE_ROOT_GROUPS = [
  { id: 'g_root_aioa', name: 'AIOA使用中', order: 0 },
  { id: 'g_root_local', name: '本地使用中', order: 1 },
  { id: 'g_root_idle', name: '未使用', order: 2 }
] as const
export const USAGE_GROUP_DEPTH_MAX = 3
const USAGE_ROOT_IDS: ReadonlySet<string> = new Set(USAGE_ROOT_GROUPS.map((group) => group.id))

/** Which usage root a group belongs to (looks all the way up), or undefined when no root applies. */
export function usageRootOf(groups: ReadonlyArray<TreeGroup>, id: string): string | undefined {
  const byId = new Map(groups.map((group) => [group.id, group]))
  const seen = new Set<string>()
  let at: string | undefined = id
  while (at && !seen.has(at)) {
    if (USAGE_ROOT_IDS.has(at)) return at
    seen.add(at)
    at = byId.get(at)?.parentId
  }
  return undefined
}

/** The level a group sits at: 1 for a usage root, 2 for a platform, 3 for a purpose leaf. */
export function groupLevel(groups: ReadonlyArray<TreeGroup>, id: string): number {
  const byId = new Map(groups.map((group) => [group.id, group]))
  const seen = new Set<string>()
  let level = 1
  let at: string | undefined = byId.get(id)?.parentId
  while (at && !seen.has(at) && byId.has(at)) {
    seen.add(at)
    level += 1
    at = byId.get(at)?.parentId
  }
  return level
}

/** How many levels the subtree at `id` spans, including `id` itself. */
export function subtreeHeight(groups: ReadonlyArray<TreeGroup>, id: string): number {
  let height = 0
  let frontier = [id]
  const seen = new Set([id])
  while (frontier.length) {
    height += 1
    const next: string[] = []
    for (const group of groups) {
      if (!group.parentId || !frontier.includes(group.parentId) || seen.has(group.id)) continue
      seen.add(group.id)
      next.push(group.id)
    }
    frontier = next
  }
  return height
}

/** HX-AIOA #906: a group tree is at most three levels (usage root / platform / leaf). */
export function wouldExceedGroupLevel(
  groups: ReadonlyArray<TreeGroup>,
  id: string,
  parentId: string | null | undefined
): boolean {
  if (!parentId || !groups.some((group) => group.id === parentId)) return false
  return groupLevel(groups, parentId) + subtreeHeight(groups, id) > USAGE_GROUP_DEPTH_MAX
}

/**
 * HX-AIOA #906 flat-to-tree migration: add the three usage roots and hang
 * existing top-level groups under them (known names where HX-AIOA has a
 * name map, everything else under 未使用). Ids and members are untouched;
 * a tree that already carries a parent is left as is.
 */
const USAGE_FLAT_MOVES: Record<string, { parentId: string; name: string }> = {
  '[工作区]': { parentId: 'g_root_idle', name: '满额度' },
  满额度: { parentId: 'g_root_idle', name: '满额度' },
  AIOA: { parentId: 'g_root_aioa', name: '待命' },
  待命: { parentId: 'g_root_aioa', name: '待命' },
  额度0: { parentId: 'g_root_idle', name: '额度0' }
}

export function migrateUsageGroupTree<T extends TreeGroup & { name: string }>(groups: T[]): T[] {
  const ids = new Set(groups.map((group) => group.id))
  const missingRoots = USAGE_ROOT_GROUPS.filter((root) => !ids.has(root.id)).map(
    (root) => ({ id: root.id, name: root.name, order: root.order }) as unknown as T
  )
  const hasTree = groups.some((group) => Boolean(group.parentId))
  if (hasTree) return missingRoots.length ? [...missingRoots, ...groups] : groups
  if (groups.length === 0) return missingRoots.length ? missingRoots : groups
  const moved = groups.map((group) => {
    if (USAGE_ROOT_IDS.has(group.id)) return group
    const to = USAGE_FLAT_MOVES[group.name] ?? { parentId: 'g_root_idle', name: group.name }
    return { ...group, parentId: to.parentId, name: to.name }
  })
  const same = !missingRoots.length && moved.every((group, index) => group === groups[index])
  return same ? groups : [...missingRoots, ...moved]
}

/** True when making `parentId` the parent of `id` would put `id` under itself. */
export function wouldCycle(groups: ReadonlyArray<TreeGroup>, id: string, parentId: string | null | undefined): boolean {
  if (!parentId) return false
  if (parentId === id) return true
  const parentOf = new Map(groups.map((group) => [group.id, group.parentId]))
  const seen = new Set<string>()
  let at: string | undefined = parentId
  while (at && !seen.has(at)) {
    if (at === id) return true
    seen.add(at)
    at = parentOf.get(at)
  }
  return false
}

/**
 * Parents that point at a missing group or at the group itself are dropped,
 * and every cycle is cut at its smallest id so the cut is the same whoever
 * runs it. Returns the same array when nothing changes.
 */
export function normalizeParents<T extends TreeGroup>(groups: T[]): T[] {
  const ids = new Set(groups.map((group) => group.id))
  const parentOf = new Map<string, string | undefined>()
  for (const group of groups) {
    const parent = group.parentId && group.parentId !== group.id && ids.has(group.parentId) ? group.parentId : undefined
    parentOf.set(group.id, parent)
  }
  // Walk up from every group; a walk that comes back to a group it passed is a cycle.
  const settled = new Set<string>()
  for (const group of groups) {
    const path: string[] = []
    const onPath = new Set<string>()
    let at: string | undefined = group.id
    while (at && !settled.has(at) && !onPath.has(at)) {
      path.push(at)
      onPath.add(at)
      at = parentOf.get(at)
    }
    if (at && onPath.has(at)) {
      const loop = path.slice(path.indexOf(at))
      const cut = loop.reduce((min, id) => (id < min ? id : min))
      parentOf.set(cut, undefined)
    }
    for (const id of path) settled.add(id)
  }
  let changed = false
  const next = groups.map((group) => {
    const parent = parentOf.get(group.id)
    if (parent === group.parentId || (!parent && !group.parentId)) return group
    changed = true
    const { parentId: _drop, ...rest } = group
    return (parent ? { ...rest, parentId: parent } : rest) as T
  })
  return changed ? next : groups
}

/** Children of `parentId` (null for top level) in sibling order. */
export function childrenOf<T extends TreeGroup>(groups: ReadonlyArray<T>, parentId: string | null): T[] {
  const ids = new Set(groups.map((group) => group.id))
  return groups.filter((group) => {
    const parent = group.parentId && ids.has(group.parentId) ? group.parentId : null
    return parent === parentId
  })
}

export interface TreeRow<T> {
  group: T
  depth: number
  /** Ids from the top-level ancestor down to the parent. */
  ancestors: string[]
  hasChildren: boolean
}

/** Depth-first rows for rendering; groups caught in a cycle show at top level. */
export function treeRows<T extends TreeGroup>(groups: T[]): TreeRow<T>[] {
  const clean = normalizeParents(groups)
  const kids = new Map<string | null, T[]>()
  clean.forEach((group, index) => {
    const key = group.parentId ?? null
    const list = kids.get(key) ?? []
    list.push(groups[index]!)
    kids.set(key, list)
  })
  const rows: TreeRow<T>[] = []
  const walk = (parent: string | null, depth: number, ancestors: string[]): void => {
    for (const group of kids.get(parent) ?? []) {
      const children = kids.get(group.id) ?? []
      rows.push({ group, depth, ancestors, hasChildren: children.length > 0 })
      walk(group.id, depth + 1, [...ancestors, group.id])
    }
  }
  walk(null, 0, [])
  return rows
}

/** Ids of `id` and everything under it. */
export function subtreeIds(groups: ReadonlyArray<TreeGroup>, id: string): Set<string> {
  const out = new Set<string>([id])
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
 * Put `id` under `parentId` (null for top level), last among its new
 * siblings. Refuses a cycle by returning the same array.
 */
export function setParent<T extends TreeGroup>(groups: T[], id: string, parentId: string | null): T[] {
  const from = groups.findIndex((group) => group.id === id)
  if (from < 0) return groups
  const target = parentId && groups.some((group) => group.id === parentId) ? parentId : null
  const current = groups[from]!
  if ((current.parentId ?? null) === target) return groups
  if (wouldCycle(groups, id, target)) return groups
  if (wouldExceedGroupLevel(groups, id, target)) return groups
  const { parentId: _drop, ...rest } = current
  const moved = (target ? { ...rest, parentId: target } : rest) as T
  const without = groups.filter((group) => group.id !== id)
  const siblings = childrenOf(without, target)
  const last = siblings.length ? without.indexOf(siblings[siblings.length - 1]!) : -1
  const at = last >= 0 ? last + 1 : target ? without.findIndex((group) => group.id === target) + 1 : without.length
  without.splice(at, 0, moved)
  return without
}

/** Remove `id`; its children move up to its parent, keeping their places. */
export function removeAndReparent<T extends TreeGroup>(groups: T[], id: string): T[] {
  const gone = groups.find((group) => group.id === id)
  if (!gone) return groups
  const up = gone.parentId && gone.parentId !== id ? gone.parentId : undefined
  return groups
    .filter((group) => group.id !== id)
    .map((group) => {
      if (group.parentId !== id) return group
      const { parentId: _drop, ...rest } = group
      return (up ? { ...rest, parentId: up } : rest) as T
    })
}

/** Move `id` one step up (-1) or down (+1) among its siblings. */
export function moveAmongSiblings<T extends TreeGroup>(groups: T[], id: string, delta: number): T[] {
  const group = groups.find((row) => row.id === id)
  if (!group) return groups
  const siblings = childrenOf(groups, group.parentId && groups.some((row) => row.id === group.parentId) ? group.parentId : null)
  const at = siblings.indexOf(group)
  const other = siblings[at + Math.sign(delta)]
  if (!other) return groups
  const next = groups.slice()
  const i = next.indexOf(group)
  const j = next.indexOf(other)
  next[i] = other
  next[j] = group
  return next
}

/**
 * Drop `id` onto the row of `targetId`: it joins the target's sibling list
 * just before it (or after it when the drag came from above).
 */
export function placeBeside<T extends TreeGroup>(groups: T[], id: string, targetId: string, after = false): T[] {
  if (id === targetId) return groups
  const target = groups.find((group) => group.id === targetId)
  const moving = groups.find((group) => group.id === id)
  if (!target || !moving) return groups
  const parent = target.parentId ?? null
  if (wouldCycle(groups, id, parent)) return groups
  if (wouldExceedGroupLevel(groups, id, parent)) return groups
  const { parentId: _drop, ...rest } = moving
  const moved = (parent ? { ...rest, parentId: parent } : rest) as T
  const without = groups.filter((group) => group.id !== id)
  const at = without.indexOf(target) + (after ? 1 : 0)
  without.splice(at, 0, moved)
  return without
}
