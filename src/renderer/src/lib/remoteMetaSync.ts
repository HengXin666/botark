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
  autoSyncToVps
} from '@/lib/remoteMirror'

export const AUTO_SYNC_DELAY_MS = 5_000
export const AUTO_SYNC_RETRY_MS = 60_000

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

function webGateway(): boolean {
  if (typeof window === 'undefined') return true
  return Boolean(window.__BOTARK_WEB_GATEWAY__) || new URLSearchParams(window.location.search).get('web') === '1'
}

/** Desktop only: the VPS web UI is the target and must not push to itself. */
export function startMetadataAutoSync(): () => void {
  if (webGateway()) return () => undefined
  return createMetadataAutoSync({
    signature: metadataSignature,
    pushed: lastPushedSignature,
    ready: metadataSyncReady,
    push: autoSyncToVps,
    subscribe: (listener) => {
      const stopStore = useBotStore.subscribe(listener)
      const stopQuota = subscribeQuotaSamples(listener)
      return () => {
        stopStore()
        stopQuota()
      }
    }
  })
}
