/**
 * Per-account BotHub client egress proxy (not a Muse RPC).
 * Persist via Electron safeStorage; apply to session partition + Noise WSS agent.
 */
import { join } from "node:path"
import { app, safeStorage, session as electronSession } from "electron"
import { partitionForAccount } from "../webContentsViewManager"
import { readJsonFile, writeJsonAtomic } from "../jsonFile"
import { createMutex, planPoolAssignment, planSinglePoolSwap, releasePoolSlot } from "@shared/proxyPool"
import { isBlockedProxyHost } from "@shared/proxyBlocklist"
import type { AssignNextProxyResult, MuseProxyTestResult } from "@shared/ipc"
import { probeProxyUrl, runWithConcurrency, type ProxyProbeOptions } from "./proxyHealthCheck"
import { syncNodeMaintLiveNodes, type NodeMaintLiveNode } from './nodeMaint'
import { buildAccountProxyUrl, probeHarkProxyNode, PLATFORM_PROBE_URL, probePlatformProxyNode, probeProxyNode } from './proxyProbe'
export { buildAccountProxyUrl, probeHarkProxyNode, PLATFORM_PROBE_URL, probePlatformProxyNode, probeProxyNode } from './proxyProbe'
import { parseProxyLine } from './proxySubscription'
export { importSubscription, parseProxyLine, type SubscriptionResult } from './proxySubscription'
import { registerProxyCredentials } from './proxyCredentials'
export { registerProxyCredentials, lookupProxyCredentials, createProxyAgent } from './proxyCredentials'

/** One lock for both proxy files: every change is read-modify-write across awaits. */
const withProxyStoreLock = createMutex()

export type MuseProxyMode = "direct" | "http" | "https" | "socks5" | "socks5h"

export interface MuseProxyConfig {
  mode: MuseProxyMode
  host?: string
  port?: number
  username?: string
  password?: string
}

interface StoredEntry {
  enc: string
}

type StoreFile = Record<string, StoredEntry>

function storePath(): string {
  return join(app.getPath("userData"), "muse-account-proxy.json")
}

function readStore(): StoreFile {
  return readJsonFile<StoreFile>(storePath(), {}, (raw) => Boolean(raw) && typeof raw === "object" && !Array.isArray(raw))
}

function writeStore(store: StoreFile): void {
  writeJsonAtomic(storePath(), store)
}

const PROXY_ENDPOINT_MODES = new Set<MuseProxyMode>(["http", "https", "socks5", "socks5h"])

function normalize(cfg: MuseProxyConfig | null | undefined): MuseProxyConfig {
  if (!cfg || cfg.mode === "direct") return { mode: "direct" }
  if (!PROXY_ENDPOINT_MODES.has(cfg.mode)) throw new Error("Unsupported proxy mode")
  const host = (cfg.host || "").trim()
  const port = Number(cfg.port)
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Proxy host and port (1–65535) are required")
  }
  return {
    mode: cfg.mode,
    host,
    port,
    username: cfg.username?.trim() || undefined,
    password: cfg.password || undefined
  }
}

/** Public view never returns the password; only whether one is stored. */
export type MuseProxyView = {
  mode: MuseProxyMode
  host?: string
  port?: number
  username?: string
  hasPassword: boolean
}

/** A proxy is configured but cannot be read (keychain/safeStorage). Never go direct silently. */
export class ProxyConfigUnreadableError extends Error {
  constructor(detail?: string) {
    super(`代理配置无法读取（系统钥匙串/加密不可用${detail ? `：${detail}` : ""}），已阻止直连；请重新保存该账号的代理`)
    this.name = "ProxyConfigUnreadableError"
  }
}

/** Unreachable proxy used to block a partition whose real proxy cannot be read. */
const BLOCKING_PROXY_RULE = "http://127.0.0.1:9"

const FORBID_DIRECT_FALLBACK_PROXY = "socks5://127.0.0.1:18800"
export interface ForbidDirectState { forbidDirect: boolean }
export function readForbidDirectEnabled(): boolean {
  try {
    const raw = readJsonFile<{ forbidDirect?: boolean }>(join(app.getPath("userData"), "forbid-direct.json"), { forbidDirect: true }, (v): v is { forbidDirect?: boolean } => typeof v === "object" && v !== null)
    return raw?.forbidDirect !== false
  } catch { return true }
}
function writeForbidDirectEnabled(enabled: boolean): void {
  writeJsonAtomic(join(app.getPath("userData"), "forbid-direct.json"), { forbidDirect: enabled })
}
let forbidDirectCache: boolean | undefined
export function isForbidDirectEnabled(): boolean {
  if (forbidDirectCache === undefined) forbidDirectCache = readForbidDirectEnabled()
  return forbidDirectCache
}

/**
 * Hark polling calls loadProxyConfig/applyProxyToPartition on every request.
 * Without a cache that is a synchronous JSON read plus a keychain decrypt per
 * request; with 80 accounts it is the main-process bottleneck. The cache is
 * invalidated by this module's own save/clear paths.
 */
const proxyConfigCache = new Map<string, MuseProxyConfig>()

function cacheProxyConfig(accountId: string, cfg: MuseProxyConfig): MuseProxyConfig {
  const copy = { ...cfg }
  proxyConfigCache.set(accountId, copy)
  return { ...copy }
}

