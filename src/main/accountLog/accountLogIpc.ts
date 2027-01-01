import { app, BrowserWindow, ipcMain } from 'electron'
import {
  ACCOUNT_OPS_CHANNELS,
  parseAccountOpInput,
  withoutWipeDeletes,
  type AccountEntry,
  type AccountOp,
  type AccountOpInput,
  type AccountOpsApply,
  type AccountOpsPage,
  type AccountOpsSnapshot,
  type AccountSyncConfig,
  type AccountSyncStatus
} from '@shared/accountOps'
import { defaultMirrorSettings } from '../hark/remoteMirror'
import { refreshMuseSessions } from '../muse/museIpc'
import { AccountLocalIds } from './accountLocalIds'
import { AccountLog } from './accountLogStore'
import { AccountReplica } from './accountSync'
import { credentialsFor, materializeOps } from './accountCredentials'
import { collectMuseVault, type MuseVault } from './museVault'
import { setReplicaSyncActive } from './replicaState'

const isPrimary = process.env['BOTARK_WEB'] === '1' || process.argv.includes('--web')

let log: AccountLog | null = null
let localIds: AccountLocalIds | null = null
let replica: AccountReplica | null = null

export function accountLog(): AccountLog {
  log ??= new AccountLog(app.getPath('userData'))
  return log
}

function ids(): AccountLocalIds {
  localIds ??= new AccountLocalIds(app.getPath('userData'))
  return localIds
}

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

function rowsOf(raw: unknown): unknown[] {
  return Array.isArray(raw) ? raw : []
}

/** Remember the local account id each renderer row names, then drop it from the op. */
function captureLocalIds(raw: unknown): void {
  const pairs: Array<[string, string]> = []
  for (const row of rowsOf(raw)) {
    const record = row as Record<string, unknown> | null
    const account = typeof record?.['account'] === 'string' ? record['account'].trim().toLowerCase() : ''
    const id = typeof record?.['localAccountId'] === 'string' ? record['localAccountId'] : ''
    if (account && id) pairs.push([account, id])
  }
  ids().merge(pairs)
}

function inputsOf(raw: unknown): AccountOpInput[] {
  return rowsOf(raw)
    .map(parseAccountOpInput)
    .filter((row): row is AccountOpInput => row !== null)
}

function entriesOf(raw: unknown): AccountEntry[] {
  return inputsOf(rowsOf(raw).map((row) => ({ ...(row as object), op: 'add' }))).map(
    ({ account, platformId, handle, name }) => ({ account, platformId, handle, name })
  )
}

function liveAccounts(): (account: string) => boolean {
  const live = new Set(accountLog().entries().map((entry) => entry.account))
  return (account) => live.has(account)
}

/** Credentials a replica needs to materialise the Hark accounts a page adds. */
export function pageCredentials(ops: AccountOp[]): Promise<Record<string, string>> {
  return credentialsFor(ops, liveAccounts(), ids())
}

/** Primary side: the current authoritative Muse sessions for every account it holds. */
export function pageMuseVault(): Promise<MuseVault> {
  return collectMuseVault(accountLog().entries(), ids())
}

/** Primary: ingest a replica's ops in arrival order and replay them in every open workspace. */
export async function acceptReplicaOps(ops: AccountOp[], credentials: Record<string, string>): Promise<AccountOp[]> {
  const store = accountLog()
  const unseen = withoutWipeDeletes(
    store.tableCopy(),
    ops.filter((op) => !store.has(op.id))
  )
  if (unseen.length === 0) return []
  const localIdsByAccount = await materializeOps(unseen, credentials, ids())
  const fresh = store.ingest(unseen)
  if (fresh.length > 0) broadcast(ACCOUNT_OPS_CHANNELS.apply, { ops: fresh, localIds: localIdsByAccount } satisfies AccountOpsApply)
  return fresh
}

function syncStatus(): AccountSyncStatus {
  if (replica) return replica.status()
  const store = accountLog()
  return {
    role: isPrimary ? 'primary' : 'off',
    url: '',
    enabled: isPrimary,
    connected: isPrimary,
    head: store.head(),
    pushedSeq: 0,
    pulledSeq: 0,
    lastSyncAt: null,
    lastError: ''
  }
}

/**
 * Cheap account-replication facts for the REST health check: which role this
 * node plays, its own node id, the primary it follows and how far each side is.
 * Comparing these across nodes is the quickest way to spot a desync.
 */
export function accountSyncHealth(): Record<string, unknown> {
  const status = syncStatus()
  const store = accountLog()
  return {
    role: status.role,
    nodeId: store.nodeId,
    primaryNodeId: isPrimary ? store.nodeId : replica?.primaryNodeId() ?? '',
    accountHead: status.head,
    pushedSeq: status.pushedSeq,
    pulledSeq: status.pulledSeq,
    connected: status.connected,
    lastSyncAt: status.lastSyncAt,
    ...(status.lastError ? { lastError: status.lastError } : {})
  }
}

export function registerAccountLogIpc(): void {
  const store = accountLog()
  store.onAppend((ops) => broadcast(ACCOUNT_OPS_CHANNELS.appended, ops))
  if (!isPrimary) {
    replica = new AccountReplica(app.getPath('userData'), store, ids(), {
      apply: (batch) => broadcast(ACCOUNT_OPS_CHANNELS.apply, batch),
      changed: (status) => broadcast(ACCOUNT_OPS_CHANNELS.syncChanged, status),
      vaultApplied: (accountIds) => refreshMuseSessions(accountIds),
      fallbackConfig: () => {
        const settings = defaultMirrorSettings()
        return { url: String(settings.url ?? ''), token: String(settings.token ?? '') }
      }
    })
    replica.start()
    setReplicaSyncActive(replica.status().role === 'replica')
  }
  ipcMain.handle(ACCOUNT_OPS_CHANNELS.record, (_event, raw: unknown) => {
    captureLocalIds(raw)
    return store.record(inputsOf(raw))
  })
  ipcMain.handle(ACCOUNT_OPS_CHANNELS.seed, (_event, raw: unknown) => {
    captureLocalIds(raw)
    return store.seed(entriesOf(raw))
  })
  ipcMain.handle(ACCOUNT_OPS_CHANNELS.since, (_event, seq: unknown): AccountOpsPage => {
    const from = typeof seq === 'number' && Number.isFinite(seq) ? seq : 0
    return { ops: store.since(from), head: store.head() }
  })
  ipcMain.handle(ACCOUNT_OPS_CHANNELS.snapshot, (): AccountOpsSnapshot => ({
    entries: store.entries().map((entry) => {
      const localAccountId = ids().get(entry.account)
      return localAccountId ? { ...entry, localAccountId } : entry
    }),
    deleted: store.deleted(),
    head: store.head()
  }))
  ipcMain.handle(ACCOUNT_OPS_CHANNELS.syncStatus, () => syncStatus())
  ipcMain.handle(ACCOUNT_OPS_CHANNELS.syncConfigure, (_event, raw: unknown): AccountSyncStatus => {
    if (!replica) return syncStatus()
    const config = (raw ?? {}) as Partial<AccountSyncConfig>
    const status = replica.configure({
      url: typeof config.url === 'string' ? config.url : '',
      token: typeof config.token === 'string' ? config.token : '',
      enabled: config.enabled !== false
    })
    setReplicaSyncActive(status.role === 'replica')
    return status
  })
}

export function stopAccountSync(): void {
  replica?.stop()
}
