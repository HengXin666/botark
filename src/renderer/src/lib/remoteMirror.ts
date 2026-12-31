/**
 * Push the local workspace shape (group names, bot names, assignments) to the
 * BotArk VPS, then refresh the local sidebar from the Hark gateway pool.
 */
import { getBridge } from '@/lib/bridge'
import { useBotStore } from '@/store/botStore'
import type { HarkMetadataResult, HarkMirrorCounts } from '@shared/ipc'
import type { QuotaSample } from '@shared/quotaUsage'
import { quotasToMirror, type WorkspaceMetadataQuota } from '@shared/workspaceMetadata'
import { isAioaOwnedGroupId } from '@shared/workspaceAioa'
import { loadVpsAioaHandles, saveVpsAioaHandles, usageHandleOf } from '@shared/usageCategories'
import { handleOfBot } from '@shared/fleetDiff'
import { looksLikeStrippedWorkspace } from '@shared/groupRecovery'
import {
  LOCAL_USAGE_ROOT_ID,
  buildLocalUsageProjection,
  type LocalUsageBot
} from '@shared/localUsageMarker'
import { effectiveLockedAccountIds } from '@shared/localLock'
import {
  autoChoices,
  baseFromView,
  planSync,
  resolveSync,
  stripAioaFromSyncBase,
  type SyncBase,
  type SyncItem,
  type SyncPlan,
  type SyncView,
  type SyncState,
  syncUnchanged
} from '@shared/vpsSyncDiff'
import { withoutRecording } from '@/services/accountOpsRecorder'
import { loadQuotaSamples, subscribeQuotaSamples } from '@/lib/quotaUsageHistory'

const SETTINGS_KEY = 'botark-remote-mirror-v1'
const META_SIGNATURE_KEY = 'botark-remote-meta-signature-v1'
const SYNC_BASE_KEY = 'botark-vps-sync-base-v1'
const SYNC_PENDING_KEY = 'botark-vps-sync-pending-v1'
/** Per VPS url: groupsRev and local tree signature at the last finished sync, for the cheap skip. */
const SYNC_STATE_KEY = 'botark-vps-sync-state-v1'

export interface RemoteMirrorSettings {
  url: string
  token: string
}

function harkRows(): Array<{ accountId: string; email: string; name: string; groupId: string }> {
  const state = useBotStore.getState()
  const rows: Array<{ accountId: string; email: string; name: string; groupId: string }> = []
  for (const bot of state.bots) {
    const first = bot.activeAccountId || bot.accountIds[0] || ''
    const account = state.accounts[first]
    if (!account || account.platformId !== 'hark') continue
    const email = (account.handle || account.displayName || '').trim().toLowerCase()
    if (!email) continue
    rows.push({ accountId: account.id, email, name: bot.name, groupId: bot.groupId })
  }
  return rows
}

function localRows(): Array<{ email: string; name: string; groupId: string }> {
  return harkRows().map(({ email, name, groupId }) => ({ email, name, groupId }))
}

/** Group-sync rows for every platform whose bot maps to an account handle (Hark + Muse, etc.). */
function allSyncBotRows(): Array<{ email: string; name: string; groupId: string }> {
  const state = useBotStore.getState()
  const out: Array<{ email: string; name: string; groupId: string }> = []
  const seen = new Set<string>()
  for (const bot of state.bots) {
    const first = bot.activeAccountId || bot.accountIds[0] || ''
    const account = state.accounts[first]
    if (!account) continue
    const email = (account.handle || account.displayName || '').trim().toLowerCase()
    if (!email || seen.has(email)) continue
    seen.add(email)
    out.push({ email, name: bot.name, groupId: bot.groupId })
  }
  return out
}

/** Fresh quota readings of the mirrored Hark accounts; built only when a push goes out. */
function localQuotas(): WorkspaceMetadataQuota[] {
  const handles = new Map(harkRows().map((row) => [row.accountId, row.email]))
  return quotasToMirror(loadQuotaSamples(), handles, Date.now())
}

function newestCapture(samples: QuotaSample[]): number {
  return samples.reduce((max, sample) => Math.max(max, sample.capturedAt), 0)
}

let quotaStamp: number | null = null

/**
 * Newest quota capture time, kept current by the history's change event so
 * the signature check that runs on every store change never parses history.
 */
function latestQuotaCapture(): number {
  if (quotaStamp === null) {
    quotaStamp = newestCapture(loadQuotaSamples())
    subscribeQuotaSamples((samples) => {
      quotaStamp = newestCapture(samples)
    })
  }
  return quotaStamp
}

