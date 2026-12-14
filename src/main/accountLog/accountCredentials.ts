import type { AccountOpInput } from '@shared/accountOps'
import { exportHarkCredentials } from '../hark/harkCredentials'
import { findRemoteHarkImport, importRemoteHarkAccount, removeRemoteHarkImport } from '../hark/remoteHarkStore'
import type { AccountLocalIds } from './accountLocalIds'

function localIdOf(op: AccountOpInput, localIds: AccountLocalIds): string {
  return localIds.get(op.account) ?? findRemoteHarkImport(op.handle)?.accountId ?? ''
}

/** Session credentials for the Hark accounts these ops add, keyed by account. */
export async function credentialsFor(
  ops: AccountOpInput[],
  live: (account: string) => boolean,
  localIds: AccountLocalIds
): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const op of ops) {
    if (op.op !== 'add' || op.platformId !== 'hark' || out[op.account] || !live(op.account)) continue
    const id = localIdOf(op, localIds)
    if (!id) continue
    const credential = await exportHarkCredentials(id).catch(() => '')
    if (credential) out[op.account] = credential
  }
  return out
}

/**
 * Make replicated ops usable on this node: import the session of each added
 * Hark account and forget the import of each deleted one. Returns the local
 * account id every add should be materialised under.
 */
export async function materializeOps(
  ops: AccountOpInput[],
  credentials: Record<string, string>,
  localIds: AccountLocalIds
): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const op of ops) {
    if (op.platformId !== 'hark') continue
    if (op.op === 'delete') {
      removeRemoteHarkImport(op.handle)
      continue
    }
    if (op.op !== 'add') continue
    const credential = credentials[op.account]
    if (credential && !localIds.get(op.account)) {
      try {
        const record = await importRemoteHarkAccount({ email: op.handle, sessionToken: credential, displayName: op.name })
        localIds.merge([[op.account, record.accountId]])
      } catch (error) {
        console.warn('[account-sync] import failed', op.handle, error instanceof Error ? error.message : error)
      }
    }
    const id = localIdOf(op, localIds)
    if (id) out[op.account] = id
  }
  return out
}
