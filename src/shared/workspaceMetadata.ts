import type { QuotaSample } from './quotaUsage'
import { aioaOwnedGroupIds, aioaProtectedGroupIds, isAioaOwnedGroupId } from './workspaceAioa'

/**
 * Metadata-only workspace patch used to align a remote BotArk with the local
 * desktop workspace.  It deliberately carries no credentials or messages:
 * only sidebar groups, display names, group assignments and quota readings.
 */
export interface WorkspaceMetadataGroup {
  id: string
  name: string
  collapsed?: boolean
  /** Parent group id; null or '' clears it, absent leaves it as it is. */
  parentId?: string | null
  /** Sibling sort key (HX-AIOA#906); lower first. */
  order?: number
  /** Part of the desktop-owned 本地使用中 marker subtree on the VPS (not synthetic AIOA-owned). */
  localUsage?: boolean
  localLocked?: boolean
}

export interface WorkspaceMetadataBot {
  /** Account handle (email/username) used as the stable cross-instance key. */
  matchHandle: string
  name: string
  groupId: string
  pinned?: boolean
  /** Locked for local-only use: VPS REST and HX-AIOA must refuse remote sends/dispatch. */
  localLocked?: boolean
}

/** A quota reading without the desktop's account id; the receiver keys it by handle. */
export type MirroredQuotaReading = Omit<QuotaSample, 'accountId' | 'accountName' | 'source'>

export interface WorkspaceMetadataQuota {
  matchHandle: string
  samples: MirroredQuotaReading[]
}

export interface WorkspaceMetadataPayload {
  /** The sender's full group list; groups absent here may be pruned on the receiver. */
  groups: WorkspaceMetadataGroup[]
  bots: WorkspaceMetadataBot[]
  quotas?: WorkspaceMetadataQuota[]
  /** Set by the receiving server: ids an earlier patch carried and this one does not. */
  retiredGroupIds?: string[]
  /** Groups the sender chose to delete on the receiver after a sync diff; removed once empty. */
  deleteGroupIds?: string[]
  /** Lowercase account handles locked for local-only use. */
  localLocks?: string[]
}

export const WORKSPACE_METADATA_CHANNEL = 'botark:workspace:metadata'

/**
 * How long a quota reading pushed from the desktop stands in for a VPS read.
 * The desktop samples every 5 minutes, so this tolerates two missed pushes
 * before the VPS falls back to asking the provider itself.
 */
export const MIRRORED_QUOTA_FRESH_MS = 15 * 60_000

/** Groups a remote BotArk creates by itself to hold imported accounts until a patch places them. */
export const SYNC_STAGING_GROUPS = {
  harkImport: 'Hark 远程同步',
  accountLog: '同步',
  museImport: 'muse'
} as const

const STAGING_NAMES = new Set<string>(Object.values(SYNC_STAGING_GROUPS).map((name) => name.toLowerCase()))

/**
 * Ids a full patch removes: empty, absent from the patch, and known to come
 * from sync (a staging group, or one an earlier patch carried). A group made
 * by hand on the receiver matches neither and is kept.
 */
export function syncedGroupsToPrune(
  groups: ReadonlyArray<{ id: string; name: string; parentId?: string }>,
  occupied: ReadonlySet<string>,
  payload: { groups?: ReadonlyArray<{ id?: unknown }>; retiredGroupIds?: unknown; deleteGroupIds?: unknown }
): Set<string> {
  // The VPS HX-AIOA tree (roots, synthetic groups and every real group nested
  // under them) is never pruned by the desktop's sync layer.
  const aioa = aioaProtectedGroupIds(groups)
  const sent = new Set<string>()
  for (const group of payload.groups ?? []) if (typeof group?.id === 'string') sent.add(group.id.trim())
  const out = new Set<string>()
  if (sent.size === 0) return out
  // Only explicit deletes and empty staging groups are pruned. `retiredGroupIds`
  // is a bookkeeping list from earlier pushes: an old group that is simply
  // absent from one payload may still be a real user group (mmee) and must
  // not disappear just because it went empty for a moment.
  const deletes = new Set(Array.isArray(payload.deleteGroupIds) ? payload.deleteGroupIds : [])
  for (const group of groups) {
    if (sent.has(group.id) || occupied.has(group.id) || aioa.has(group.id)) continue
    if (deletes.has(group.id) || STAGING_NAMES.has(group.name.trim().toLowerCase())) out.add(group.id)
  }
  return out
}