export function loadMirrorSettings(): RemoteMirrorSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (!raw) return { url: '', token: '' }
    const parsed = JSON.parse(raw) as Partial<RemoteMirrorSettings>
    return {
      url: typeof parsed.url === 'string' ? parsed.url : '',
      token: typeof parsed.token === 'string' ? parsed.token : ''
    }
  } catch {
    return { url: '', token: '' }
  }
}

export function saveMirrorSettings(next: RemoteMirrorSettings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(next))
}

/** Saved target, or the one pre-provisioned on disk by the main process (saved for next time). */
export async function ensureMirrorSettings(): Promise<RemoteMirrorSettings> {
  const saved = loadMirrorSettings()
  if (saved.url && saved.token) return saved
  const bridge = getBridge()?.hark
  if (!bridge?.mirrorSettings) return saved
  try {
    const preloaded = await bridge.mirrorSettings()
    if (preloaded.url && preloaded.token) saveMirrorSettings(preloaded)
    return preloaded
  } catch {
    return saved
  }
}

/** Groups as sent to the VPS: sidebar order, parent explicit (null for top level) so the VPS can clear it. */
function treeGroups(): Array<{ id: string; name: string; parentId: string | null }> {
  // The VPS keeps its own HX-AIOA usage tree; never send, rename or delete it.
  const groups = useBotStore.getState().groups.filter((group) => !isAioaOwnedGroupId(group.id))
  const ids = new Set(groups.map((group) => group.id))
  return groups.map((group) => ({
    id: group.id,
    name: group.name,
    parentId: group.parentId && ids.has(group.parentId) ? group.parentId : null
  }))
}

/**
 * Import missing sessions on the VPS, then push the metadata through the
 * sync diff: local-only changes go out, the rest waits as pending.
 */
export async function mirrorWorkspaceToVps(
  onProgress?: (text: string) => void
): Promise<{
  accounts: number
  imported: number
  failed: number
  groups: number
  bots: number
  counts: HarkMirrorCounts | null
}> {
  const bridge = getBridge()?.hark
  if (!bridge?.mirrorWorkspace) throw new Error('仅桌面版可用')
  const settings = loadMirrorSettings()
  if (!settings.url || !settings.token) throw new Error('先填写 VPS 地址与 API Key')
  const bots = localRows()
  if (bots.length === 0) throw new Error('本地没有 Hark bot 可同步')
  const groups = treeGroups()
  onProgress?.(`正在同步 ${bots.length} 个 Hark bot 到 VPS...`)
  const imported = await bridge.mirrorWorkspace({ url: settings.url, token: settings.token, groups, bots, metadata: false })
  const pushed = await autoSyncToVps()
  return { ...imported, groups: pushed.groups, bots: pushed.bots, counts: pushed.counts }
}

function metadataRequest(): {
  groups: Array<{ id: string; name: string; parentId?: string | null }>
  bots: Array<{ email: string; name: string; groupId: string }>
} {
  return { groups: treeGroups(), bots: localRows() }
}

/** Older desktops (v1.13.7) wrote the HX-AIOA tree into the sync base; drop only those keys. */
function pruneAioaSyncBase(): void {
  const bases = readBases()
  let changed = false
  const next: Record<string, SyncBase> = {}
  for (const [url, base] of Object.entries(bases)) {
    const clean = stripAioaFromSyncBase(base)
    if (clean && JSON.stringify(clean) !== JSON.stringify(base)) changed = true
    if (clean) next[url] = clean
  }
  if (changed) localStorage.setItem(SYNC_BASE_KEY, JSON.stringify(next))
  for (const key of [META_SIGNATURE_KEY, SYNC_STATE_KEY, SYNC_PENDING_KEY]) {
    if (localStorage.getItem(key) !== null) localStorage.removeItem(key)
  }
}

export function cleanupLegacyAioaSyncState(): void {
  try {
    if (localStorage.getItem(SYNC_BASE_KEY) !== null) pruneAioaSyncBase()
  } catch {
    /* storage unavailable */
  }
}

/** What the VPS should hold: target plus groups, names, assignments and quota freshness, never tokens. */
export function metadataSignature(): string {
  return JSON.stringify([loadMirrorSettings().url.trim(), metadataRequest(), latestQuotaCapture()])
}

export function lastPushedSignature(): string {
  try {
    return localStorage.getItem(META_SIGNATURE_KEY) ?? ''
  } catch {
    return ''
  }
}

