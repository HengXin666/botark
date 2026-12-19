/** Pure proxy-pool bookkeeping, shared by the main process and tests. */

export interface PoolSlot {
  id: string
  assignedAccountId?: string
  /** Shared load-balance endpoint; any number of accounts may use it. */
  shared?: boolean
}

/** Default idle window before a proxy slot held by an unused account may be reclaimed. */
export const PROXY_RECLAIM_IDLE_MS = 7 * 24 * 60 * 60 * 1000

export interface ProxyReclaimAccount {
  status?: string
  pending?: boolean
}

export interface ProxyReclaimBot {
  id: string
  accountIds: readonly string[]
}

export interface ProxyReclaimMessage {
  accountId: string
  createdAt: number
}

/**
 * Pick accounts whose pool slot may be reclaimed: they still hold a slot, are
 * not actively busy, and have no local conversation inside `idleMs` (never
 * chatted counts as idle). Oldest activity first, so the stalest account wins.
 */
export function reclaimableProxyAccountIds(args: {
  slots: readonly PoolSlot[]
  accounts: Readonly<Record<string, ProxyReclaimAccount>>
  bots: readonly ProxyReclaimBot[]
  messages: Readonly<Record<string, readonly ProxyReclaimMessage[]>>
  excludeAccountId?: string
  now?: number
  idleMs?: number
}): string[] {
  const now = args.now ?? Date.now()
  const idleMs = args.idleMs ?? PROXY_RECLAIM_IDLE_MS
  const assigned = new Set(
    args.slots.map((slot) => slot.assignedAccountId).filter((id): id is string => Boolean(id))
  )
  const rows: Array<{ id: string; last: number }> = []
  for (const id of assigned) {
    if (id === args.excludeAccountId) continue
    const account = args.accounts[id]
    if (!account) {
      // Deleted/unknown account: its slot is orphaned and safe to reclaim.
      rows.push({ id, last: 0 })
      continue
    }
    if (account.pending || account.status === 'busy' || account.status === 'attention') continue
    let last = 0
    for (const bot of args.bots) {
      if (!bot.accountIds.includes(id)) continue
      for (const message of args.messages[bot.id] ?? []) {
        if (message.accountId === id && message.createdAt > last) last = message.createdAt
      }
    }
    if (last === 0 || now - last >= idleMs) rows.push({ id, last })
  }
  return rows.sort((a, b) => a.last - b.last || a.id.localeCompare(b.id)).map((row) => row.id)
}

/**
 * Give every account in `accountIds` a pool slot. Ordinary slots are 1-to-1,
 * while a `shared` slot (the mihomo load-balance endpoint) may serve them all.
 *
 * A slot is released only when its account is neither listed nor kept
 * alive by `keep` (e.g. a login still in flight). Callers used to pass
 * partial lists (Muse ids only, or saved accounts without rows still
 * logging in), which freed live accounts' slots and handed the same proxy
 * to a second account.
 */
export function planPoolAssignment<T extends PoolSlot>(
  pool: readonly T[],
  accountIds: readonly string[],
  keep: (accountId: string) => boolean = () => false
): { pool: T[]; assigned: Array<{ accountId: string; slot: T }> } {
  const listed = new Set(accountIds)
  const next = pool.map((slot) =>
    slot.assignedAccountId && !listed.has(slot.assignedAccountId) && !keep(slot.assignedAccountId)
      ? { ...slot, assignedAccountId: undefined }
      : { ...slot }
  )
  const assigned: Array<{ accountId: string; slot: T }> = []
  for (const accountId of new Set(accountIds)) {
    let slot = next.find((s) => s.assignedAccountId === accountId)
    if (!slot) slot = next.find((s) => !s.assignedAccountId && !s.shared)
    if (!slot) slot = next.find((s) => s.shared)
    if (!slot) continue // pool exhausted: this account stays on its current setting
    if (!slot.shared) slot.assignedAccountId = accountId
    assigned.push({ accountId, slot })
  }
  return { pool: next, assigned }
}

/** Free the slot held by one account (failed/cancelled login, deleted account). */
export function releasePoolSlot<T extends PoolSlot>(pool: readonly T[], accountId: string): T[] {
  return pool.map((slot) => (slot.assignedAccountId === accountId ? { ...slot, assignedAccountId: undefined } : slot))
}

/**
 * Move one account onto a free, probed-live slot (single-account auto assign).
 *
 * `liveIds` / `deadIds` are the outcome of probing the candidates. Free slots
 * are preferred. If none is live, a slot held by an account in
 * `reclaimAccountIds` may be reclaimed (the stale owner is released and its
 * per-account proxy config is cleared by the caller). Slots held by other
 * accounts are never touched or shared. Returns no `chosen` when there is no
 * usable node, so callers can surface an actionable recovery hint.
 */
export function planSinglePoolSwap<T extends PoolSlot>(
  pool: readonly T[],
  accountId: string,
  liveIds: ReadonlySet<string>,
  deadIds: ReadonlySet<string>,
  reclaimAccountIds: readonly string[] = []
): { pool: T[]; chosen?: T; reclaimedFrom?: string } {
  // Drop probed-dead slots, but keep every assignment intact for now.
  const survivors: T[] = pool
    .filter((slot) => !deadIds.has(slot.id))
    .map((slot) => ({ ...slot }))
  let chosenId = survivors.find((s) => !s.assignedAccountId && liveIds.has(s.id))?.id
  let reclaimedFrom: string | undefined
  if (!chosenId) {
    for (const victim of reclaimAccountIds) {
      if (!victim || victim === accountId) continue
      const slot = survivors.find((s) => s.assignedAccountId === victim && liveIds.has(s.id))
      if (slot) {
        chosenId = slot.id
        reclaimedFrom = victim
        break
      }
    }
  }
  // No usable node: apply only the dead-node cleanup. The account keeps its
  // current config and slot — never silently fall back to direct.
  if (!chosenId) return { pool: survivors }
  const poolWithSwap = survivors.map((s) => {
    if (s.id === chosenId) return s.shared ? s : { ...s, assignedAccountId: accountId }
    if (s.assignedAccountId === accountId || (reclaimedFrom && s.assignedAccountId === reclaimedFrom)) {
      return { ...s, assignedAccountId: undefined }
    }
    return s
  })
  return { pool: poolWithSwap, chosen: poolWithSwap.find((s) => s.id === chosenId), reclaimedFrom }
}

/** Serialize async read-modify-write sections (JSON stores on disk). */
export function createMutex(): <R>(fn: () => Promise<R> | R) => Promise<R> {
  let tail: Promise<unknown> = Promise.resolve()
  return <R>(fn: () => Promise<R> | R): Promise<R> => {
    const run = tail.then(fn, fn)
    tail = run.catch(() => undefined)
    return run
  }
}
