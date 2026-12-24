/**
 * Push group names, bot names, assignments and quota readings to the VPS
 * shortly after they change locally. Each push diffs against the VPS first
 * and sends only local-side changes; the rest waits in the settings panel.
 */
import { useBotStore } from '@/store/botStore'
import { subscribeQuotaSamples } from '@/lib/quotaUsageHistory'
import {
  lastPushedSignature,
  metadataSignature,
  metadataSyncReady,
  autoSyncToVps,
  cleanupLegacyAioaSyncState,
  syncWithVpsIfChanged,
  scheduleLocalUsageMarkerPush
} from '@/lib/remoteMirror'

export const AUTO_SYNC_DELAY_MS = 5_000
export const AUTO_SYNC_RETRY_MS = 60_000
/** Background two-way sync cadence; VPS-side changes come down at least this often. */
export const VPS_SYNC_INTERVAL_MS = 5 * 60_000
/** Focus and network-online wake-ups closer together than this are folded into one. */
export const VPS_WAKE_MIN_GAP_MS = 30_000

export interface MetadataAutoSyncDeps {
  signature(): string
  pushed(): string
  ready(): boolean
  push(): Promise<unknown>
  subscribe(listener: () => void): () => void
  now?(): number
}

/** Debounced: one push per quiet period, one in flight, and a failure waits before retrying. */
export function createMetadataAutoSync(deps: MetadataAutoSyncDeps): () => void {
  const now = deps.now ?? Date.now
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false
  let retryAt = 0
  let stopped = false

  const check = (): void => {
    if (stopped || running || !deps.ready()) return
    if (deps.signature() === deps.pushed()) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => void run(), Math.max(AUTO_SYNC_DELAY_MS, retryAt - now()))
  }

  const run = async (): Promise<void> => {
    timer = null
    if (stopped || !deps.ready() || deps.signature() === deps.pushed()) return
    running = true
    try {
      await deps.push()
      retryAt = 0
    } catch (error) {
      retryAt = now() + AUTO_SYNC_RETRY_MS
      console.warn('[remote-meta] auto sync failed', error)
    } finally {
      running = false
    }
    check()
  }

  const unsubscribe = deps.subscribe(check)
  check()
  return () => {
    stopped = true
    unsubscribe()
    if (timer) clearTimeout(timer)
  }
}

export interface VpsSyncTriggerDeps {
  /** Resolves once the persisted workspace and mirror settings are loaded. */
  whenReady(): Promise<void>
  /** Plan and apply; `force` skips the unchanged check. */
  sync(force: boolean): Promise<unknown>
  /** Window focus and network online; returns an unsubscribe. */
  onWake(listener: () => void): () => void
  now?(): number
}

/**
 * Two-way sync triggers: once at startup (the unchanged check still applies), on wake-ups (focus / online,
 * throttled) and on an interval. One run at a time; failures are logged
 * and the next trigger tries again, so an offline desktop catches up when
 * it comes back.
 */
export function createVpsSyncTriggers(deps: VpsSyncTriggerDeps): () => void {
  const now = deps.now ?? Date.now
  let stopped = false
  let running = false
  let lastWake = -Infinity
  let interval: ReturnType<typeof setInterval> | null = null
  let unsubscribe: (() => void) | null = null

  const run = async (force: boolean): Promise<void> => {
    if (stopped || running) return
    running = true
    try {
      await deps.sync(force)
    } catch (error) {
      console.warn('[remote-meta] vps sync failed', error)
    } finally {
      running = false
    }
  }

  void deps.whenReady().then(() => {
    if (stopped) return
    lastWake = now()
    void run(false)
    unsubscribe = deps.onWake(() => {
      if (now() - lastWake < VPS_WAKE_MIN_GAP_MS) return
      lastWake = now()
      void run(false)
    })
    interval = setInterval(() => void run(false), VPS_SYNC_INTERVAL_MS)
  })

  return () => {
    stopped = true
    unsubscribe?.()
    if (interval) clearInterval(interval)
  }
}

function hydrated(): Promise<void> {
  if (useBotStore.persist.hasHydrated()) return Promise.resolve()
  return new Promise((resolve) => {
    const stop = useBotStore.persist.onFinishHydration(() => {
      stop()
      resolve()
    })
  })
}

function webGateway(): boolean {
  if (typeof window === 'undefined') return true
  return Boolean(window.__BOTARK_WEB_GATEWAY__) || new URLSearchParams(window.location.search).get('web') === '1'
}

/** Desktop only: the VPS web UI is the target and must not push to itself. */
export function startMetadataAutoSync(): () => void {
  if (webGateway()) return () => undefined
  // v1.13.7 wrote the VPS-wide HX-AIOA tree into the sync base; drop only those keys before syncing.
  cleanupLegacyAioaSyncState()
  // Push 本地使用中 marker + locks shortly after start and whenever locks or bots move.
  scheduleLocalUsageMarkerPush(1_500)
  const stopTriggers = createVpsSyncTriggers({
    whenReady: hydrated,
    sync: (force) => syncWithVpsIfChanged(force),
    onWake: (listener) => {
      window.addEventListener('focus', listener)
      window.addEventListener('online', listener)
      return () => {
        window.removeEventListener('focus', listener)
        window.removeEventListener('online', listener)
      }
    }
  })
  const stopPush = createMetadataAutoSync({
    signature: metadataSignature,
    pushed: lastPushedSignature,
    ready: metadataSyncReady,
    push: autoSyncToVps,
    subscribe: (listener) => {
      const stopStore = useBotStore.subscribe((state, prev) => {
        if (state.remoteLock !== prev.remoteLock || state.bots !== prev.bots || state.selectedBotId !== prev.selectedBotId) {
          scheduleLocalUsageMarkerPush(1_500)
        }
        listener()
      })
      const stopQuota = subscribeQuotaSamples(listener)
      return () => {
        stopStore()
        stopQuota()
      }
    }
  })
  return () => {
    stopTriggers()
    stopPush()
  }
}