export async function loadProxyConfig(accountId: string): Promise<MuseProxyConfig> {
  const cached = proxyConfigCache.get(accountId)
  if (cached) return { ...cached }
  const entry = readStore()[accountId]
  if (!entry?.enc) {
    if (isForbidDirectEnabled()) return cacheProxyConfig(accountId, { mode: "socks5", host: "127.0.0.1", port: 18800 })
    return cacheProxyConfig(accountId, { mode: "direct" })
  }
  let available = false
  try {
    available = await safeStorage.isAsyncEncryptionAvailable()
  } catch {
    available = false
  }
  if (!available) throw new ProxyConfigUnreadableError()
  try {
    const decrypted = await safeStorage.decryptStringAsync(Buffer.from(entry.enc, "base64"))
    return cacheProxyConfig(accountId, normalize(JSON.parse(decrypted.result) as MuseProxyConfig))
  } catch (err) {
    throw new ProxyConfigUnreadableError(err instanceof Error ? err.message : undefined)
  }
}

export async function getProxyView(accountId: string): Promise<MuseProxyView> {
  const cfg = await loadProxyConfig(accountId)
  if (cfg.mode === "direct") return { mode: "direct", hasPassword: false }
  return {
    mode: cfg.mode,
    host: cfg.host,
    port: cfg.port,
    username: cfg.username,
    hasPassword: Boolean(cfg.password)
  }
}

export async function saveProxyConfig(accountId: string, input: MuseProxyConfig): Promise<MuseProxyView> {
  return withProxyStoreLock(() => saveProxyConfigUnlocked(accountId, input))
}

async function saveProxyConfigUnlocked(accountId: string, input: MuseProxyConfig): Promise<MuseProxyView> {
  const next = normalize(input)
  const store = readStore()
  if (next.mode === "direct") {
    if (isForbidDirectEnabled()) {
      throw new Error("禁止直连模式已开启：不能给账号设为直连（如需直连请先关闭「禁止直连」开关）")
    }
    delete store[accountId]
    writeStore(store)
    proxyConfigCache.set(accountId, { mode: "direct" })
    await applyProxyToPartition(accountId, next)
    return { mode: "direct", hasPassword: false }
  }
  // Keep previous password when UI sends empty password + has existing.
  if (!next.password) {
    const prev = await loadProxyConfig(accountId).catch(() => null)
    if (prev?.password) next.password = prev.password
  }
  const available = await safeStorage.isAsyncEncryptionAvailable()
  if (!available) {
    throw new Error("safeStorage encryption unavailable; refusing to store proxy credentials in plaintext")
  }
  const enc = await safeStorage.encryptStringAsync(JSON.stringify(next))
  store[accountId] = { enc: enc.toString("base64") }
  writeStore(store)
  proxyConfigCache.set(accountId, { ...next })
  await applyProxyToPartition(accountId, next)
  return {
    mode: next.mode,
    host: next.host,
    port: next.port,
    username: next.username,
    hasPassword: Boolean(next.password)
  }
}

export async function clearProxyConfig(accountId: string): Promise<void> {
  await withProxyStoreLock(() => {
    const store = readStore()
    delete store[accountId]
    writeStore(store)
  })
  proxyConfigCache.delete(accountId)
  await applyProxyToPartition(accountId)
}


/**
 * Resolve the per-account proxy URL string (`http://...`, `socks5://...`, `socks5h://...`)
 * for Node-side `proxyFetch` / `proxyWsAgent` callers (Grok, Dot, etc.).
 * Throws `ProxyConfigUnreadableError` if a proxy is configured on disk yet
 * `safeStorage` cannot decrypt it — never silently falls back to direct.
 */
export async function loadAccountProxyUrl(accountId: string): Promise<string | undefined> {
  const cfg = await loadProxyConfig(accountId)
  return buildAccountProxyUrl(cfg) ?? undefined
}

export async function applyProxyToPartition(accountId: string, cfg?: MuseProxyConfig): Promise<void> {
  const ses = electronSession.fromPartition(partitionForAccount(accountId))
  let c: MuseProxyConfig
  try {
    c = cfg ?? (await loadProxyConfig(accountId))
  } catch (err) {
    // Fail closed: an unreadable proxy must not turn into the real IP.
    await ses.setProxy({ proxyRules: BLOCKING_PROXY_RULE, proxyBypassRules: "" })
    throw err
  }
  if (c.mode === "direct") {
    if (isForbidDirectEnabled()) {
      await ses.setProxy({ proxyRules: FORBID_DIRECT_FALLBACK_PROXY, proxyBypassRules: "<local>" })
      return
    }
    await ses.setProxy({ mode: "system" })
    return
  }
  if (!c.host || !c.port) {
    await ses.setProxy({ proxyRules: BLOCKING_PROXY_RULE, proxyBypassRules: "" })
    return
  }
  registerProxyCredentials(c.host, c.port, c.username, c.password)
  const mode = c.mode === "socks5h" ? "socks5" : c.mode
  const hostOnly = `${mode}://${c.host}:${c.port}`
  await ses.setProxy({ proxyRules: hostOnly, proxyBypassRules: "<local>" })
}

export interface MuseProxyPoolItemView {
  id: string
  mode: Exclude<MuseProxyMode, "direct">
  host: string
  port: number
  username?: string
  hasPassword: boolean
  assignedAccountId?: string
  /** Shared load-balance endpoint: many accounts may use it at the same time. */
  shared?: boolean
}

interface StoredPoolItem {
  id: string
  enc: string
  assignedAccountId?: string
  source?: string
  shared?: boolean
}

function poolStorePath(): string {
  return join(app.getPath("userData"), "muse-proxy-pool.json")
}

