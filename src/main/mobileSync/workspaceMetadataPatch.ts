import type {
  MobileSyncedAccount,
  MobileSyncedBot,
  MobileSyncedGroup,
  MobileWorkspaceSnapshot
} from '@shared/mobileSync'
import { stripAioaFromPayload, syncedGroupsToPrune } from '@shared/workspaceMetadata'
import { aioaProtectedGroupIds } from '@shared/workspaceAioa'
import { orderLike } from '@shared/groupOrder'

/** Imported account that may not have a bot in the mirrored workspace yet. */
export interface WorkspaceMetadataAccountHint {
  accountId: string
  handle: string
  displayName?: string
  platformId?: string
}

export interface WorkspaceMetadataApplyOptions {
  knownAccounts?: WorkspaceMetadataAccountHint[]
  createMissingBots?: boolean
}

export interface WorkspaceMetadataApplyResult {
  groupsCreated: number
  groupsRenamed: number
  botsMatched: number
  botsUpdated: number
  botsCreated: number
  botsUnmatched: number
  /** Group tree revision after this patch (botark#75). */
  groupsRev: number
}

interface IncomingGroup {
  id?: unknown
  name?: unknown
  collapsed?: unknown
  parentId?: unknown
  order?: unknown
  localUsage?: unknown
  localLocked?: unknown
}

interface IncomingBot {
  matchHandle?: unknown
  name?: unknown
  groupId?: unknown
  pinned?: unknown
  localLocked?: unknown
}