function groupIdsOf(doc: unknown, key: 'groups' | 'retiredGroupIds'): string[] {
  const value = doc && typeof doc === 'object' ? (doc as Record<string, unknown>)[key] : undefined
  if (!Array.isArray(value)) return []
  return value.flatMap((item: unknown) => {
    const id = key === 'groups' && item && typeof item === 'object' ? (item as { id?: unknown }).id : item
    return typeof id === 'string' && id.trim() ? [id.trim()] : []
  })
}

/** Ids an earlier saved patch carried that the next one drops, accumulated across pushes. */
export function retiredGroupIds(previous: unknown, next: unknown): string[] {
  const ids = new Set([...groupIdsOf(previous, 'retiredGroupIds'), ...groupIdsOf(previous, 'groups')])
  for (const id of groupIdsOf(next, 'groups')) ids.delete(id)
  // Never retire the VPS AIOA tree nor any real group nested under its roots.
  const keep = aioaIdsOfDoc(previous)
  return [...ids].filter((id) => !keep.has(id))
}

function groupsOfDoc(doc: unknown): Array<{ id: string; name: string; parentId?: string }> {
  const root = doc && typeof doc === 'object' ? (doc as Record<string, unknown>) : {}
  const rows = Array.isArray(root['groups']) ? (root['groups'] as Array<Record<string, unknown>>) : []
  return rows.flatMap((row) => {
    if (!row || typeof row !== 'object') return []
    const id = typeof row['id'] === 'string' ? row['id'].trim() : ''
    if (!id) return []
    const name = typeof row['name'] === 'string' ? row['name'] : ''
    const parentId = typeof row['parentId'] === 'string' && row['parentId'].trim() ? row['parentId'].trim() : undefined
    return [{ id, name, ...(parentId ? { parentId } : {}) }]
  })
}

function aioaIdsOfDoc(doc: unknown): Set<string> {
  return aioaProtectedGroupIds(groupsOfDoc(doc))
}

/**
 * Remove the VPS-owned HX-AIOA tree from a metadata patch before it is
 * stored or applied: an older desktop (v1.13.7) must not re-create it here,
 * rename it, prune it or assign a bot back into it.
 */
