/**
 * Hark egress self-healing.
 *
 * Hark's sync stream is long-lived; when its proxy exit dies (or gets blocked
 * by Cloudflare) the stream can flap forever on the same dead node. This
 * watchdog keeps a lightweight per-account timer for accounts that are being
 * watched live, probes the current Hark exit, and swaps to a free pool node
 * that can actually reach app.hark.com.
 *
 * Three triggers:
 *  - periodic probe (default every 90s) while the account is live/working;
 *  - two consecutive sync/status failures within a 60s window (fast path);
 *  - gateway/UI reads (messages, history, quota) via `withHarkEgressRetry`:
 *    two egress failures within 60s swap the exit, then that read is retried
 *    once. This works without a live watcher (AIOA reads quota/history of
 *    accounts nobody is watching).
 *
 * Switching is deliberately serialized per account and rate-limited; the new
 * exit is a random free pool node that reaches app.hark.com (see
 * assignOneUnusedProxy). When none exists the old proxy is kept (never falls
 * back to direct, never uses the caller's / Cloudflare's IP).
 */

import type { MuseProxyConfig } from '../proxy/accountProxy'

const CHECK_INTERVAL_MS = 90_000
const FAILURE_WINDOW_MS = 60_000
const FAILURE_THRESHOLD = 2
const RETRY_COOLDOWN_MS = 60_000
const MAX_CONCURRENT_ROTATIONS = 2

interface AutoState {
  timer?: ReturnType<typeof setInterval>
  failures: number
  firstFailureAt: number
  rotating: boolean
  lastAttemptAt: number
  /** In-flight swap; concurrent failing reads wait on it instead of starting another. */
  rotation?: Promise<boolean>
  /** Bumped on every successful swap, so a read can tell its exit changed under it. */
  switches: number
}

const states = new Map<string, AutoState>()
let rotatingCount = 0

function log(message: string, error?: unknown): void {
  if (error === undefined) console.info('[hark-proxy]', message)
  else console.warn('[hark-proxy]', message, error instanceof Error ? error.message : String(error))
}

async function harkProxyDeps(): Promise<typeof import('../proxy/accountProxy')> {
  return import('../proxy/accountProxy')
}

/** Start the per-account watchdog. Idempotent. Pass immediate=true after an auth failure. */
export function ensureHarkAutoProxy(accountId: string, immediate = false): void {
  const id = accountId.trim()
  if (!id) return
  const state = stateFor(id)
  if (!state.timer) {
    state.timer = setInterval(() => {
      void checkHarkProxy(id, 'periodic')
    }, CHECK_INTERVAL_MS)
    state.timer.unref?.()
  }
  if (immediate) void checkHarkProxy(id, 'startup')
}

function stateFor(id: string): AutoState {
  let state = states.get(id)
  if (!state) {
    state = { failures: 0, firstFailureAt: 0, rotating: false, lastAttemptAt: 0, switches: 0 }
    states.set(id, state)
  }
  return state
}

/** Count one failure in the 60s window; true once the threshold is reached. */
function countFailure(state: AutoState): boolean {
  const now = Date.now()
  if (!state.firstFailureAt || now - state.firstFailureAt > FAILURE_WINDOW_MS) {
    state.failures = 0
    state.firstFailureAt = now
  }
  state.failures += 1
  return state.failures >= FAILURE_THRESHOLD
}

export function stopHarkAutoProxy(accountId: string): void {
  const id = accountId.trim()
  const state = states.get(id)
  if (!state) return
  if (state.timer) clearInterval(state.timer)
  states.delete(id)
}

export function stopAllHarkAutoProxy(): void {
  for (const accountId of [...states.keys()]) stopHarkAutoProxy(accountId)
}

/** Fast path: two consecutive Hark failures trigger a proxy swap. */
export function noteHarkNetworkFailure(accountId: string, stage: string): void {
  const id = accountId.trim()
  if (!id) return
  // Only accounts with a live watcher (or an active send) self-heal. A global
  // Hark outage must not fan out into one pool scan per signed-in account.
  const state = states.get(id)
  if (!state) return
  if (countFailure(state)) void rotateHarkProxy(id, 'network:' + stage)
}

/**
 * True for failures a different exit can fix: network errors / timeouts and
 * upstream refusals (403 incl. Cloudflare, 407, 408, 429, 5xx). Signed-out
 * (401), not-found and bad-request answers are the account's, not the exit's.
 */
export function isHarkEgressFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return Boolean(error)
  const name = (error as { name?: unknown }).name
  if (name === 'ProxyConfigUnreadableError') return false
  const status = (error as { status?: unknown }).status
  if (typeof status !== 'number' || status <= 0) return true
  return status === 403 || status === 407 || status === 408 || status === 429 || status >= 500
}