interface NormalizedPayload {
  groups: IncomingGroup[]
  bots: IncomingBot[]
  retiredGroupIds: unknown
  deleteGroupIds: unknown
  localLocks?: unknown
  /** When true, payload's localUsage subtree replaces the previous one (prunes marker groups no longer present). */
  replaceLocalUsage?: boolean
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizePayload(payload: unknown): NormalizedPayload {
  const root = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
  return {
    groups: Array.isArray(root['groups']) ? (root['groups'] as IncomingGroup[]) : [],
    bots: Array.isArray(root['bots']) ? (root['bots'] as IncomingBot[]) : [],
    retiredGroupIds: root['retiredGroupIds'],
    deleteGroupIds: root['deleteGroupIds'],
    ...(Array.isArray(root['localLocks']) ? { localLocks: root['localLocks'] } : {}),
    ...(root['replaceLocalUsage'] === true ? { replaceLocalUsage: true } : {})
  }
}

function handleOf(account: MobileSyncedAccount | undefined): string {
  if (!account) return ''
  return (text(account.handle) || text(account.displayName)).toLowerCase()
}

function accountFromHint(hint: WorkspaceMetadataAccountHint): MobileSyncedAccount {
  const handle = text(hint.handle) || text(hint.displayName)
  return {
    id: text(hint.accountId),
    platformId: hint.platformId === 'meta-muse' ? 'meta-muse' : 'hark',
    displayName: text(hint.displayName) || handle,
    handle,
    status: 'offline'
  }
}

/**
 * Tree fields (HX-AIOA#906, botark#75): only touched when the patch carries
 * them, so an older desktop that sends flat `{id, name}` groups keeps the
 * parent and order another writer stored. `parentId: null` or `''` clears it.
 */
function applyTreeFields(group: MobileSyncedGroup, raw: IncomingGroup): void {
  if (raw && 'parentId' in raw) {
    const parentId = text(raw.parentId)
    if (parentId && parentId !== group.id) group.parentId = parentId
    else delete group.parentId
  }
  if (typeof raw?.order === 'number' && Number.isFinite(raw.order)) group.order = raw.order
  if (raw && 'localUsage' in raw) {
    if (raw.localUsage === true) group.localUsage = true
    else delete group.localUsage
  }
  if (raw && 'localLocked' in raw) {
    if (raw.localLocked === true) group.localLocked = true
    else delete group.localLocked
  }
}

/**
 * Rev check (botark#75): a writer that sends a numeric `baseRev` must match the
 * snapshot's `groupsRev`; writers without it (older desktops) skip the check.
 * Returns the current rev when the writer is behind, otherwise null.
 */
export function staleGroupsRev(snapshot: MobileWorkspaceSnapshot | null | undefined, payload: unknown): number | null {
  const root = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
  const base = root['baseRev']
  if (typeof base !== 'number' || !Number.isFinite(base)) return null
  const rev = snapshot?.groupsRev ?? 0
  return base === rev ? null : rev
}

/**
 * Carry tree fields over from the previous snapshot for groups whose incoming
 * copy has none, so a browser that does not know about nesting cannot wipe it
 * by pushing a full snapshot.
 */
export function keepGroupTree(previous: MobileSyncedGroup[] | undefined, next: MobileSyncedGroup[]): MobileSyncedGroup[] {
  const before = new Map((previous ?? []).map((group) => [group.id, group]))
  return next.map((group) => {
    const old = before.get(group.id)
    if (!old || 'parentId' in group || 'order' in group) return group
    return {
      ...group,
      ...(old.parentId ? { parentId: old.parentId } : {}),
      ...(old.order !== undefined ? { order: old.order } : {})
    }
  })
}

/**
 * Merge a metadata-only patch into a workspace snapshot, matching bots by the
 * handle of their active account instead of by bot id.
 */
export function applyWorkspaceMetadataPatch(
  snapshot: MobileWorkspaceSnapshot,
  payload: unknown,
  options: WorkspaceMetadataApplyOptions = {}
): { snapshot: MobileWorkspaceSnapshot; result: WorkspaceMetadataApplyResult } {
  // An older desktop may still send its HX-AIOA usage tree; the VPS keeps its own.
  const incoming = normalizePayload(stripAioaFromPayload(payload as Record<string, unknown>))
  const result: WorkspaceMetadataApplyResult = {
    groupsCreated: 0,
    groupsRenamed: 0,
    botsMatched: 0,
    botsUpdated: 0,
    botsCreated: 0,
    botsUnmatched: 0,
    groupsRev: snapshot.groupsRev ?? 0
  }
  if (incoming.groups.length > 0) result.groupsRev += 1

  const groups: MobileSyncedGroup[] = snapshot.groups.map((group) => ({ ...group }))
  const groupIndex = new Map<string, MobileSyncedGroup>(groups.map((group) => [group.id, group]))
  // The VPS HX-AIOA subtree (roots, synthetic groups and real groups nested
  // under them) keeps its parent/order no matter what a desktop sends.
  const localUsageBefore = new Set<string>()
  for (const g of groups) if (g.localUsage) localUsageBefore.add(g.id)
  for (let grew = true; grew; ) {
    grew = false
    for (const g of groups) if (g.parentId && localUsageBefore.has(g.parentId) && !localUsageBefore.has(g.id)) { localUsageBefore.add(g.id); grew = true }
  }
  const localUsageRootSent = incoming.groups.some((g) => g.localUsage === true)
  const protectedIds = new Set([...aioaProtectedGroupIds(groups)].filter((id) => !localUsageBefore.has(id) && !(localUsageRootSent && id === 'g_root_local')))
  for (const raw of incoming.groups) {
    const id = text(raw?.id)
    const name = text(raw?.name)
    if (!id || !name) continue
    const existing = groupIndex.get(id)
    if (existing) {
      if (existing.name !== name) {
        existing.name = name
        result.groupsRenamed += 1
      }
      if (typeof raw?.collapsed === 'boolean') existing.collapsed = raw.collapsed
      if (!protectedIds.has(id)) applyTreeFields(existing, raw)
      continue
    }
    const created: MobileSyncedGroup = { id, name, collapsed: raw?.collapsed === true }
    applyTreeFields(created, raw)
    groups.push(created)
    groupIndex.set(id, created)
    result.groupsCreated += 1
  }

  const patches = new Map<string, { name: string; groupId: string; pinned?: boolean; localLocked?: boolean }>()
  for (const raw of incoming.bots) {
    const handle = text(raw?.matchHandle).toLowerCase()
    const name = text(raw?.name)
    const groupId = text(raw?.groupId)
    if (!handle || !name || !groupId) continue
    // A bot pointed at a group the patch stripped keeps its current group.
    if (!groupIndex.has(groupId)) continue
    patches.set(handle, {
      name,
      groupId,
      pinned: typeof raw?.pinned === 'boolean' ? raw.pinned : undefined,
      ...(typeof raw?.localLocked === 'boolean' ? { localLocked: raw.localLocked } : {})
    })
  }

  const accounts: Record<string, MobileSyncedAccount> = {}
  for (const [id, acc] of Object.entries(snapshot.accounts)) {
    accounts[id] = { ...acc }
  }
  const lockHandles = Array.isArray(incoming.localLocks)
    ? new Set(incoming.localLocks.filter((h): h is string => typeof h === 'string' && h.trim().length > 0).map((h) => h.trim().toLowerCase()))
    : null
  if (lockHandles) {
    for (const acc of Object.values(accounts)) {
      const locked = lockHandles.has(handleOf(acc))
      if (locked) acc.localLocked = true
      else delete acc.localLocked
    }
  }
  const applyBotLock = (b: MobileSyncedBot): MobileSyncedBot => {
    const handle = handleOf(accounts[b.activeAccountId])
    const locked = lockHandles ? lockHandles.has(handle) : lockHandles === null && (b.localLocked === true || (accounts[b.activeAccountId]?.localLocked === true))
    const next = { ...b }
    if (locked) next.localLocked = true
    else delete next.localLocked
    return next
  }
  const bots: MobileSyncedBot[] = []
  for (const bot of snapshot.bots) {
    const handle = handleOf(accounts[bot.activeAccountId])
    const patch = handle ? patches.get(handle) : undefined
    if (!patch) {
      bots.push(applyBotLock(bot))
      continue
    }
    result.botsMatched += 1
    const next: MobileSyncedBot = { ...bot, name: patch.name, groupId: patch.groupId }
    if (patch.pinned !== undefined) next.pinned = patch.pinned
    const finalBot = applyBotLock(next)
    if (finalBot.name !== bot.name || finalBot.groupId !== bot.groupId || finalBot.pinned !== bot.pinned || finalBot.localLocked !== bot.localLocked) {
      result.botsUpdated += 1
    }
    bots.push(finalBot)
  }

  if (options.createMissingBots === true && patches.size > 0) {
    const matched = new Set<string>()
    for (const bot of bots) {
      const handle = handleOf(accounts[bot.activeAccountId])
      if (handle && patches.has(handle)) matched.add(handle)
    }
    for (const hint of options.knownAccounts ?? []) {
      const accountId = text(hint?.accountId)
      const handle = (text(hint?.handle) || text(hint?.displayName)).toLowerCase()
      if (!accountId || !handle) continue
      const patch = patches.get(handle)
      if (!patch || matched.has(handle)) continue
      const botId = 'bot_' + accountId
      const index = bots.findIndex((bot) => bot.id === botId)
      if (!accounts[accountId]) accounts[accountId] = accountFromHint(hint)
      if (index >= 0) {
        const existing = bots[index]!
        const next: MobileSyncedBot = { ...existing, name: patch.name, groupId: patch.groupId }
        if (patch.pinned !== undefined) next.pinned = patch.pinned
        if (next.name !== existing.name || next.groupId !== existing.groupId) result.botsUpdated += 1
        bots[index] = next
        matched.add(handle)
        continue
      }
      const created: MobileSyncedBot = {
        id: botId,
        platformId: accounts[accountId]?.platformId || 'hark',
        name: patch.name,
        groupId: patch.groupId,
        activeAccountId: accountId,
        lastActivityAt: Date.now()
      }
      if (patch.pinned !== undefined) created.pinned = patch.pinned
      bots.push(applyBotLock(created))
      result.botsCreated += 1
      matched.add(handle)
    }
  }

  const prune = syncedGroupsToPrune(groups, new Set(bots.map((bot) => bot.groupId)), incoming)
  const incomingIds = new Set(incoming.groups.map((g) => text(g?.id)).filter(Boolean))
  const sendsMarker = incoming.replaceLocalUsage === true || incoming.groups.some((g) => g.localUsage === true)
  const occupied = new Set(bots.map((b) => b.groupId))
  const dropStale = new Set<string>()
  if (sendsMarker) {
    // Old marker groups that this patch did not re-send are retired (once empty);
    // never touch real groups, even if they were under 本地使用中 earlier.
    for (const g of groups) {
      if (g.localUsage && !incomingIds.has(g.id) && !occupied.has(g.id)) dropStale.add(g.id)
    }
  }
  const nextGroups = groups
    .filter((group) => !dropStale.has(group.id) && (!prune.has(group.id) || localUsageBefore.has(group.id) || group.localUsage === true))
    .map((group) => {
      if (group.parentId && dropStale.has(group.parentId)) {
        const { parentId: _drop, ...rest } = group
        return rest
      }
      return group
    })

  result.botsUnmatched = snapshot.bots.length - result.botsMatched
  return {
    snapshot: {
      ...snapshot,
      updatedAtMs: Date.now(),
      groups: orderLike(nextGroups, incoming.groups),
      groupsRev: result.groupsRev,
      bots,
      accounts,
      ...(Array.isArray(incoming.localLocks)
        ? { localLocks: [...lockHandles ?? new Set<string>()].sort() }
        : snapshot.localLocks !== undefined ? { localLocks: snapshot.localLocks } : {})
    },
    result
  }
}
