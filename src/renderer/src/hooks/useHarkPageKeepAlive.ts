import { useEffect } from 'react'
import {
  HARK_PAGE_REFRESH_MS,
  HARK_PAGE_VERIFY_MS,
  HARK_PAGE_STALE_AFTER_FAILURES,
  nextHarkPageDelay,
  selectHarkKeepAlivePages
} from '@/lib/harkPageKeepAlive'
import { useBotStore } from '@/store/botStore'

const TICK_MS = 1_000
const MAX_CONCURRENT_REFRESHES = 3

interface Scheduler {
  stop: () => void
}

let activeScheduler: Scheduler | null = null
let activeUsers = 0
let stopTimer: number | null = null

function createScheduler(): Scheduler {
  let stopped = false
  const entries = new Map<string, { nextAt: number; failures: number }>()
  const running = new Set<string>()
  const setSync = useBotStore.getState().setHarkPageSync

  const tick = (): void => {
    if (stopped) return
    const state = useBotStore.getState()
    const ids = selectHarkKeepAlivePages({
      bots: state.bots,
      accounts: state.accounts,
      messages: state.messages,
      selectedBotId: state.selectedBotId,
      seenAt: state.harkSeenAt,
      now: Date.now()
    })
    const eligible = new Set(ids)
    for (const id of [...entries.keys()]) {
      if (!eligible.has(id)) entries.delete(id)
    }
    const now = Date.now()
    ids.forEach((id, index) => {
      if (entries.has(id)) return
      // Spread the first refresh over one cycle so 30 pages do not burst at once.
      entries.set(id, {
        nextAt: now + Math.min(index * 1_000, HARK_PAGE_REFRESH_MS - 1_000),
        failures: 0
      })
    })
    const due = ids
      .filter((id) => {
        const entry = entries.get(id)
        return Boolean(entry && entry.nextAt <= now && !running.has(id))
      })
      .sort((left, right) => (entries.get(left)?.nextAt ?? 0) - (entries.get(right)?.nextAt ?? 0))
    for (const id of due) {
      if (running.size >= MAX_CONCURRENT_REFRESHES) break
      running.add(id)
      void useBotStore
        .getState()
        .refreshHarkPage(id)
        .then((result) => {
          if (stopped) return
          const entry = entries.get(id)
          if (!entry) return
          if (result.ok) {
            entry.failures = 0
            entry.nextAt = Date.now() + HARK_PAGE_VERIFY_MS
            setSync(id, {
              status: 'ok',
              failures: 0,
              lastSyncedAt: Date.now(),
              nextSyncAt: entry.nextAt,
              error: undefined
            })
          } else {
            entry.failures += 1
            const delay = nextHarkPageDelay(entry.failures)
            entry.nextAt = Date.now() + delay
            setSync(id, {
              status: entry.failures >= HARK_PAGE_STALE_AFTER_FAILURES ? 'stale' : 'idle',
              failures: entry.failures,
              nextSyncAt: entry.nextAt,
              error: result.error
            })
          }
        })
        .finally(() => {
          running.delete(id)
        })
    }
  }

  const timer = window.setInterval(tick, TICK_MS)
  tick()
  return {
    stop: () => {
      stopped = true
      window.clearInterval(timer)
      running.clear()
    }
  }
}

/**
 * Safety net for up to 30 recently seen Hark pages whose live sync stream keeps
 * them current: each is re-read from a snapshot on a slow cadence (staggered at
 * start), and failed pages back off exponentially instead of retrying in a loop.
 *
 * The scheduler is shared at module scope so React StrictMode's throwaway
 * first mount cannot create a second timer and duplicate every request.
 */
export function useHarkPageKeepAlive(): void {
  useEffect(() => {
    activeUsers += 1
    if (stopTimer !== null) {
      window.clearTimeout(stopTimer)
      stopTimer = null
    }
    if (!activeScheduler) activeScheduler = createScheduler()
    return () => {
      activeUsers -= 1
      if (activeUsers > 0) return
      stopTimer = window.setTimeout(() => {
        stopTimer = null
        if (activeUsers > 0) return
        activeScheduler?.stop()
        activeScheduler = null
      }, 0)
    }
  }, [])
}