function readPoolStore(): StoredPoolItem[] {
  return readJsonFile<StoredPoolItem[]>(poolStorePath(), [], Array.isArray)
}

function writePoolStore(list: StoredPoolItem[]): void {
  writeJsonAtomic(poolStorePath(), list)
}

/** Parse one proxy line (`socks5://u:p@h:p`, `http://h:p`, `h:p:u:p`, `h:p`). */
async function decryptPoolItem(item: StoredPoolItem): Promise<MuseProxyConfig | null> {
  try {
    const available = await safeStorage.isAsyncEncryptionAvailable()
    if (!available) return null
    const dec = await safeStorage.decryptStringAsync(Buffer.from(item.enc, "base64"))
    return normalize(JSON.parse(dec.result) as MuseProxyConfig)
  } catch {
    return null
  }
}

export async function listProxyPool(): Promise<MuseProxyPoolItemView[]> {
  const list = readPoolStore()
  const out: MuseProxyPoolItemView[] = []
  for (const item of list) {
    const cfg = await decryptPoolItem(item)
    if (!cfg || cfg.mode === "direct" || !cfg.host || !cfg.port) continue
    out.push({
      id: item.id,
      mode: cfg.mode,
      host: cfg.host,
      port: cfg.port,
      username: cfg.username,
      hasPassword: Boolean(cfg.password),
      assignedAccountId: item.assignedAccountId,
      ...(item.shared ? { shared: true } : {})
    })
  }
  return out
}

export async function importProxyPool(
  rawText: string,
  defaultMode: Exclude<MuseProxyMode, "direct"> = "socks5",
  source?: string,
  options?: { shared?: boolean }
): Promise<{ added: number; total: number; items: MuseProxyPoolItemView[] }> {
  const available = await safeStorage.isAsyncEncryptionAvailable()
  if (!available) {
    throw new Error("safeStorage encryption unavailable")
  }
  const added = await withProxyStoreLock(() => importIntoPoolUnlocked(rawText, defaultMode, source, options?.shared === true))
  const items = await listProxyPool()
  return { added, total: items.length, items }
}

