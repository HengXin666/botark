import type { MobileWorkspaceSnapshot } from '@shared/mobileSync'

export const LOCAL_ONLY_ERROR_CODE = 'account_locked_local_only'
export const LOCAL_ONLY_MESSAGE = '该账号已被锁定为仅本地使用（禁止 VPS / 远程调度），请在锁定它的桌面 BotArk 上使用或解除锁定'

function handleOfAccount(acc: Record<string, unknown> | undefined): string {
  if (!acc) return ''
  return String(acc['handle'] || acc['displayName'] || '').trim().toLowerCase()
}

/**
 * Lowercase handles of accounts locked for local-only use on this VPS snapshot:
 * explicit localLocks list ∪ account.localLocked ∪ bot.localLocked ∪ localLocked groups.
 */
export function lockedHandleSetFromSnapshot(snapshot: MobileWorkspaceSnapshot | null | undefined): Set<string> {
  const out = new Set<string>()
  if (!snapshot) return out
  if (Array.isArray(snapshot.localLocks)) {
    for (const h of snapshot.localLocks) if (typeof h === 'string' && h.trim()) out.add(h.trim().toLowerCase())
  }
  const accounts = (snapshot.accounts ?? {}) as unknown as Record<string, Record<string, unknown>>
  for (const [id, acc] of Object.entries(accounts)) {
    if (acc && acc['localLocked'] === true) {
      const h = handleOfAccount(acc) || id.toLowerCase()
      if (h) out.add(h)
    }
  }
  const lockedGroups = new Set<string>()
  for (const g of snapshot.groups ?? []) {
    if (g.localLocked) lockedGroups.add(g.id)
  }
  for (let grew = true; grew; ) {
    grew = false
    for (const g of snapshot.groups ?? []) {
      if (g.parentId && lockedGroups.has(g.parentId) && !lockedGroups.has(g.id)) {
        lockedGroups.add(g.id)
        grew = true
      }
    }
  }
  for (const b of snapshot.bots ?? []) {
    if (b.localLocked || (b.groupId && lockedGroups.has(b.groupId))) {
      const h = handleOfAccount(accounts[b.activeAccountId] as Record<string, unknown> | undefined)
      if (h) out.add(h)
    }
  }
  return out
}

export function isAccountLockedForRemote(snapshot: MobileWorkspaceSnapshot | null | undefined, accountId: string): boolean {
  if (!accountId || !snapshot) return false
  const acc = snapshot.accounts?.[accountId]
  if (acc?.localLocked === true) return true
  const h = handleOfAccount(acc as unknown as Record<string, unknown> | undefined)
  return h ? lockedHandleSetFromSnapshot(snapshot).has(h) : false
}

export function isHarkSendOrCreateOp(op: unknown): boolean {
  return op === 'sendMessage' || op === 'createProject'
}

/** VPS web runtime only: desktop (local user clicking their own BotArk) is never blocked. */
export function isRemoteLockEnforced(): boolean {
  return process.env['BOTARK_WEB'] === '1'
}
