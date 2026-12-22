/**
 * Muse egress self-healing. muse.ai refuses VM leases from most pool exits
 * (`503 lease_rejected`) and per-account relay exits die; either way the
 * account never loads. Move the account to a free pool exit that muse.ai
 * accepts for this account, the way Hark swaps exits (harkProxyAuto), and
 * never fall back to a direct connection.
 */
import type * as AccountProxy from '../proxy/accountProxy'

type Verdict = Awaited<ReturnType<AccountProxy.ExitCheck>>
interface Deps extends Pick<typeof AccountProxy, 'loadProxyConfig' | 'assignOneUnusedProxy' | 'closePartitionConnections'> {
  leaseThrough: (accountId: string, cfg: AccountProxy.MuseProxyConfig) => Promise<Verdict>
}

const MAX_CONCURRENT_SWAPS = 2
/** One lease probe must not make a swap batch wait out the shared 20s request budget. */
const LEASE_PROBE_TIMEOUT_MS = 8_000
const inflight = new Map<string, Promise<boolean>>()
const waiters: Array<() => void> = []
let running = 0

/** Ask muse.ai for this account's VM lease through `cfg`, in a throwaway in-memory partition. */
export async function leaseThrough(accountId: string, cfg: AccountProxy.MuseProxyConfig): Promise<Verdict> {
  const { session } = await import('electron')
  const { partitionForAccount } = await import('../webContentsViewManager')
  const { registerProxyCredentials } = await import('../proxy/proxyCredentials')
  const { MuseControlPlane, MuseControlPlaneError } = await import('../muse-native/controlPlane')
  const probe = session.fromPartition(`muse-exit-check-${Math.random().toString(36).slice(2)}`)
  try {
    const cookies = await session.fromPartition(partitionForAccount(accountId)).cookies.get({ domain: 'muse.ai' })
    for (const c of cookies) {
      const { name, value, domain, path, secure, httpOnly, sameSite, expirationDate } = c
      await probe.cookies
        .set({ url: 'https://muse.ai', name, value, domain, path, secure, httpOnly, sameSite, expirationDate })
        .catch(() => undefined)
    }
    registerProxyCredentials(cfg.host!, cfg.port!, cfg.username, cfg.password)
    await probe.setProxy({ proxyRules: `${cfg.mode === 'socks5h' ? 'socks5' : cfg.mode}://${cfg.host}:${cfg.port}`, proxyBypassRules: '<local>' })
    const deadline = AbortSignal.timeout(LEASE_PROBE_TIMEOUT_MS)
    await new MuseControlPlane((url, init) =>
      probe.fetch(url, {
        credentials: 'include',
        ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline
      })
    ).leaseVm()
    return 'ok'
  } catch (e) {
    if (e instanceof MuseControlPlaneError && e.code === 'egress' && e.status === undefined) return 'dead'
    return 'refused'
  } finally {
    await probe.clearStorageData().catch(() => undefined)
  }
}

async function defaultDeps(): Promise<Deps> {
  return { ...(await import('../proxy/accountProxy')), leaseThrough }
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

/** Move `accountId` to a pool exit muse.ai accepts. False when it has no proxy or no free exit works. */
export function swapMuseEgress(accountId: string, reason: string, deps: () => Promise<Deps> = defaultDeps): Promise<boolean> {
  const pending = inflight.get(accountId)
  if (pending) return pending
  const swap = slot(async () => {
    const proxy = await deps()
    const current = await proxy.loadProxyConfig(accountId).catch(() => null)
    // A direct account's failure is not a proxy's; an unreadable config stays fail-closed.
    if (!current || current.mode === 'direct') return false
    const result = await proxy.assignOneUnusedProxy(accountId, 'muse', [], (cfg) => proxy.leaseThrough(accountId, cfg))
    if (!result.assigned) {
      console.warn('[muse-proxy] no accepted exit for', accountId.slice(0, 21), `(${reason}; probed ${result.probed})`)
      return false
    }
    // assignOneUnusedProxy already applied the exit to the partition; drop sockets still on the old one.
    await proxy.closePartitionConnections(accountId).catch(() => undefined)
    console.info('[muse-proxy] switched', accountId.slice(0, 21), `(${reason}; probed ${result.probed})`)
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
