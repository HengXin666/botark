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
  /** Parent group id; null or '' clears it, absent leaves it as it is. */
  parentId?: string | null
  /** Sibling sort key (HX-AIOA#906); lower first. */
  order?: number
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
  /** Groups the sender chose to delete on the receiver after a sync diff; removed once empty. */
  deleteGroupIds?: string[]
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
  payload: { groups?: ReadonlyArray<{ id?: unknown }>; retiredGroupIds?: unknown; deleteGroupIds?: unknown }
): Set<string> {
  const sent = new Set<string>()
  for (const group of payload.groups ?? []) if (typeof group?.id === 'string') sent.add(group.id.trim())
  const out = new Set<string>()
  if (sent.size === 0) return out
  const retired = new Set(Array.isArray(payload.retiredGroupIds) ? payload.retiredGroupIds : [])
  if (Array.isArray(payload.deleteGroupIds)) for (const id of payload.deleteGroupIds) retired.add(id)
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
