import { app, BrowserWindow, ipcMain } from 'electron'
import {
  ACCOUNT_OPS_CHANNELS,
  parseAccountOpInput,
  type AccountEntry,
  type AccountOpInput,
  type AccountOpsPage
} from '@shared/accountOps'
import { AccountLog } from './accountLogStore'

let log: AccountLog | null = null

export function accountLog(): AccountLog {
  log ??= new AccountLog(app.getPath('userData'))
  return log
}

function inputsOf(raw: unknown): AccountOpInput[] {
  return Array.isArray(raw) ? raw.map(parseAccountOpInput).filter((row): row is AccountOpInput => row !== null) : []
}

function entriesOf(raw: unknown): AccountEntry[] {
  return inputsOf(Array.isArray(raw) ? raw.map((row) => ({ ...(row as object), op: 'add' })) : []).map(
    ({ account, platformId, handle, name }) => ({ account, platformId, handle, name })
  )
}

export function registerAccountLogIpc(): void {
  const store = accountLog()
  store.onAppend((ops) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(ACCOUNT_OPS_CHANNELS.appended, ops)
    }
  })
  ipcMain.handle(ACCOUNT_OPS_CHANNELS.record, (_event, raw: unknown) => store.record(inputsOf(raw)))
  ipcMain.handle(ACCOUNT_OPS_CHANNELS.seed, (_event, raw: unknown) => store.seed(entriesOf(raw)))
  ipcMain.handle(ACCOUNT_OPS_CHANNELS.since, (_event, seq: unknown): AccountOpsPage => {
    const from = typeof seq === 'number' && Number.isFinite(seq) ? seq : 0
    return { ops: store.since(from), head: store.head() }
  })
}
