/**
 * Muse egress self-healing. muse.ai refuses VM leases from many exit IPs
 * (`503 lease_rejected`) and per-account relay exits die; either way the
 * account never loads. Swap the account to another free pool exit, the same
 * way Hark does (harkProxyAuto), and never fall back to a direct connection.
 */
import type * as AccountProxy from '../proxy/accountProxy'

type Deps = Pick<typeof AccountProxy, 'loadProxyConfig' | 'assignOneUnusedProxy' | 'closePartitionConnections'>

const MAX_CONCURRENT_SWAPS = 2
const inflight = new Map<string, Promise<boolean>>()
const waiters: Array<() => void> = []
let running = 0

async function defaultDeps(): Promise<Deps> {
  return import('../proxy/accountProxy')
}

async function slot<T>(run: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT_SWAPS) await new Promise<void>((resolve) => waiters.push(resolve))
  running += 1
  try {
    return await run()
  } finally {
    running -= 1
    waiters.shift()?.()
  }
}

/** Swap `accountId` to another pool exit. False when it has no proxy or no free exit works. */
export function swapMuseEgress(accountId: string, reason: string, deps: () => Promise<Deps> = defaultDeps): Promise<boolean> {
  const pending = inflight.get(accountId)
  if (pending) return pending
  const swap = slot(async () => {
    const proxy = await deps()
    const current = await proxy.loadProxyConfig(accountId).catch(() => null)
    // A direct account's failure is not a proxy's; an unreadable config stays fail-closed.
    if (!current || current.mode === 'direct') return false
    const result = await proxy.assignOneUnusedProxy(accountId, 'muse')
    if (!result.assigned) {
      console.warn('[muse-proxy] no free exit for', accountId.slice(0, 21), `(${reason})`)
      return false
    }
    // assignOneUnusedProxy already applied the exit to the partition; drop sockets still on the old one.
    await proxy.closePartitionConnections(accountId).catch(() => undefined)
    console.info('[muse-proxy] switched', accountId.slice(0, 21), `(${reason})`)
    return true
  })
    .catch((error) => {
      console.warn('[muse-proxy] swap failed for', accountId.slice(0, 21), error instanceof Error ? error.message : error)
      return false
    })
    .finally(() => inflight.delete(accountId))
  inflight.set(accountId, swap)
  return swap
}
