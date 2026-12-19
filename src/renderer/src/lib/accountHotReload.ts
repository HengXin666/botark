import { reconcileWithAccountLog } from '@/services/accountOpsApplier'
import { applySavedWorkspaceMetadata } from '@/services/workspaceMetadataBridge'
import { syncHarkPool } from './harkPoolSync'
import { syncRemoteHarkAccounts } from './remoteHarkSync'
import { syncRemoteMuseAccounts } from './remoteMuseSync'

export interface AccountHotReloadResult {
  added: number
  existing: number
  failed: number
  warnings: string[]
}

let reloadTail: Promise<void> = Promise.resolve()

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function doHotReloadAccounts(): Promise<AccountHotReloadResult> {
  let added = 0
  let existing = 0
  let failed = 0
  const warnings: string[] = []

  try {
    const result = await syncRemoteHarkAccounts()
    added += result.added
    existing += result.existing
  } catch (error) {
    warnings.push(`Hark 远程导入: ${errorText(error)}`)
  }
  try {
    const result = await syncRemoteMuseAccounts()
    added += result.added
    existing += result.existing
  } catch (error) {
    warnings.push(`Muse 远程导入: ${errorText(error)}`)
  }
  try {
    await applySavedWorkspaceMetadata()
  } catch (error) {
    warnings.push(`工作区元数据: ${errorText(error)}`)
  }
  try {
    await reconcileWithAccountLog()
  } catch (error) {
    warnings.push(`账号操作日志: ${errorText(error)}`)
  }
  try {
    const result = await syncHarkPool()
    added += result.added
    existing += result.existing
    failed += result.failed
  } catch (error) {
    warnings.push(`Hark 号池: ${errorText(error)}`)
  }
  return { added, existing, failed, warnings }
}

/**
 * One manual "账号热更新" pass over every account source the app can see
 * without restarting: remote Hark/Muse imports, workspace metadata, the
 * account op log and the local Hark pool.
 */
export function hotReloadAccounts(): Promise<AccountHotReloadResult> {
  const run = reloadTail.then(doHotReloadAccounts)
  reloadTail = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

/**
 * Fallback poll for account registries that were written from outside the
 * app (for example someone edits remote-hark-accounts.json directly): the
 * normal remote-import IPC event never fires for those writes.
 */
export function startAccountHotReloadWatch(): () => void {
  let stopped = false
  let busy = false
  const tick = async (): Promise<void> => {
    if (stopped || busy) return
    busy = true
    try {
      await syncRemoteHarkAccounts()
      await syncRemoteMuseAccounts()
    } catch {
      /* optional sources; the next tick retries */
    } finally {
      busy = false
    }
  }
  void tick()
  const timer = window.setInterval(() => void tick(), 5_000)
  return () => {
    stopped = true
    window.clearInterval(timer)
  }
}