async function importIntoPoolUnlocked(
  rawText: string,
  defaultMode: Exclude<MuseProxyMode, "direct">,
  source?: string,
  shared = false
): Promise<number> {
  const existing = readPoolStore()
  const existingConfigs = await Promise.all(existing.map(decryptPoolItem))
  const existingByKey = new Map<string, StoredPoolItem>()
  existingConfigs.forEach((config, index) => {
    if (!config || !config.host || !config.port) return
    existingByKey.set(`${config.mode}://${config.username || ""}@${config.host}:${config.port}`, existing[index])
  })
  const seenKeys = new Set(existingByKey.keys())

  let added = 0
  const newItems: StoredPoolItem[] = []
  const promotedItems: StoredPoolItem[] = []
  const promotedIds = new Set<string>()
  for (const line of rawText.split(/\r?\n/)) {
    const parsed = parseProxyLine(line, defaultMode)
    if (!parsed || parsed.mode === "direct" || !parsed.host || !parsed.port) continue
    if (isBlockedProxyHost(parsed.host)) continue
    const key = `${parsed.mode}://${parsed.username || ""}@${parsed.host}:${parsed.port}`
    const existingItem = existingByKey.get(key)
    if (existingItem && !promotedIds.has(existingItem.id)) {
      if (source) existingItem.source = source
      if (shared) existingItem.shared = true
      promotedItems.push(existingItem)
      promotedIds.add(existingItem.id)
      continue
    }
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    const enc = await safeStorage.encryptStringAsync(JSON.stringify(parsed))
    newItems.push({
      id: `px_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      enc: enc.toString("base64"),
      ...(source ? { source } : {}),
      ...(shared ? { shared: true } : {})
    })
    added += 1
  }
  // Keep new and re-synced nodes first: one assignment probes only the first 64 free slots.
  const rest = existing.filter((item) => !promotedIds.has(item.id) && !(source && item.source === source))
  writePoolStore([...newItems, ...promotedItems, ...rest])
  return added
}

export async function removeProxyPoolItem(id: string): Promise<MuseProxyPoolItemView[]> {
  await withProxyStoreLock(() => writePoolStore(readPoolStore().filter((x) => x.id !== id)))
  return listProxyPool()
}

export async function clearProxyPool(): Promise<MuseProxyPoolItemView[]> {
  await withProxyStoreLock(() => writePoolStore([]))
  return []
}

/**
 * Match 1 proxy from the pool to each accountId in `accountIds` (1-to-1).
 * Accounts that already have a pool proxy keep it; unassigned accounts get the
 * next free pool proxy (or round-robin if pool is smaller than accounts).
 */
export interface ProxyAssignProgress {
  probed: number
  live: number
  total: number
  batch: number
  removed: number
  done: boolean
}

let assignInFlight: Promise<{ assignedCount: number; items: MuseProxyPoolItemView[] }> | null = null

export async function assignProxyPoolToAccounts(
  accountIds: string[],
  onAssigned?: (accountId: string) => Promise<void>,
  keep?: (accountId: string) => boolean,
  onProgress?: (p: ProxyAssignProgress) => void
): Promise<{ assignedCount: number; items: MuseProxyPoolItemView[] }> {
  if (assignInFlight) return assignInFlight
  assignInFlight = runAssign(accountIds, onAssigned, keep, onProgress).finally(() => { assignInFlight = null })
  return assignInFlight
}

let syncInFlight: Promise<{ live: number }> | null = null

/** Public: pull live nodes from node-maint, merge into pool and report stats. */
export async function syncNodeMaintPool(onProgress?: (p: ProxyAssignProgress) => void): Promise<{ live: number }> {
  // App bootstrap and the settings card can both fire on launch; one pull is enough.
  if (syncInFlight) return syncInFlight
  syncInFlight = seedPoolFromNodeMaint(onProgress)
    .then((live) => ({ live }))
    .finally(() => { syncInFlight = null })
  return syncInFlight
}

/** One node-maint pull serves both the explicit sync and the assignment that follows it. */
let lastSeedAt = 0
let lastSeed: NodeMaintLiveNode[] = []
const SEED_CACHE_MS = 30_000

async function seedPoolFromNodeMaint(onProgress?: (p: ProxyAssignProgress) => void): Promise<number> {
  const fresh = Date.now() - lastSeedAt < SEED_CACHE_MS
  const live = fresh ? lastSeed : await syncNodeMaintLiveNodes()
  if (!fresh) {
    lastSeed = live
    lastSeedAt = Date.now()
  }
  if (live.length === 0) return 0
  // Preserve the endpoint scheme: an https node is a TLS proxy listener and must
  // not be downgraded to http:// (`MuseProxyMode` has a dedicated https mode).
  const lines = live
    .filter((n) => !isBlockedProxyHost(n.server))
    .map((n) => {
      const auth = n.username
        ? `${encodeURIComponent(n.username)}:${encodeURIComponent(n.password ?? '')}@`
        : ''
      return `${n.mode}://${auth}${n.server}:${n.port}`
    })
    .join('\n')
  await importProxyPool(lines, 'http')
  onProgress?.({ probed: live.length, live: live.length, total: live.length, batch: 1, removed: 0, done: true })
  return live.length
}

async function runAssign(
  accountIds: string[],
  onAssigned?: (accountId: string) => Promise<void>,
  keep?: (accountId: string) => boolean,
  onProgress?: (p: ProxyAssignProgress) => void
): Promise<{ assignedCount: number; items: MuseProxyPoolItemView[] }> {
  const seeded = await seedPoolFromNodeMaint(onProgress)
  const configured = await withProxyStoreLock(async () => {
    const pool = readPoolStore()
    if (pool.length === 0 || accountIds.length === 0) return [] as string[]
    void seeded
    const candidates: Array<{ slot: typeof pool[number]; cfg: NonNullable<Awaited<ReturnType<typeof decryptPoolItem>>> }> = []
    for (const slot of pool) {
      const cfg = await decryptPoolItem(slot)
      if (cfg && cfg.mode !== "direct" && cfg.host && cfg.port && !isBlockedProxyHost(cfg.host)) {
        candidates.push({ slot, cfg })
      }
    }
    candidates.sort((left, right) => Number(right.slot.source === 'ur') - Number(left.slot.source === 'ur'))
    const total = candidates.length
    const liveSlots: typeof pool = []
    const deadIds = new Set<string>()
    // Public proxy nodes routinely need 2.5-3.5s for CONNECT + TLS; an 800ms
    // probe used to mark every working node dead and wipe the whole pool.
    const deadline = Date.now() + 15_000
    const batchSize = 32
    const probeBudget = Math.min(candidates.length, Math.max(accountIds.length, 64))
    let probed = 0
    let batch = 0
    let removedCount = 0
    for (let i = 0; i < candidates.length; i += batchSize) {
      if (Date.now() >= deadline || probed >= probeBudget || liveSlots.length >= accountIds.length) break
      batch += 1
      const slice = candidates.slice(i, i + batchSize)
      const results = await Promise.all(slice.map(async ({ slot, cfg }) => {
        const probe = await probeProxyNode(cfg, cfg.mode === 'https' ? 8_000 : 4_000)
        return { slot, ok: probe.ok }
      }))
      probed += slice.length
      for (const r of results) {
        if (r.ok) liveSlots.push(r.slot)
        else { deadIds.add(r.slot.id); removedCount += 1 }
      }
      onProgress?.({ probed, live: liveSlots.length, total, batch, removed: removedCount, done: false })
    }
    if (deadIds.size > 0) {
      writePoolStore(pool.filter((s) => !deadIds.has(s.id)))
    }
    onProgress?.({ probed, live: liveSlots.length, total, batch, removed: removedCount, done: true })
    if (liveSlots.length === 0) return [] as string[]
    const plan = planPoolAssignment(liveSlots, accountIds, keep)
    const done: string[] = []
    for (const { accountId, slot } of plan.assigned) {
      const cfg = await decryptPoolItem(slot)
      if (cfg && cfg.mode !== "direct") {
        await saveProxyConfigUnlocked(accountId, cfg)
        done.push(accountId)
      }
    }
    const liveIds = new Set(liveSlots.map((s) => s.id))
    const remaining = pool.filter((s) => !deadIds.has(s.id))
    const finalPool = remaining.map((s) => {
      const assigned = plan.pool.find((p) => p.id === s.id)?.assignedAccountId
      return liveIds.has(s.id) ? { ...s, assignedAccountId: assigned } : s
    })
    writePoolStore(finalPool)
    return done
  })
  for (const accountId of configured) await onAssigned?.(accountId)
  return { assignedCount: configured.length, items: await listProxyPool() }
}

/** Give an account's pool proxy back (failed/cancelled login) and drop its config. */
export async function releaseProxyPoolAccount(accountId: string): Promise<void> {
  const held = await withProxyStoreLock(() => {
    const pool = readPoolStore()
    if (!pool.some((p) => p.assignedAccountId === accountId)) return false
    writePoolStore(releasePoolSlot(pool, accountId))
    return true
  })
  if (held) await clearProxyConfig(accountId)
}

/**
 * Remove 良心云 endpoints from the pool and from account bindings. These proxies
 * have a low concurrent-connection cap and can take the whole LAN down.
 */
export async function purgeBlockedProxyPool(): Promise<{ pool: number; accounts: number }> {
  return withProxyStoreLock(async () => {
    const pool = readPoolStore()
    const kept: StoredPoolItem[] = []
    let removed = 0
    for (const item of pool) {
      const cfg = await decryptPoolItem(item)
      if (cfg?.host && isBlockedProxyHost(cfg.host)) {
        removed += 1
      } else {
        kept.push(item)
      }
    }
    if (removed > 0) writePoolStore(kept)
    const store = readStore()
    let cleared = 0
    for (const [accountId, entry] of Object.entries(store)) {
      try {
        const cfg = JSON.parse(
          (await safeStorage.decryptStringAsync(Buffer.from(entry.enc, 'base64'))).result
        ) as MuseProxyConfig
        if (cfg.host && isBlockedProxyHost(cfg.host)) {
          delete store[accountId]
          proxyConfigCache.set(accountId, { mode: 'direct' })
          cleared += 1
        }
      } catch {
        // Unreadable entries are handled by applyAllStoredProxies' fail-closed path.
      }
    }
    if (cleared > 0) writeStore(store)
    return { pool: removed, accounts: cleared }
  })
}

/** Account id whose stored proxy belongs to the session at `storagePath`, if any. */
export function storedAccountForStoragePath(storagePath: string | null | undefined, ids: readonly string[]): string | undefined {
  if (!storagePath) return undefined
  // Chromium names the directory after the partition (lowercased, without `persist:`).
  const dir = storagePath.replace(/[\\/]+$/, "").split(/[\\/]/).pop()?.toLowerCase()
  if (!dir) return undefined
  return ids.find((id) => partitionForAccount(id).replace(/^persist:/, "").toLowerCase() === dir)
}

let lazyProxyHookInstalled = false

/**
 * Enforce every stored account proxy before that account's partition runs.
 *
 * Opening a partition costs ~1.5 MB in the browser process plus a network
 * context, LevelDB handles and a spellcheck dictionary. Opening all of them at
 * startup (hundreds of accounts, most never touched this run) cost >1 GB, so
 * partitions are now proxied the moment Electron creates them: the blocking
 * rule is set synchronously inside `session.fromPartition()` (fail closed,
 * before the caller can issue a request), then the real config is applied.
 * Every platform path also awaits applyProxyToPartition before its own
 * requests, so nothing ever goes out direct.
 */
export async function setForbidDirectEnabled(enabled: boolean, allAccountIds: readonly string[] = []): Promise<ForbidDirectState> {
  writeForbidDirectEnabled(enabled)
  forbidDirectCache = enabled
  proxyConfigCache.clear()
  const store = readStore()
  for (const id of allAccountIds) {
    if (!store[id]?.enc) {
      const ses = electronSession.fromPartition(partitionForAccount(id))
      if (enabled) {
        await ses.setProxy({ proxyRules: FORBID_DIRECT_FALLBACK_PROXY, proxyBypassRules: "<local>" }).catch(() => undefined)
      } else {
        await ses.setProxy({ mode: "system" }).catch(() => undefined)
      }
      await ses.closeAllConnections?.().catch(() => undefined)
    }
  }
  return { forbidDirect: enabled }
}

export async function applyAllStoredProxies(log: (msg: string, err: unknown) => void = console.warn): Promise<void> {
  try {
    readStore()
  } catch (err) {
    log("[proxy] proxy store unreadable at startup", err)
  }
  if (lazyProxyHookInstalled) return
  lazyProxyHookInstalled = true
  app.on("session-created", (ses) => {
    let ids: string[]
    try {
      ids = Object.keys(readStore())
    } catch (err) {
      log("[proxy] proxy store unreadable", err)
      return
    }
    const id = storedAccountForStoragePath(ses.storagePath, ids)
    if (!id) return
    ses
      .setProxy({ proxyRules: BLOCKING_PROXY_RULE, proxyBypassRules: "" })
      .catch((err: unknown) => log(`[proxy] ${id} not blocked`, err))
    // Outside the session-created emit, so fromPartition() returns this session.
    queueMicrotask(() => {
      applyProxyToPartition(id).catch((err) => log(`[proxy] ${id} not applied`, err))
    })
  })
}

/**
 * Bind ONE free, probed-live pool node to `accountId` and make it effective.
 *
 * Unlike the bulk `assignProxyPoolToAccounts` (which re-seeds node-maint and
 * recomputes every account), this is scoped to a single account: it probes only
 * the UNUSED slots, drops the ones that fail, releases the account's previous
 * slot, and saves the chosen config through the same path as `setProxy` so the
 * partition and live Noise/WSS agent switch immediately. Returns `assigned: false`
 * (with probe/removal counts) when the pool has no free working node, so the UI
 * can offer a recovery action instead of silently falling back to a direct connection.
 */
/**
 * Exits that just failed Hark (the account's old slot, Cloudflare-blocked
 * nodes) are skipped for a while, so a swap never lands back on them. The
 * shared load-balance slot is never cooled: mihomo picks another upstream per
 * connection, so it is still a fresh exit after a reconnect.
 */
const PROXY_COOLDOWN_MS = 10 * 60_000
const proxyCooldownUntil = new Map<string, number>()

function coolDownSlot(slot: StoredPoolItem | undefined): void {
  if (slot && !slot.shared) proxyCooldownUntil.set(slot.id, Date.now() + PROXY_COOLDOWN_MS)
}

function coolingDown(slot: StoredPoolItem): boolean {
  const until = proxyCooldownUntil.get(slot.id)
  if (until === undefined) return false
  if (until > Date.now()) return true
  proxyCooldownUntil.delete(slot.id)
  return false
}

/** Test helper. */
export function clearProxyCooldowns(): void {
  proxyCooldownUntil.clear()
}

/** Random order, then the user's own (ur) nodes first; sort is stable. */
function shuffledPreferUr<T extends { source?: string }>(slots: T[]): T[] {
  const out = [...slots]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j]!, out[i]!]
  }
  return out.sort((left, right) => Number(right.source === 'ur') - Number(left.source === 'ur'))
}

