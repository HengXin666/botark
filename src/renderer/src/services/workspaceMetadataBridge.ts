import { mirroredQuotaSamples, stripAioaFromPayload, syncedGroupsToPrune, type WorkspaceMetadataPayload } from '@shared/workspaceMetadata'
import type { QuotaSample } from '@shared/quotaUsage'
import { orderLike } from '@shared/groupOrder'
import { normalizeParents } from '@shared/groupTree'
import { getBridge } from '@/lib/bridge'
import { recordQuotaSamples } from '@/lib/quotaUsageHistory'
import { loadQuotaFetchStatus, recordQuotaFetchStatus, type QuotaFetchStatus } from '@/lib/quotaFetchStatus'
import { useBotStore } from '@/store/botStore'
import { withoutRecording } from './accountOpsRecorder'
import { reconcileWithAccountLog } from './accountOpsApplier'

export interface WorkspaceMetadataResult {
  groupsCreated: number
  groupsRenamed: number
  botsMatched: number
  botsUpdated: number
  botsUnmatched: number
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function handleOf(account: unknown): string {
  if (!account || typeof account !== 'object') return ''
  const row = account as Record<string, unknown>
  return (text(row['handle']) || text(row['displayName'])).toLowerCase()
}

/**
 * Merge a metadata-only patch into the current renderer store.
 *
 * Matching is by account handle rather than bot id because a remote BotArk may
 * import the same Hark account under a different local id (for example
 * `bot_acc_hk...` locally and `bot_acc_hark_hk...` remotely).
 */
export function applyWorkspaceMetadata(payload: WorkspaceMetadataPayload): WorkspaceMetadataResult {
  const state = useBotStore.getState()
  // A VPS patch carrying its HX-AIOA tree must not put it back into the desktop.
  const clean = stripAioaFromPayload(payload as unknown as Record<string, unknown>) as unknown as WorkspaceMetadataPayload
  const cleanRecord = clean as unknown as Record<string, unknown>
  // Browser tabs apply patches over WS, never echo desktop-only 本地使用中 marker groups into the desktop store.
  const allRows = Array.isArray(clean.groups) ? (clean.groups as unknown as Array<Record<string, unknown>>) : []
  const byId = new Map(allRows.map((g) => [String(g.id), g]))
  const markerIds = new Set<string>()
  for (const g of allRows) if (g['localUsage'] === true) markerIds.add(String(g.id))
  for (let grew = true; grew; ) {
    grew = false
    for (const g of allRows) {
      const p = g['parentId']
      if (typeof p === 'string' && markerIds.has(p) && !markerIds.has(String(g.id))) { markerIds.add(String(g.id)); grew = true }
    }
  }
  void byId
  const incomingGroups = allRows.filter((g) => !markerIds.has(String(g.id))) as unknown as typeof clean.groups
  const incomingBots = (Array.isArray(clean.bots) ? clean.bots : []).filter((b) => !markerIds.has(text(b?.groupId)))
  void cleanRecord
  const groups = state.groups.map((group) => ({ ...group }))
  const collapsedGroups = { ...state.collapsedGroups }
  let groupsCreated = 0
  let groupsRenamed = 0

  for (const incoming of incomingGroups) {
    const id = text(incoming?.id)
    const name = text(incoming?.name)
    if (!id || !name) continue
    const existing = groups.find((group) => group.id === id)
    if (existing) {
      if (existing.name !== name) {
        existing.name = name
        groupsRenamed += 1
      }
    } else {
      groups.push({ id, name })
      groupsCreated += 1
    }
    if (typeof incoming.collapsed === 'boolean') collapsedGroups[id] = incoming.collapsed
    if (typeof incoming?.order === 'number' && Number.isFinite(incoming.order)) {
      const index = groups.findIndex((group) => group.id === id)
      if (index >= 0) groups[index] = { ...groups[index]!, order: incoming.order }
    }
    // Nesting travels only when the sender knows about it; absent keeps ours.
    if (incoming && 'parentId' in incoming) {
      const index = groups.findIndex((group) => group.id === id)
      const parentId = text(incoming.parentId)
      const { parentId: _old, ...rest } = groups[index]!
      groups[index] = parentId && parentId !== id ? { ...rest, parentId } : rest
    }
  }

  const botPatches = new Map<string, { name: string; groupId: string; pinned?: boolean }>()
  for (const incoming of incomingBots) {
    const handle = text(incoming?.matchHandle).toLowerCase()
    const name = text(incoming?.name)
    const groupId = text(incoming?.groupId)
    if (!handle || !name || !groupId) continue
    if (!groups.some((group) => group.id === groupId)) continue
    botPatches.set(handle, {
      name,
      groupId,
      pinned: typeof incoming.pinned === 'boolean' ? incoming.pinned : undefined
    })
  }

  let botsMatched = 0
  let botsUpdated = 0
  const bots = state.bots.map((bot) => {
    const account = state.accounts[bot.activeAccountId] ?? state.accounts[bot.accountIds[0]]
    const handle = handleOf(account)
    const patch = handle ? botPatches.get(handle) : undefined
    if (!patch) return bot
    botsMatched += 1
    const next = { ...bot, name: patch.name, groupId: patch.groupId }
    if (patch.pinned !== undefined) next.pinned = patch.pinned
    if (next.name !== bot.name || next.groupId !== bot.groupId || next.pinned !== bot.pinned) botsUpdated += 1
    return next
  })

  // Staging groups emptied by this patch, and groups the desktop no longer
  // has, would otherwise linger as empty ghosts; hand-made groups stay.
  const prune = syncedGroupsToPrune(groups, new Set(bots.map((bot) => bot.groupId)), clean)
  const nextGroups = groups.filter((group) => !prune.has(group.id))

  useBotStore.setState({ groups: normalizeParents(orderLike(nextGroups, incomingGroups)), bots, collapsedGroups })
  recordMirroredQuota(mirroredQuotaSamples(payload.quotas, accountsByHandle(state.accounts)))
  return {
    groupsCreated,
    groupsRenamed,
    botsMatched,
    botsUpdated,
    botsUnmatched: state.bots.length - botsMatched
  }
}

function accountsByHandle(accounts: Record<string, unknown>): Map<string, { id: string; name: string }> {
  const out = new Map<string, { id: string; name: string }>()
  for (const [id, account] of Object.entries(accounts)) {
    const handle = handleOf(account)
    if (!handle || out.has(handle)) continue
    const row = account as Record<string, unknown>
    out.set(handle, { id, name: text(row['displayName']) || text(row['handle']) || id })
  }
  return out
}

/** Store pushed readings as this instance's own and mark the accounts read at that time. */
function recordMirroredQuota(samples: QuotaSample[]): void {
  if (samples.length === 0) return
  recordQuotaSamples(samples)
  const known = loadQuotaFetchStatus()
  const updates: Record<string, QuotaFetchStatus> = {}
  for (const sample of samples) {
    const at = Math.max(updates[sample.accountId]?.at ?? 0, sample.capturedAt)
    if (at > (known[sample.accountId]?.at ?? 0)) updates[sample.accountId] = { at, ok: true }
  }
  if (Object.keys(updates).length > 0) recordQuotaFetchStatus(updates)
}

/**
 * A metadata patch is a replay of names that were recorded where they were
 * typed, so it is not recorded again; the account log then has the last word
 * on names.
 */
function applySafely(detail: WorkspaceMetadataPayload): void {
  if (!detail || typeof detail !== 'object') return
  try {
    withoutRecording(() => applyWorkspaceMetadata(detail))
  } catch (error) {
    console.warn('[workspace-metadata] apply failed', error)
  }
  void reconcileWithAccountLog().catch(() => undefined)
}

/** Fetch the last metadata patch saved by the server and merge it. */
export async function applySavedWorkspaceMetadata(): Promise<void> {
  try {
    const response = await fetch('/api/web/v1/workspace-metadata', {
      credentials: 'same-origin',
      cache: 'no-store'
    })
    if (!response.ok) return
    const data = (await response.json()) as { metadata?: WorkspaceMetadataPayload | null }
    if (data.metadata) applySafely(data.metadata)
  } catch {
    /* offline / not a web runtime */
  }
}

/** Install the renderer-side listener once for the Web runtime. */
export function startWorkspaceMetadataBridge(): () => void {
  const subscribe = getBridge()?.workspaceMetadata?.onApply
  if (subscribe) {
    const unsubscribe = subscribe(applySafely)
    // A push made while this browser was closed is kept on the server; apply
    // it as soon as the authenticated page mounts.
    void applySavedWorkspaceMetadata()
    return unsubscribe
  }

  // Plain browser without the gateway bridge (Vite dev mode): allow a local
  // custom event for testing the merge logic without a server round-trip.
  const listener = (event: Event): void => applySafely((event as CustomEvent<WorkspaceMetadataPayload>).detail)
  window.addEventListener('botark:workspace-metadata', listener)
  return () => window.removeEventListener('botark:workspace-metadata', listener)
}
