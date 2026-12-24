/**
 * Local-only remote-dispatch lock (HX-AIOA #906 + 用户要求：锁住一些账号/分组只给本地用，禁止 VPS/AIOA 远程调度).
 * Persisted locally on the desktop, mirrored to the VPS in `localLocks` (and as
 * bot.localLocked / account.localLocked on the mirrored snapshot) so the VPS
 * REST API and HX-AIOA both refuse remote sends/projects on locked accounts.
 */
export const REMOTE_LOCK_STORAGE_KEY = 'botark-remote-lock-v2'
export const LOCKED_USAGE_LEAF = '本地锁定'
export const LOCAL_USAGE_LEAF_NAME = '使用中'

export interface RemoteLockState {
  version: 2
  accountIds: string[]
  groupIds: string[]
}

interface BotLike {
  id: string
  groupId?: string
  activeAccountId?: string
  accountIds?: string[]
}
interface GroupLike {
  id: string
  parentId?: string
}

export function emptyRemoteLock(): RemoteLockState {
  return { version: 2, accountIds: [], groupIds: [] }
}

export function loadRemoteLock(): RemoteLockState {
  try {
    const raw = localStorage.getItem(REMOTE_LOCK_STORAGE_KEY)
    if (!raw) return emptyRemoteLock()
    const parsed = JSON.parse(raw) as Partial<RemoteLockState> | null
    return normalizeRemoteLock(parsed)
  } catch {
    return emptyRemoteLock()
  }
}

export function saveRemoteLock(next: RemoteLockState): void {
  try {
    localStorage.setItem(REMOTE_LOCK_STORAGE_KEY, JSON.stringify(normalizeRemoteLock(next)))
  } catch {
    /* storage unavailable */
  }
}

export function normalizeRemoteLock(value: unknown): RemoteLockState {
  if (!value || typeof value !== 'object') return emptyRemoteLock()
  const row = value as Record<string, unknown>
  const clean = (v: unknown): string[] =>
    Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()))] : []
  return { version: 2, accountIds: clean(row.accountIds), groupIds: clean(row.groupIds) }
}

/** All descendant group ids of groupIds (inclusive). */
export function expandLockedGroupIds(groups: ReadonlyArray<GroupLike>, groupIds: ReadonlySet<string>): Set<string> {
  const out = new Set(groupIds)
  let grew = true
  while (grew) {
    grew = false
    for (const g of groups) {
      if (g.parentId && out.has(g.parentId) && !out.has(g.id)) {
        out.add(g.id)
        grew = true
      }
    }
  }
  return out
}

/** Effective locked account ids: explicit account locks ∪ (bots inside locked groups' accountIds ∪ activeAccountId). */
export function effectiveLockedAccountIds(
  lock: RemoteLockState,
  groups: ReadonlyArray<GroupLike>,
  bots: ReadonlyArray<BotLike>
): Set<string> {
  const out = new Set(lock.accountIds)
  if (lock.groupIds.length > 0) {
    const gset = expandLockedGroupIds(groups, new Set(lock.groupIds))
    for (const b of bots) {
      if (b.groupId && gset.has(b.groupId)) {
        if (b.activeAccountId) out.add(b.activeAccountId)
        for (const a of b.accountIds ?? []) out.add(a)
      }
    }
  }
  return out
}

export function isBotLocallyLocked(bot: BotLike, lock: RemoteLockState, groups: ReadonlyArray<GroupLike>): boolean {
  const accounts = effectiveLockedAccountIds(lock, groups, [])
  if (bot.activeAccountId && accounts.has(bot.activeAccountId)) return true
  for (const a of bot.accountIds ?? []) if (accounts.has(a)) return true
  if (bot.groupId && lock.groupIds.length > 0) {
    if (expandLockedGroupIds(groups, new Set(lock.groupIds)).has(bot.groupId)) return true
  }
  return false
}