/** Drop the account's pooled HTTP sockets so the next request uses the new exit. */
export async function closePartitionConnections(accountId: string): Promise<void> {
  const ses = electronSession.fromPartition(partitionForAccount(accountId)) as {
    closeAllConnections?: () => Promise<void>
  }
  await ses.closeAllConnections?.()
}

/** Site-specific check of one exit: `refused` exits are cooled down, `dead` ones leave the pool. */
export type ExitCheck = (cfg: MuseProxyConfig) => Promise<'ok' | 'refused' | 'dead'>

export interface AssignOneUnusedProxyOptions {
  /** Stop handing out more exit checks once this epoch time is reached. */
  checkExitDeadlineAt?: number
  /** Same, but measured from the moment the proxy store lock is taken (so lock wait doesn't eat it). */
  checkExitBudgetMs?: number
  /** Parallel site-check fan-out (defaults to 24 when checkExit is set). */
  checkExitBatchSize?: number
}

export async function assignOneUnusedProxy(
  accountId: string,
  platformId?: string,
  reclaimAccountIds: readonly string[] = [],
  checkExit?: ExitCheck,
  options: AssignOneUnusedProxyOptions = {}
): Promise<AssignNextProxyResult> {
  return withProxyStoreLock(async () => {
    const checkExitDeadlineAt =
      options.checkExitDeadlineAt !== undefined
        ? options.checkExitDeadlineAt
        : options.checkExitBudgetMs !== undefined
          ? Date.now() + options.checkExitBudgetMs
          : undefined
    const pool = readPoolStore()
    const harkOnly = platformId === 'hark'
    // A Hark or Muse swap means the current exit failed that site: don't come back to it soon.
    if (harkOnly || platformId === 'muse') for (const slot of pool) if (slot.assignedAccountId === accountId) coolDownSlot(slot)
    // Free slots are always preferred, picked at random (not always the first)
    // and skipping exits still cooling down. The slot currently held by this
    // account is released (not re-picked) so a broken proxy is swapped.
    const freeSlots = shuffledPreferUr(pool.filter((s) => !s.assignedAccountId && !coolingDown(s)))
    const reclaimable = new Set(reclaimAccountIds)
    const reclaimSlots = shuffledPreferUr(
      pool.filter(
        (s) =>
          s.assignedAccountId &&
          s.assignedAccountId !== accountId &&
          reclaimable.has(s.assignedAccountId) &&
          !coolingDown(s)
      )
    )
    type PoolSlot = (typeof freeSlots)[number]
    const probeSlots = async (slots: PoolSlot[], deadIds: Set<string>) => {
      const urCount = slots.filter((slot) => slot.source === 'ur').length
      // Hark needs a node that can actually reach app.hark.com. Keep the search
      // bounded: if 96 nodes all fail the Hark edge, another 300 probes will
      // only make the button hang longer; the caller reports how many were blocked.
      const budget = harkOnly ? Math.min(slots.length, 96) : Math.min(slots.length, Math.max(64, urCount))
      const liveIds = new Set<string>()
      let blocked = 0
      let probed = 0
      // A site check signs in through each exit; keep the fan-out bounded but
      // wide enough to beat the caller's 20s request timeout.
      const batchSize = checkExit ? options.checkExitBatchSize ?? 24 : 32
      const probeOne = async (slot: PoolSlot) => {
        const cfg = await decryptPoolItem(slot)
        if (!cfg || cfg.mode === "direct" || !cfg.host || !cfg.port || isBlockedProxyHost(cfg.host)) {
          return { slot, ok: false, reachable: false, blocked: false }
        }
        if (checkExit) {
          const verdict = await checkExit(cfg)
          return { slot, ok: verdict === 'ok', reachable: verdict !== 'dead', blocked: verdict === 'refused' }
        }
        if (harkOnly || (platformId !== undefined && platformId !== 'hark')) {
          const probe = harkOnly ? await probeHarkProxyNode(cfg, 12_000) : await probePlatformProxyNode(cfg, 12_000)
          return { slot, ok: probe.ok, reachable: probe.reachable, blocked: !probe.ok && probe.reachable }
        }
        const probe = await probeProxyNode(cfg, cfg.mode === 'https' ? 8_000 : 4_000)
        return { slot, ok: probe.ok, reachable: probe.ok, blocked: false }
      }
      const settle = (r: Awaited<ReturnType<typeof probeOne>>): void => {
        probed += 1
        if (r.ok) liveIds.add(r.slot.id)
        else if (!r.reachable) deadIds.add(r.slot.id)
        else if (r.blocked) {
          blocked += 1
          coolDownSlot(r.slot)
        }
      }

      // Take the first usable answer instead of Promise.all'ing a whole batch:
      // a dead candidate in the batch otherwise holds every answer hostage on
      // its 8-20s lease timeout before the one good exit is even looked at.
      let next = 0
      let pending = 0
      const answered: Array<Awaited<ReturnType<typeof probeOne>>> = []
      let wake: (() => void) | undefined
      const notify = (): void => {
        const w = wake
        wake = undefined
        w?.()
      }
      const launch = (slot: PoolSlot): void => {
        pending += 1
        void probeOne(slot)
          .then((r) => {
            answered.push(r)
            notify()
          })
          .catch(() => {
            answered.push({ slot, ok: false, reachable: false, blocked: false })
            notify()
          })
          .finally(() => {
            pending -= 1
            notify()
          })
      }
      while (liveIds.size === 0 && (next < budget || pending > 0)) {
        if (checkExitDeadlineAt !== undefined && Date.now() >= checkExitDeadlineAt) break
        while (next < budget && pending < batchSize) launch(slots[next++]!)
        if (answered.length === 0) {
          if (pending === 0) break
          if (checkExitDeadlineAt !== undefined) {
            const remain = checkExitDeadlineAt - Date.now()
            if (remain <= 0) break
            await Promise.race([
              new Promise<void>((resolve) => (wake = resolve)),
              new Promise<void>((resolve) => setTimeout(resolve, remain))
            ])
          } else {
            await new Promise<void>((resolve) => (wake = resolve))
          }
        }
        while (answered.length > 0) settle(answered.shift()!)
        if (liveIds.size > 0) {
          // Let probes that already have an answer join the pick so a batch
          // with several live nodes still chooses one at random.
          await new Promise<void>((resolve) => setTimeout(resolve, 0))
          while (answered.length > 0) settle(answered.shift()!)
          break
        }
      }
      // Several nodes in the batch may work: take one at random, not pool order.
      const live = [...liveIds]
      const picked = live.length > 1 ? new Set([live[Math.floor(Math.random() * live.length)]!]) : liveIds
      return { liveIds: picked, blocked, probed }
    }

    const deadIds = new Set<string>()
    const freeResult = await probeSlots(freeSlots, deadIds)
    let liveIds = freeResult.liveIds
    let blocked = freeResult.blocked
    let probed = freeResult.probed
    // Only touch another account's slot when no free live node exists.
    if (liveIds.size === 0 && reclaimSlots.length > 0) {
      const reclaimResult = await probeSlots(reclaimSlots, new Set<string>())
      liveIds = reclaimResult.liveIds
      blocked += reclaimResult.blocked
      probed += reclaimResult.probed
    }
    const { pool: next, chosen, reclaimedFrom } = planSinglePoolSwap(
      pool,
      accountId,
      liveIds,
      deadIds,
      reclaimAccountIds
    )
    writePoolStore(next)
    if (!chosen) {
      return { assigned: false as const, probed, removed: deadIds.size, blocked }
    }
    const cfg = await decryptPoolItem(chosen)
    if (!cfg || cfg.mode === "direct" || !cfg.host || !cfg.port) {
      return { assigned: false as const, probed, removed: deadIds.size, blocked }
    }
    if (reclaimedFrom) {
      // The stale owner must not keep sending through the same exit IP.
      const store = readStore()
      delete store[reclaimedFrom]
      writeStore(store)
      proxyConfigCache.set(reclaimedFrom, { mode: 'direct' })
      await applyProxyToPartition(reclaimedFrom, { mode: 'direct' }).catch(() => undefined)
    }
    const view = await saveProxyConfigUnlocked(accountId, cfg)
    return { assigned: true as const, view, probed, removed: deadIds.size, blocked, reclaimedFrom }
  })
}