export function metadataSyncReady(): boolean {
  const settings = loadMirrorSettings()
  return Boolean(getBridge()?.hark?.mirrorMetadata && settings.url && settings.token && localRows().length)
}

function readBases(): Record<string, SyncBase> {
  try {
    const parsed = JSON.parse(localStorage.getItem(SYNC_BASE_KEY) ?? '{}') as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, SyncBase>) : {}
  } catch {
    return {}
  }
}

/**
 * What both sides agreed on at the last sync with this VPS. Before bases
 * existed every push made the VPS equal the pushed payload, so the last
 * pushed signature stands in for the first base.
 */
function loadSyncBase(url: string): SyncBase | null {
  const saved = readBases()[url]
  if (saved) return saved
  try {
    const [pushedUrl, request] = JSON.parse(lastPushedSignature()) as [string, ReturnType<typeof metadataRequest>]
    if (pushedUrl !== url || !Array.isArray(request?.groups) || !Array.isArray(request?.bots)) return null
    return baseFromView({
      groups: request.groups.map((group) => ({
        id: group.id,
        name: group.name,
        ...(group.parentId ? { parentId: group.parentId } : {})
      })),
      bots: request.bots.map((bot) => ({ handle: bot.email, name: bot.name, groupId: bot.groupId }))
    })
  } catch {
    return null
  }
}

function saveSyncBase(url: string, base: SyncBase): void {
  localStorage.setItem(SYNC_BASE_KEY, JSON.stringify({ ...readBases(), [url]: base }))
}

function localView(): SyncView {
  const groups = treeGroups().map(({ id, name, parentId }) => ({ id, name, ...(parentId ? { parentId } : {}) }))
  return { groups, bots: allSyncBotRows().map((row) => ({ handle: row.email, name: row.name, groupId: row.groupId })) }
}

function readSyncStates(): Record<string, SyncState> {
  try {
    const parsed = JSON.parse(localStorage.getItem(SYNC_STATE_KEY) ?? '{}') as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, SyncState>) : {}
  } catch {
    return {}
  }
}

/** What the cheap skip compares: the target and the local groups, names and assignments (no quotas). */
export function treeSignature(): string {
  return JSON.stringify([loadMirrorSettings().url.trim(), localView()])
}

function saveSyncState(url: string, rev: number | null): void {
  const next = { ...readSyncStates(), [url]: { rev, signature: treeSignature(), at: Date.now() } }
  localStorage.setItem(SYNC_STATE_KEY, JSON.stringify(next))
}


/** Read the VPS workspace and diff it against the desktop and the last agreed base. */
export async function planVpsSync(): Promise<SyncPlan> {
  const bridge = getBridge()?.hark
  if (!bridge?.mirrorMetadata || !bridge.mirrorPull) throw new Error('仅桌面版可用')
  const settings = loadMirrorSettings()
  if (!settings.url || !settings.token) throw new Error('先填写 VPS 地址与 API Key')
  if (harkRows().length === 0) throw new Error('本地没有 Hark bot 可同步')
  const remote = await bridge.mirrorPull(settings)
  const remoteView: SyncView = {
    groups: remote.groups,
    bots: remote.bots.map((bot) => ({ ...bot, handle: bot.handle.trim().toLowerCase() }))
  }
  // Remember only handles that live in the VPS AIOA-dispatch root subtree
  // (g_root_aioa, e.g. AIOA使用中/待命) as "VPS only". Real user groups are also
  // nested under usage roots in HX-AIOA, so using aioaProtectedGroupIds here
  // wrongly labelled every bot (619/619) as VPS-only and emptied "In use locally".
  try {
    const aioaOnlyIds = subtreeIdsUnder(remoteView.groups, AIOA_USAGE_ROOT_ID)
    saveVpsAioaHandles(
      remoteView.bots
        .filter((bot) => aioaOnlyIds.has(bot.groupId))
        .map((bot) => bot.handle)
    )
  } catch {
    /* storage unavailable */
  }
  const markerGroupIds = subtreeIdsUnder(remoteView.groups, LOCAL_USAGE_ROOT_ID)
  // Bots inside the VPS 本地使用中 marker subtree have their VPS groupId owned by
  // the marker push; strip them from the remote diff view so sync neither pulls
  // them nor complains that local groups differ.
  const aioaOnlyIds = subtreeIdsUnder(remoteView.groups, AIOA_USAGE_ROOT_ID)
  const excludedRemoteGroups = new Set([...markerGroupIds, ...aioaOnlyIds])
  const diffView: SyncView = {
    groups: remoteView.groups,
    bots: remoteView.bots.filter((bot) => !excludedRemoteGroups.has(bot.groupId))
  }
  const localFiltered: SyncView = {
    ...localView(),
    bots: localView().bots.filter((bot) => {
      const state = useBotStore.getState()
      const botRow = state.bots.find(
        (b) => ((state.accounts[b.activeAccountId || b.accountIds[0] || '']?.handle || state.accounts[b.activeAccountId || b.accountIds[0] || '']?.displayName || '').trim().toLowerCase()) === bot.handle
      )
      return !botRow || !excludedRemoteGroups.has(botRow.groupId)
    })
  }
  const plan = planSync(localFiltered, diffView, loadSyncBase(settings.url.trim()))
  if (typeof remote.groupsRev === 'number') plan.remoteRev = remote.groupsRev
  return plan
}