/**
 * Run one upstream read for `accountId`. On an egress failure count it; on
 * the second within 60s swap to a random working pool exit (serialized per
 * account, rate-limited) and retry this read once. A read whose exit was
 * swapped by someone else while it ran is retried without another swap.
 */
export async function withHarkEgressRetry<T>(accountId: string, stage: string, read: () => Promise<T>): Promise<T> {
  const id = accountId.trim()
  const generation = states.get(id)?.switches ?? 0
  try {
    const value = await read()
    if (id) noteHarkNetworkSuccess(id)
    return value
  } catch (error) {
    if (!id || !isHarkEgressFailure(error)) throw error
    if (!(await recoverHarkEgress(id, stage, generation))) throw error
  }
  try {
    const value = await read()
    noteHarkNetworkSuccess(id)
    return value
  } catch (error) {
    const state = states.get(id)
    if (state && isHarkEgressFailure(error)) countFailure(state)
    throw error
  }
}

async function recoverHarkEgress(id: string, stage: string, generation: number): Promise<boolean> {
  const state = stateFor(id)
  if (state.switches > generation) return true
  if (state.rotation) return state.rotation
  if (!countFailure(state)) return false
  return rotateHarkProxy(id, 'read:' + stage)
}

export function noteHarkNetworkSuccess(accountId: string): void {
  const state = states.get(accountId.trim())
  if (!state) return
  state.failures = 0
  state.firstFailureAt = 0
}

async function checkHarkProxy(accountId: string, reason: string): Promise<void> {
  const state = states.get(accountId)
  if (!state || state.rotating) return
  let cfg: MuseProxyConfig
  try {
    cfg = await (await harkProxyDeps()).loadProxyConfig(accountId)
  } catch {
    return
  }
  if (!cfg || cfg.mode === 'direct') return
  const probe = await (await harkProxyDeps()).probeHarkProxyNode(cfg, 10_000)
  if (probe.ok) {
    noteHarkNetworkSuccess(accountId)
    return
  }
  await rotateHarkProxy(accountId, reason + ':' + (probe.error ?? 'probe failed'))
}

function rotateHarkProxy(accountId: string, reason: string): Promise<boolean> {
  const state = states.get(accountId)
  if (!state) return Promise.resolve(false)
  if (state.rotation) return state.rotation
  if (rotatingCount >= MAX_CONCURRENT_ROTATIONS) return Promise.resolve(false)
  const now = Date.now()
  if (now - state.lastAttemptAt < RETRY_COOLDOWN_MS) return Promise.resolve(false)
  state.rotating = true
  rotatingCount += 1
  state.lastAttemptAt = now
  const rotation = runRotation(accountId, state, reason).finally(() => {
    state.rotating = false
    state.rotation = undefined
    rotatingCount = Math.max(0, rotatingCount - 1)
  })
  state.rotation = rotation
  return rotation
}

async function runRotation(accountId: string, state: AutoState, reason: string): Promise<boolean> {
  try {
    const proxy = await harkProxyDeps()
    const result = await proxy.assignOneUnusedProxy(accountId, 'hark')
    if (!result.assigned) {
      log('no live pool node for ' + accountId.slice(0, 14) + ' (' + reason + ')')
      return false
    }
    // saveProxyConfigUnlocked already applied it; applying again is cheap and
    // ensures an existing partition picks up the new exit immediately. Pooled
    // sockets would keep using the old exit (or, on the shared mihomo port,
    // the same upstream), so drop them.
    await proxy.applyProxyToPartition(accountId).catch((error) => log('apply failed', error))
    await proxy.closePartitionConnections(accountId).catch((error) => log('close connections failed', error))
    state.failures = 0
    state.firstFailureAt = 0
    state.switches += 1
    log(
      'switched ' + accountId.slice(0, 14) + ' to ' +
        (result.view.mode === 'direct' ? 'direct' : result.view.mode + '://' + (result.view.host ?? '') + ':' + (result.view.port ?? '')) +
        ' (' + reason + ')'
    )
    return true
  } catch (error) {
    log('rotate failed for ' + accountId.slice(0, 14), error)
    return false
  }
}

/** Test helper: snapshot without exposing timers. */
export function getHarkProxyAutoDiagnostics(): Array<{
  accountId: string
  failures: number
  rotating: boolean
  lastAttemptAt: number
}> {
  return [...states.entries()].map(([accountId, state]) => ({
    accountId,
    failures: state.failures,
    rotating: state.rotating,
    lastAttemptAt: state.lastAttemptAt
  }))
}
