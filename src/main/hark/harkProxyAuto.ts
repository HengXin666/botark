/**
 * Hark egress self-healing.
 *
 * Hark's sync stream is long-lived; when its proxy exit dies (or gets blocked
 * by Cloudflare) the stream can flap forever on the same dead node. This
 * watchdog keeps a lightweight per-account timer for accounts that are being
 * watched live, probes the current Hark exit, and swaps to a free pool node
 * that can actually reach app.hark.com.
 *
 * Two triggers:
 *  - periodic probe (default every 90s) while the account is live/working;
 *  - two consecutive sync/status failures within a 60s window (fast path).
 *
 * Switching is deliberately serialized per account and rate-limited; when no
 * free working node exists the old proxy is kept (never falls back to direct).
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
  let state = states.get(id)
  if (!state) {
    state = { failures: 0, firstFailureAt: 0, rotating: false, lastAttemptAt: 0 }
    state.timer = setInterval(() => {
      void checkHarkProxy(id, 'periodic')
    }, CHECK_INTERVAL_MS)
    state.timer.unref?.()
    states.set(id, state)
  }
  if (immediate) void checkHarkProxy(id, 'startup')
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
  const now = Date.now()
  if (!state.firstFailureAt || now - state.firstFailureAt > FAILURE_WINDOW_MS) {
    state.failures = 0
    state.firstFailureAt = now
  }
  state.failures += 1
  if (state.failures >= FAILURE_THRESHOLD) {
    void rotateHarkProxy(id, 'network:' + stage)
  }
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

async function rotateHarkProxy(accountId: string, reason: string): Promise<void> {
  const state = states.get(accountId)
  if (!state || state.rotating) return
  if (rotatingCount >= MAX_CONCURRENT_ROTATIONS) return
  const now = Date.now()
  if (now - state.lastAttemptAt < RETRY_COOLDOWN_MS) return
  state.rotating = true
  rotatingCount += 1
  state.lastAttemptAt = now
  try {
    const proxy = await harkProxyDeps()
    const result = await proxy.assignOneUnusedProxy(accountId, 'hark')
    if (!result.assigned) {
      log('no live pool node for ' + accountId.slice(0, 14) + ' (' + reason + ')')
      return
    }
    // saveProxyConfigUnlocked already applied it; applying again is cheap and
    // ensures an existing partition picks up the new exit immediately.
    await proxy.applyProxyToPartition(accountId).catch((error) => log('apply failed', error))
    state.failures = 0
    state.firstFailureAt = 0
    log(
      'switched ' + accountId.slice(0, 14) + ' to ' +
        (result.view.mode === 'direct' ? 'direct' : result.view.mode + '://' + (result.view.host ?? '') + ':' + (result.view.port ?? '')) +
        ' (' + reason + ')'
    )
  } catch (error) {
    log('rotate failed for ' + accountId.slice(0, 14), error)
  } finally {
    state.rotating = false
    rotatingCount = Math.max(0, rotatingCount - 1)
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
