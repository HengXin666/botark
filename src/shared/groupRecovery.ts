// Pure helpers that recover a stripped workspace's group tree and bot group
// assignments from a healthy VPS snapshot, and place replicated account ops
// without dumping everything into a staging group.
import { SYNC_STAGING_GROUPS } from './workspaceMetadata'
import { isAioaOwnedGroupId } from './workspaceAioa'

export interface RecoveryGroup {
  id: string
  name: string
  parentId?: string
  collapsed?: boolean
}

export interface RecoveryBot {
  id: string
  groupId: string
  handle?: string
}

export interface RemoteGroupView {
  id: string
  name: string
  parentId?: string
  localUsage?: boolean
}

export interface RemoteBotView {
  handle: string
  name: string
  groupId: string
}

// 'muse' is intentionally NOT a staging name here: users also name their real Muse group 'muse'.
const STAGING_NAMES = new Set(
  [SYNC_STAGING_GROUPS.accountLog, SYNC_STAGING_GROUPS.harkImport].map((name) => name.toLowerCase())
)

function isStagingGroup(group: { name: string }): boolean {
  return STAGING_NAMES.has(group.name.trim().toLowerCase())
}

/** True when a group list has no real user groups (only the default seed / staging groups). */
export function hasOnlyPlaceholderGroups(groups: ReadonlyArray<RecoveryGroup>): boolean {
  return groups.filter((g) => !isStagingGroup(g) && g.name.trim() !== 'Workspace').length === 0
}

/**
 * A workspace is considered stripped when bots were rebuilt without their
 * groups: either the group tree only holds placeholders/staging groups, or a
 * large share of bots landed in the account-log staging group ('同步').
 */
export function looksLikeStrippedWorkspace(
  groups: ReadonlyArray<RecoveryGroup>,
  bots: ReadonlyArray<{ groupId: string }>
): boolean {
  if (bots.length < 10) return false
  const customGroups = groups.filter((g) => !isStagingGroup(g) && !isAioaOwnedGroupId(g.id) && g.name.trim() !== 'Workspace')
  if (customGroups.length === 0) return true
  const stagingIds = new Set(groups.filter(isStagingGroup).map((g) => g.id))
  const inStaging = bots.filter((b) => stagingIds.has(b.groupId)).length
  return inStaging >= 10 && inStaging >= bots.length * 0.25
}

function normalizeHandle(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase()
}

export interface PlacementResolution {
  /** Existing group id to use, if one exists. */
  groupId?: string
  /** Group to create (with parent chain) when the group does not exist yet. */
  createGroup?: { id: string; name: string; parentId?: string }
}

/** Pick a target group for a replicated add, preferring VPS group placement over staging groups. */
export function placementForRemoteGroup(
  handle: string | undefined,
  localGroups: ReadonlyArray<RecoveryGroup>,
  remoteGroups: ReadonlyArray<RemoteGroupView>,
  remoteBotsByHandle: ReadonlyMap<string, { groupId: string; name?: string }>
): PlacementResolution {
  const h = normalizeHandle(handle)
  const remoteBot = h ? remoteBotsByHandle.get(h) : undefined
  const remoteGroup = remoteBot ? remoteGroups.find((g) => g.id === remoteBot.groupId) : undefined
  if (remoteGroup && remoteGroup.name.trim() && !isStagingGroup(remoteGroup) && !isAioaOwnedGroupId(remoteGroup.id)) {
    const byId = localGroups.find((g) => g.id === remoteGroup.id)
    if (byId) return { groupId: byId.id }
    const byName = localGroups.find(
      (g) => !isStagingGroup(g) && g.name.trim().toLowerCase() === remoteGroup.name.trim().toLowerCase()
    )
    if (byName) return { groupId: byName.id }
    const parentRemote = remoteGroup.parentId ? remoteGroups.find((g) => g.id === remoteGroup.parentId) : undefined
    const localParent = parentRemote && !isAioaOwnedGroupId(parentRemote.id)
      ? localGroups.find(
          (g) => g.id === parentRemote.id || g.name.trim().toLowerCase() === parentRemote.name.trim().toLowerCase()
        )
      : undefined
    return {
      createGroup: {
        id: remoteGroup.id,
        name: remoteGroup.name,
        ...(localParent ? { parentId: localParent.id } : {})
      }
    }
  }
  // No remote placement: use a non-staging group rather than the sync staging group.
  const nonStaging = localGroups.filter((g) => !isStagingGroup(g) && !isAioaOwnedGroupId(g.id))
  const workspace = nonStaging.find((g) => g.name.trim().toLowerCase() === 'workspace') ?? nonStaging[0]
  return workspace ? { groupId: workspace.id } : { createGroup: { id: 'g-work', name: 'Workspace' } }
}

/** Build a recovered group tree + bot groupId map from remote groups/bots, preserving local AIOA tree. */
export function recoverGroupsFromRemote(
  localGroups: ReadonlyArray<RecoveryGroup>,
  localBots: ReadonlyArray<RecoveryBot>,
  remoteGroups: ReadonlyArray<RemoteGroupView>,
  remoteBots: ReadonlyArray<RemoteBotView>
): { groups: RecoveryGroup[]; botGroupByLocalBotId: Map<string, string> } {
  const remoteIds = new Set(remoteGroups.map((g) => g.id))
  const merged = new Map<string, RecoveryGroup>()
  for (const rg of remoteGroups) {
    if (isAioaOwnedGroupId(rg.id) || rg.localUsage) continue
    if (!rg.name.trim()) continue
    const existing = localGroups.find((g) => g.id === rg.id)
    merged.set(rg.id, {
      ...(existing ?? {}),
      id: rg.id,
      name: rg.name,
      ...(rg.parentId && remoteIds.has(rg.parentId) && !isAioaOwnedGroupId(rg.parentId) ? { parentId: rg.parentId } : {})
    })
  }
  for (const lg of localGroups) {
    if (merged.has(lg.id)) continue
    if (isAioaOwnedGroupId(lg.id)) merged.set(lg.id, { ...lg })
  }
  for (const lg of localGroups) {
    if (merged.has(lg.id) || isAioaOwnedGroupId(lg.id) || isStagingGroup(lg)) continue
    merged.set(lg.id, { ...lg })
  }
  const groups = [...merged.values()]

  const remoteGroupIds = new Set(groups.map((g) => g.id))
  const placementByHandle = new Map<string, string>()
  for (const rb of remoteBots) {
    const h = normalizeHandle(rb.handle)
    if (h && remoteGroupIds.has(rb.groupId) && !placementByHandle.has(h)) {
      placementByHandle.set(h, rb.groupId)
    }
  }
  const botGroupByLocalBotId = new Map<string, string>()
  for (const b of localBots) {
    const gid = b.handle ? placementByHandle.get(normalizeHandle(b.handle)) : undefined
    if (gid) botGroupByLocalBotId.set(b.id, gid)
  }
  return { groups, botGroupByLocalBotId }
}