export function stripAioaFromPayload<T extends Record<string, unknown>>(payload: T): T {
  const rawGroups = Array.isArray(payload['groups'])
    ? (payload['groups'] as Array<Record<string, unknown>>)
    : []
  // The desktop's 本地使用中 marker subtree is explicit (localUsage: true on its
  // rows). Keep it intact (including its parentId chain to g_root_local, which
  // is NOT sent in the payload — VPS already holds g_root_local on its side).
  const explicitLocalUsage = new Set<string>()
  for (const group of rawGroups) {
    if (group && typeof group === 'object' && group['localUsage'] === true && typeof group['id'] === 'string' && group['id'].trim()) {
      explicitLocalUsage.add(group['id'].trim())
    }
  }
  const markerIds = new Set<string>()
  if (explicitLocalUsage.size > 0) {
    const byId = new Map<string, Record<string, unknown>>()
    for (const g of rawGroups) {
      if (g && typeof g === 'object' && typeof g['id'] === 'string') byId.set(g['id'] as string, g)
    }
    for (const id of explicitLocalUsage) {
      let at: string | undefined = id
      const seen = new Set<string>()
      while (at && !seen.has(at)) {
        seen.add(at)
        if (at !== 'g_root_local' && at !== 'g_root_aioa' && at !== 'g_root_idle') markerIds.add(at)
        const parentVal: unknown = byId.get(at)?.['parentId']
        at = typeof parentVal === 'string' && parentVal.trim() ? parentVal.trim() : undefined
      }
    }
    let grew = true
    while (grew) {
      grew = false
      for (const g of rawGroups) {
        if (!g || typeof g !== 'object') continue
        const id = typeof g['id'] === 'string' ? g['id'] : ''
        const parent = typeof g['parentId'] === 'string' ? g['parentId'] : ''
        if (id && parent && markerIds.has(parent) && id !== 'g_root_local' && id !== 'g_root_aioa' && id !== 'g_root_idle') {
          if (!markerIds.has(id)) grew = true
          markerIds.add(id)
        }
      }
    }
  }

  // For ownership detection, exclude our marker rows (and substitute a virtual
  // root parent only for top-level marker platform rows whose parent is g_root_local).
  const ownedAll = aioaOwnedGroupIds(
    rawGroups.flatMap((group) => {
      if (!group || typeof group !== 'object') return []
      const id = typeof group['id'] === 'string' ? group['id'].trim() : ''
      if (!id || markerIds.has(id)) return []
      const name = typeof group['name'] === 'string' ? group['name'] : ''
      const parentId =
        typeof group['parentId'] === 'string' && group['parentId'].trim() ? group['parentId'].trim() : undefined
      return [{ id, name, ...(parentId ? { parentId } : {}) }]
    })
  )
  if (ownedAll.size === 0) return payload
  const keepRootLocal = explicitLocalUsage.size > 0
  const groups = rawGroups.flatMap((group) => {
    if (!group || typeof group !== 'object') return []
    const id = typeof group['id'] === 'string' ? group['id'].trim() : ''
    if (!id || (ownedAll.has(id) && !(keepRootLocal && id === 'g_root_local'))) return []
    const next = { ...group }
    if (markerIds.has(id)) return [next]
    if (typeof next['parentId'] === 'string' && ownedAll.has(next['parentId'].trim())) {
      delete next['parentId']
    }
    return [next]
  })
  const bots = Array.isArray(payload['bots'])
    ? (payload['bots'] as Array<Record<string, unknown>>).filter((bot) => {
        if (!bot || typeof bot !== 'object') return false
        const groupId = typeof bot['groupId'] === 'string' ? bot['groupId'].trim() : ''
        return !groupId || !ownedAll.has(groupId)
      })
    : []
  const filterIds = (value: unknown): unknown =>
    Array.isArray(value) ? value.filter((id) => !(typeof id === 'string' && (ownedAll.has(id) || (isAioaOwnedGroupId(id) && !markerIds.has(id))))) : value
  return {
    ...payload,
    groups,
    bots,
    ...(Array.isArray(payload['retiredGroupIds']) ? { retiredGroupIds: filterIds(payload['retiredGroupIds']) } : {}),
    ...(Array.isArray(payload['deleteGroupIds']) ? { deleteGroupIds: filterIds(payload['deleteGroupIds']) } : {})
  }
}

/** The newest fresh reading per account and metric, keyed by the account's handle. */
export function quotasToMirror(
  samples: readonly QuotaSample[],
  handleByAccount: ReadonlyMap<string, string>,
  now: number
): WorkspaceMetadataQuota[] {
  const latest = new Map<string, QuotaSample>()
  for (const sample of samples) {
    if (sample.source === 'mirror' || now - sample.capturedAt > MIRRORED_QUOTA_FRESH_MS) continue
    if (!handleByAccount.has(sample.accountId)) continue
    const key = sample.accountId + '\u0000' + sample.metricKey
    const previous = latest.get(key)
    if (!previous || sample.capturedAt > previous.capturedAt) latest.set(key, sample)
  }
  const byHandle = new Map<string, MirroredQuotaReading[]>()
  for (const { accountId, accountName: _name, source: _source, ...reading } of latest.values()) {
    const handle = handleByAccount.get(accountId)!
    byHandle.set(handle, [...(byHandle.get(handle) ?? []), reading])
  }
  return [...byHandle].map(([matchHandle, readings]) => ({ matchHandle, samples: readings }))
}

/** Turn pushed readings into this instance's samples, for accounts it holds under the same handle. */
export function mirroredQuotaSamples(
  quotas: unknown,
  accountByHandle: ReadonlyMap<string, { id: string; name: string }>
): QuotaSample[] {
  if (!Array.isArray(quotas)) return []
  const out: QuotaSample[] = []
  for (const row of quotas as Array<Partial<WorkspaceMetadataQuota>>) {
    const handle = typeof row?.matchHandle === 'string' ? row.matchHandle.trim().toLowerCase() : ''
    const account = accountByHandle.get(handle)
    if (!account || !Array.isArray(row.samples)) continue
    for (const reading of row.samples) {
      if (!reading || typeof reading !== 'object') continue
      out.push({ ...reading, accountId: account.id, accountName: account.name, source: 'mirror' })
    }
  }
  return out
}

export interface WorkspaceMetadataBridge {
  onApply: (listener: (payload: WorkspaceMetadataPayload) => void) => () => void
}
