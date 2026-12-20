import type { QuotaSample } from './quotaUsage'

/**
 * Metadata-only workspace patch used to align a remote BotArk with the local
 * desktop workspace.  It deliberately carries no credentials or messages:
 * only sidebar groups, display names, group assignments and quota readings.
 */
export interface WorkspaceMetadataGroup {
  id: string
  name: string
  collapsed?: boolean
}

export interface WorkspaceMetadataBot {
  /** Account handle (email/username) used as the stable cross-instance key. */
  matchHandle: string
  name: string
  groupId: string
  pinned?: boolean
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
  groups: ReadonlyArray<{ id: string; name: string }>,
  occupied: ReadonlySet<string>,
  payload: { groups?: ReadonlyArray<{ id?: unknown }>; retiredGroupIds?: unknown }
): Set<string> {
  const sent = new Set<string>()
  for (const group of payload.groups ?? []) if (typeof group?.id === 'string') sent.add(group.id.trim())
  const out = new Set<string>()
  if (sent.size === 0) return out
  const retired = new Set(Array.isArray(payload.retiredGroupIds) ? payload.retiredGroupIds : [])
  for (const group of groups) {
    if (sent.has(group.id) || occupied.has(group.id)) continue
    if (retired.has(group.id) || STAGING_NAMES.has(group.name.trim().toLowerCase())) out.add(group.id)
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
  return [...ids]
}

export interface WorkspaceMetadataBridge {
  onApply: (listener: (payload: WorkspaceMetadataPayload) => void) => () => void
}
