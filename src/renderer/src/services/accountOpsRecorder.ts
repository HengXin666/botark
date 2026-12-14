import { accountEntries, diffAccountEntries, type AccountEntry } from '@shared/accountOps'
import { getBridge } from '@/lib/bridge'
import { useBotStore } from '@/store/botStore'

let baseline: Map<string, AccountEntry> | null = null
let suppressed = 0

/** Run a store change that came from the log itself, so it is not recorded again. */
export function withoutRecording(change: () => void): void {
  suppressed += 1
  try {
    change()
  } finally {
    suppressed -= 1
    baseline = accountEntries(useBotStore.getState())
  }
}

/**
 * A workspace that empties in one step was reset (sign out, cleared storage),
 * not edited; replicating that as deletes would wipe every other node.
 */
export function withoutWipe<T extends { op: string }>(ops: T[], before: Map<string, AccountEntry>, after: Map<string, AccountEntry>): T[] {
  if (after.size > 0 || before.size < 2) return ops
  return ops.filter((op) => op.op !== 'delete')
}

/** Record add, delete and rename of workspace accounts into the main-process log. */
export function startAccountOpsRecorder(): () => void {
  const accountOps = getBridge()?.accountOps
  if (!accountOps) return () => undefined
  let lastBots: unknown = null
  let lastAccounts: unknown = null
  const begin = (): (() => void) => {
    const state = useBotStore.getState()
    baseline = accountEntries(state)
    lastBots = state.bots
    lastAccounts = state.accounts
    void accountOps.seed([...baseline.values()]).catch((error) => console.warn('[account-ops] seed failed', error))
    return useBotStore.subscribe((next) => {
      if (next.bots === lastBots && next.accounts === lastAccounts) return
      lastBots = next.bots
      lastAccounts = next.accounts
      const entries = accountEntries(next)
      if (suppressed > 0 || !baseline) {
        baseline = entries
        return
      }
      const ops = withoutWipe(diffAccountEntries(baseline, entries), baseline, entries)
      baseline = entries
      if (ops.length > 0) {
        void accountOps.record(ops).catch((error) => console.warn('[account-ops] record failed', error))
      }
    })
  }
  if (useBotStore.persist.hasHydrated()) return begin()
  let stop: (() => void) | null = null
  const unsubscribeHydration = useBotStore.persist.onFinishHydration(() => {
    stop = begin()
  })
  return () => {
    unsubscribeHydration()
    stop?.()
  }
}