/**
 * One-time migration for bindings created before the single-port load balancer:
 * per-account configs and per-node localhost pool items carried one old
 * listener port each. Repoint them at the shared load-balance endpoint and
 * collapse the stale local pool entries into one shared pool item.
 */
export async function migrateLegacyMihomoProxySettings(
  legacyPorts: readonly number[],
  newPort: number
): Promise<{ accounts: number; pool: number }> {
  const ports = new Set(legacyPorts)
  if (ports.size === 0) return { accounts: 0, pool: 0 }
  const changedAccounts: Array<{ id: string; cfg: MuseProxyConfig }> = []
  const result = await withProxyStoreLock(async () => {
    const store = readStore()
    let accounts = 0
    for (const [id, entry] of Object.entries(store)) {
      try {
        const dec = await safeStorage.decryptStringAsync(Buffer.from(entry.enc, 'base64'))
        const cfg = JSON.parse(dec.result) as MuseProxyConfig
        if ((cfg.host === '127.0.0.1' || cfg.host === 'localhost') && cfg.port && ports.has(Number(cfg.port))) {
          const next = { ...cfg, port: newPort }
          store[id] = { enc: (await safeStorage.encryptStringAsync(JSON.stringify(next))).toString('base64') }
          proxyConfigCache.set(id, next)
          changedAccounts.push({ id, cfg: next })
          accounts += 1
        }
      } catch {
        /* unreadable entries keep the fail-closed startup path */
      }
    }
    if (accounts > 0) writeStore(store)
    const pool = readPoolStore()
    const kept: StoredPoolItem[] = []
    let poolRemoved = 0
    for (const item of pool) {
      const cfg = await decryptPoolItem(item)
      if (cfg?.host && (cfg.host === '127.0.0.1' || cfg.host === 'localhost') && cfg.port && ports.has(Number(cfg.port))) {
        poolRemoved += 1
        continue
      }
      kept.push(item)
    }
    if (poolRemoved > 0) {
      const enc = await safeStorage.encryptStringAsync(JSON.stringify({ mode: 'socks5', host: '127.0.0.1', port: newPort }))
      kept.unshift({ id: 'px_mihomo_lb', enc: enc.toString('base64'), source: 'mihomo', shared: true })
      writePoolStore(kept)
    }
    return { accounts, pool: poolRemoved }
  })
  for (const { id, cfg } of changedAccounts) await applyProxyToPartition(id, cfg).catch(() => undefined)
  return result
}

