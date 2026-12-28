// Mapping from Muse session events to the account status stored in the
// workspace snapshot. Shared by the renderer adapter and the main process so
// both report the same status/detail for an account.
import type { MuseSessionStatus } from './museIpc'
import type {
  MobileConnectionStatus,
  MobileSyncedAccount,
  MobileWorkspaceSnapshot
} from './mobileSync'

export interface MuseAccountStatusView {
  status: MobileConnectionStatus
  detail?: string
}

/** Fields needed to derive the account status; REST returns a plain record with the same shape. */
export interface MuseStatusFields {
  signedIn: boolean
  ready: boolean
  hook?: string
  phase?: string
  phaseDetail?: string
  pendingApprovals?: number
}

export function museStatusFieldsToAccountView(status: MuseStatusFields): MuseAccountStatusView {
  const base: MobileConnectionStatus = !status.signedIn
    ? 'offline'
    : (status.pendingApprovals ?? 0) > 0
      ? 'attention'
      : status.ready
        ? 'online'
        : 'busy'
  return {
    status: status.phase && status.phase !== 'ready' && status.signedIn ? 'busy' : base,
    detail:
      status.phase && status.phase !== 'ready'
        ? status.phaseDetail
        : status.hook === 'none'
          ? 'Waiting for muse.ai gateway…'
          : undefined
  }
}

export function museSessionStatusToAccountView(status: MuseSessionStatus): MuseAccountStatusView {
  return museStatusFieldsToAccountView(status)
}

export function museLoginToAccountView(signedIn: boolean): MuseAccountStatusView {
  return { status: signedIn ? 'online' : 'offline' }
}

/**
 * Overlay main-process Muse statuses onto a snapshot. The browser only knows
 * the last event it received and may push an older status back; the primary
 * process is authoritative for its own Muse sessions.
 */
export function applyMuseAccountStatusOverrides(
  snapshot: MobileWorkspaceSnapshot,
  overrides: ReadonlyMap<string, MuseAccountStatusView>
): MobileWorkspaceSnapshot {
  if (overrides.size === 0) return snapshot
  let accounts: Record<string, MobileSyncedAccount> | null = null
  for (const [accountId, account] of Object.entries(snapshot.accounts)) {
    if (account.platformId !== 'meta-muse') continue
    const override = overrides.get(accountId)
    if (!override) continue
    if (account.status === override.status && account.statusDetail === override.detail) continue
    accounts ??= { ...snapshot.accounts }
    const next: MobileSyncedAccount = { ...account, status: override.status }
    if (override.detail === undefined) delete next.statusDetail
    else next.statusDetail = override.detail
    accounts[accountId] = next
  }
  return accounts ? { ...snapshot, accounts } : snapshot
}