/** Bring the "use VPS" picks into the desktop store: names, groups, assignments and order. */
function applyLocalView(view: SyncView): void {
  const state = useBotStore.getState()
  const groups = view.groups.map((group) => {
    const { parentId: _old, ...existing } = state.groups.find((row) => row.id === group.id) ?? { id: group.id, name: group.name }
    return { ...existing, id: group.id, name: group.name, ...(group.parentId ? { parentId: group.parentId } : {}) }
  })
  if (groups.length === 0) return
  const byHandle = new Map(view.bots.map((bot) => [bot.handle, bot]))
  const bots = state.bots.map((bot) => {
    const account = state.accounts[bot.activeAccountId || bot.accountIds[0] || '']
    const handle = account
      ? (account.handle || account.displayName || '').trim().toLowerCase()
      : handleOfBot(bot, state.accounts)
    const pick = handle ? byHandle.get(handle) : undefined
    // A bot whose group is not part of the synced view (for example one that
    // sits in a VPS AIOA group) keeps its group: never drop it into groups[0].
    return pick ? { ...bot, name: pick.name, groupId: pick.groupId } : bot
  })
  withoutRecording(() => useBotStore.setState({ groups, bots }))
}

const AIOA_USAGE_ROOT_ID = 'g_root_aioa'