export interface ImportedProxyNode {
  mode: Exclude<MuseProxyMode, "direct">
  host: string
  port: number
  username?: string
  password?: string
}

export async function reimportProxyConfigs(
  nodes: ImportedProxyNode[],
  accountIds: string[]
): Promise<{ pool: number; accounts: number }> {
  const available = await safeStorage.isAsyncEncryptionAvailable()
  if (!available) throw new Error("safeStorage encryption unavailable")
  const pool: StoredPoolItem[] = []
  for (let i = 0; i < nodes.length; i++) {
    const enc = await safeStorage.encryptStringAsync(JSON.stringify(nodes[i]))
    pool.push({ id: `px_reimport_${i.toString(36)}_${Math.random().toString(36).slice(2, 7)}`, enc: enc.toString("base64") })
  }
  const store: StoreFile = {}
  for (let i = 0; i < accountIds.length; i++) {
    const node = nodes[i % nodes.length]
    const enc = await safeStorage.encryptStringAsync(JSON.stringify(node))
    store[accountIds[i]] = { enc: enc.toString("base64") }
  }
  await withProxyStoreLock(() => {
    writePoolStore(pool)
    writeStore(store)
    proxyConfigCache.clear()
  })
  return { pool: pool.length, accounts: Object.keys(store).length }
}

export async function getProxyPoolItemSecret(id: string): Promise<ImportedProxyNode | null> {
  const item = readPoolStore().find((x) => x.id === id)
  if (!item) return null
  const cfg = await decryptPoolItem(item)
  if (!cfg || cfg.mode === "direct" || !cfg.host || !cfg.port) return null
  return {
    mode: cfg.mode as Exclude<MuseProxyMode, "direct">,
    host: cfg.host,
    port: cfg.port,
    username: cfg.username,
    password: cfg.password
  }
}
function proxyIdentity(cfg: MuseProxyConfig): string {
  return [cfg.mode, cfg.host ?? "", cfg.port ?? "", cfg.username ?? ""].join("|")
}

/**
 * Test connectivity and latency for an account's saved proxy or an unsaved draft.
 * A draft without a password may reuse the stored password for the same proxy identity.
 */
export async function testAccountProxy(
  accountId: string,
  draft?: MuseProxyConfig,
  opts?: ProxyProbeOptions,
  platformId?: string
): Promise<MuseProxyTestResult> {
  try {
    let resolved: MuseProxyConfig
    if (draft) {
      resolved = normalize(draft)
      if (resolved.mode !== "direct" && !resolved.password) {
        const previous = await loadProxyConfig(accountId).catch(() => null)
        if (previous?.password && proxyIdentity(previous) === proxyIdentity(resolved)) {
          resolved = { ...resolved, password: previous.password }
        }
      }
    } else {
      resolved = await loadProxyConfig(accountId)
    }
    const probeOpts: ProxyProbeOptions | undefined =
      platformId === 'hark' || (platformId !== undefined && platformId !== 'hark')
        ? {
            ...opts,
            probeUrls: [platformId === 'hark' ? 'https://app.hark.com/api/auth/ok' : PLATFORM_PROBE_URL],
            timeoutMs: opts?.timeoutMs ?? 12_000
          }
        : opts
    return await probeProxyUrl(buildAccountProxyUrl(resolved) ?? undefined, probeOpts)
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      checkedAt: Date.now()
    }
  }
}

/** Test all (or selected) encrypted proxy-pool items with bounded concurrency. */
export async function testProxyPoolItems(
  ids?: readonly string[],
  opts?: ProxyProbeOptions
): Promise<Record<string, MuseProxyTestResult>> {
  const pool = readPoolStore()
  const filter = ids && ids.length > 0 ? new Set(ids) : null
  const targets = filter ? pool.filter((item) => filter.has(item.id)) : pool
  const entries = await runWithConcurrency(targets, async (slot) => {
    const config = await decryptPoolItem(slot)
    if (!config || config.mode === "direct" || !config.host || !config.port) {
      return [
        slot.id,
        {
          ok: false,
          error: "代理配置无法解密或无效（请检查系统钥匙串）",
          checkedAt: Date.now()
        } satisfies MuseProxyTestResult
      ] as const
    }
    const url = buildAccountProxyUrl(config) ?? undefined
    const [hark, platform] = await Promise.all([
      probeProxyUrl(url, { ...opts, probeUrls: ['https://app.hark.com/api/auth/ok'] }),
      probeProxyUrl(url, { ...opts, probeUrls: [PLATFORM_PROBE_URL] })
    ])
    return [slot.id, { ...platform, ok: hark.ok && platform.ok, error: hark.ok ? platform.error : hark.error }] as const
  })
  return Object.fromEntries(entries)
}