function subtreeIdsUnder(groups: ReadonlyArray<{ id: string; parentId?: string }>, rootId: string): Set<string> {
  const ids = new Set<string>([rootId])
  for (let grew = true; grew; ) {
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

/** Compute what the VPS 本地使用中 marker subtree should look like right now. */
export function computeLocalUsageMarkerForVps(
  remoteGroups: ReadonlyArray<{ id: string; name: string; parentId?: string }>,
  remoteBots: ReadonlyArray<{ handle: string; name: string; groupId: string }> = []
) {
  const state = useBotStore.getState()
  const lockedIds = effectiveLockedAccountIds(state.remoteLock, state.groups, state.bots)
  // Bots already dispatched by AIOA on the VPS (inside g_root_aioa) stay AIOA's.
  const remoteAioaIds = subtreeIdsUnder(remoteGroups, AIOA_USAGE_ROOT_ID)
  const aioaHandles = new Set(remoteBots.filter((b) => remoteAioaIds.has(b.groupId)).map((b) => b.handle.trim().toLowerCase()))
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000
  const rows: LocalUsageBot[] = []
  for (const bot of state.bots) {
    const handle = usageHandleOf(bot, state.accounts)
    if (!handle) continue
    const accountId = bot.activeAccountId || bot.accountIds?.[0] || ''
    const platform = state.accounts[accountId]?.platformId || bot.platformId || 'hark'
    const locked = lockedIds.has(accountId)
    // Recently messaged or currently open on this desktop = in use locally right now.
    const msgs = state.messages[bot.id] ?? []
    const lastMsgAt = msgs.length ? (msgs[msgs.length - 1]?.createdAt ?? 0) : 0
    const activeNow = bot.id === state.selectedBotId || lastMsgAt >= dayAgo
    rows.push({
      handle,
      platform,
      local: activeNow && !aioaHandles.has(handle),
      aioa: aioaHandles.has(handle),
      locked
    })
  }
  return buildLocalUsageProjection(rows, remoteGroups)
}

export function localUsageMarkerSignature(marker: ReturnType<typeof computeLocalUsageMarkerForVps>): string {
  return JSON.stringify([marker.groups, marker.botGroupByHandle, marker.lockedHandles])
}

/**
 * Push the desktop-owned 本地使用中 marker tree and the remote-dispatch lock
 * list to the VPS. Ordinary bots go to 本地使用中/<平台>/使用中 (still dispatchable
 * by AIOA); locked accounts go to 本地使用中/<平台>/本地锁定 and into localLocks,
 * which the VPS REST/WS layer and HX-AIOA both refuse to dispatch.
 */
export async function pushLocalUsageMarkerToVps(): Promise<void> {
  const bridge = getBridge()?.hark
  if (!bridge?.mirrorMetadata || !bridge.mirrorPull) return
  const settings = loadMirrorSettings()
  if (!settings.url || !settings.token) return
  const run = async (): Promise<void> => {
    const remote = await bridge.mirrorPull(settings)
    const marker = computeLocalUsageMarkerForVps(remote.groups, remote.bots)
    const signature = localUsageMarkerSignature(marker)
    const cacheKey = 'botark-local-usage-signature-v1'
    try {
      if (localStorage.getItem(cacheKey) === signature) return
    } catch { /* ignore */ }
    // Only send bots matched by handle (Hark handles map on VPS). Other platform
    // bots still appear in localLocks and localLocked flags via their handles.
    const botRows = Object.entries(marker.botGroupByHandle).map(([handle, groupId]) => ({
      email: handle,
      name: handle,
      groupId
    }))
    // Preserve existing names from the local store or VPS rows where possible.
    const localNameByHandle = new Map<string, string>()
    const st = useBotStore.getState()
    for (const b of st.bots) {
      const h = usageHandleOf(b, st.accounts)
      if (h) localNameByHandle.set(h, b.name)
    }
    for (const rb of remote.bots) {
      const h = rb.handle.trim().toLowerCase()
      if (!localNameByHandle.has(h)) localNameByHandle.set(h, rb.name)
    }
    for (const row of botRows) row.name = localNameByHandle.get(row.email) || row.name
    // Patch only bot groupIds for marker handles without renaming them: main
    // metadataPayload uses the supplied name, which we set to the VPS's own name.
    for (const row of botRows) {
      const found = remote.bots.find((rb) => rb.handle.trim().toLowerCase() === row.email)
      if (found?.name) row.name = found.name
    }
    const groups = marker.groups.map((g) => ({
      id: g.id,
      name: g.name,
      parentId: g.id === LOCAL_USAGE_ROOT_ID ? null : (g.parentId ?? null),
      ...(g.order !== undefined ? { order: g.order } : {}),
      ...(g.localUsage ? { localUsage: true } : {}),
      ...(g.localLocked ? { localLocked: true } : {})
    }))
    const res = await bridge.mirrorMetadata({
      url: settings.url,
      token: settings.token,
      groups,
      bots: botRows,
      quotas: localQuotas(),
      localLocks: marker.lockedHandles,
      replaceLocalUsage: true,
      deleteGroupIds: [],
      ...(typeof remote.groupsRev === 'number' ? { baseRev: remote.groupsRev } : {})
    })
    void res
    try { localStorage.setItem(cacheKey, signature) } catch { /* ignore */ }
  }
  try {
    await run()
  } catch (error) {
    if (isStaleRev(error)) await run()
  }
}

let usageMarkerTimer: ReturnType<typeof setTimeout> | null = null
/** Debounced push when locks or local usage change (never blocks the UI). */
export function scheduleLocalUsageMarkerPush(delayMs = 3_000): void {
  if (usageMarkerTimer) clearTimeout(usageMarkerTimer)
  usageMarkerTimer = setTimeout(() => {
    usageMarkerTimer = null
    void pushLocalUsageMarkerToVps().catch(() => undefined)
  }, delayMs)
}

/**
 * Apply the person's picks on both sides: "use VPS" changes the desktop,
 * "use local" is pushed, "skip" leaves both as they are and stays pending.
 */
export async function applyVpsSync(plan: SyncPlan, items: SyncItem[]): Promise<HarkMetadataResult> {
  const bridge = getBridge()?.hark
  if (!bridge?.mirrorMetadata) throw new Error('仅桌面版可用')
  const settings = loadMirrorSettings()
  const resolved = resolveSync(plan, items)
  if (items.some((item) => item.choice === 'remote')) applyLocalView(resolved.local)
  const shared = new Set(resolved.push.bots.map((bot) => bot.handle))
  // Bots the VPS keeps inside its HX-AIOA subtree are VPS-only: never send
  // them (or their group) back from the desktop.
  const vpsHandles = loadVpsAioaHandles()
  const aioaIds = new Set(plan.aioaParentIds)
  const bots = [
    ...resolved.push.bots.map((bot) => ({ email: bot.handle, name: bot.name, groupId: bot.groupId })),
    ...allSyncBotRows().filter(
      (row) => !shared.has(row.email) && !vpsHandles.has(row.email) && !aioaIds.has(row.groupId)
    )
  ]
  const result = await bridge.mirrorMetadata({
    url: settings.url,
    token: settings.token,
    // A group whose parent is owned by the VPS AIOA tree is sent without a
    // parentId instead of null, so a payload never flattens it.
    groups: resolved.push.groups.map((group) =>
      aioaIds.has(group.id)
        ? { id: group.id, name: group.name }
        : { id: group.id, name: group.name, parentId: group.parentId ?? null }
    ),
    bots,
    quotas: localQuotas(),
    deleteGroupIds: resolved.deleteGroupIds,
    ...(plan.remoteRev !== undefined ? { baseRev: plan.remoteRev } : {})
  })
  saveSyncBase(settings.url.trim(), resolved.base)
  localStorage.setItem(META_SIGNATURE_KEY, metadataSignature())
  saveSyncState(settings.url.trim(), result.groupsRev ?? plan.remoteRev ?? null)
  setPendingItems(items.filter((item) => item.choice === 'skip'))
  return result
}

export function isStaleRev(error: unknown): boolean {
  return String(error instanceof Error ? error.message : error).includes('stale_rev')
}

let inFlight: Promise<HarkMetadataResult> | null = null

/** One sync at a time: a trigger that fires mid-sync joins the running one. */
function exclusive(run: () => Promise<HarkMetadataResult>): Promise<HarkMetadataResult> {
  if (inFlight) return inFlight
  inFlight = run().finally(() => {
    inFlight = null
  })
  return inFlight
}

/**
 * Unattended two-way sync: push local-only changes, pull VPS-only changes,
 * leave changes both sides made for the person. When the VPS moved on
 * between the read and the write (409 stale_rev), read again and retry once.
 */
export function autoSyncToVps(): Promise<HarkMetadataResult> {
  return exclusive(async () => {
    const once = async (): Promise<HarkMetadataResult> => {
      // Never push a workspace whose group tree was just wiped and rebuilt as
      // '同步' over a healthy VPS tree. Recover local groups from VPS first.
      const state = useBotStore.getState()
      if (looksLikeStrippedWorkspace(state.groups, state.bots)) {
        try {
          const { applyRecoveredGroups, fetchRemotePlacement } = await import('@/services/accountOpsApplier')
          const remote = await fetchRemotePlacement()
          if (remote) applyRecoveredGroups(remote.raw)
        } catch {
          /* recovery best-effort; planSync still keeps remote-only items remote */
        }
      }
      const plan = await planVpsSync()
      return applyVpsSync(plan, autoChoices(plan.items))
    }
    try {
      return await once()
    } catch (error) {
      if (!isStaleRev(error)) throw error
      return once()
    }
  })
}

/**
 * Periodic / wake-up sync. Asks the VPS for its groupsRev first and skips
 * the full pull when neither side moved since the last finished sync.
 */
export async function syncWithVpsIfChanged(force = false): Promise<'skipped' | 'synced'> {
  const settings = await ensureMirrorSettings()
  if (!metadataSyncReady()) return 'skipped'
  const url = settings.url.trim()
  if (!force && !inFlight) {
    let rev: number | null = null
    try {
      rev = (await getBridge()?.hark?.mirrorRev?.(settings)) ?? null
    } catch {
      rev = null
    }
    if (syncUnchanged(readSyncStates()[url], rev, treeSignature(), Date.now())) return 'skipped'
  }
  await autoSyncToVps()
  return 'synced'
}

const pendingListeners = new Set<(items: SyncItem[]) => void>()

function setPendingItems(items: SyncItem[]): void {
  localStorage.setItem(SYNC_PENDING_KEY, JSON.stringify(items))
  for (const listener of pendingListeners) listener(items)
}

/** Items the last sync left undecided: VPS-side changes and conflicts. Kept across restarts. */
export function vpsSyncPending(): SyncItem[] {
  try {
    const items = JSON.parse(localStorage.getItem(SYNC_PENDING_KEY) ?? '[]') as unknown
    return Array.isArray(items) ? (items as SyncItem[]) : []
  } catch {
    return []
  }
}

export function subscribeVpsSyncPending(listener: (items: SyncItem[]) => void): () => void {
  pendingListeners.add(listener)
  return () => pendingListeners.delete(listener)
}
