import { app, BrowserWindow, ipcMain } from 'electron'
import { SESSION_ORIGIN_CHANNELS, type SessionOrigin } from '@shared/sessionOrigin'
import { SessionOriginStore } from './sessionOriginStore'

let store: SessionOriginStore | null = null
let registered = false

/** 进程内唯一的会话来源表; REST (web / 桌面本地 API) 与界面共用 */
export function getSessionOriginStore(): SessionOriginStore {
  if (!store) store = new SessionOriginStore(app.getPath('userData'))
  return store
}

function broadcast(origins: SessionOrigin[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(SESSION_ORIGIN_CHANNELS.changed, origins)
  }
}

export function registerSessionOriginIpc(): void {
  if (registered) return
  registered = true
  const origins = getSessionOriginStore()
  origins.onChange(broadcast)
  ipcMain.handle(SESSION_ORIGIN_CHANNELS.list, async (): Promise<SessionOrigin[]> => origins.list())
  ipcMain.handle(SESSION_ORIGIN_CHANNELS.markUi, async (_event, accountId: unknown, sessionId: unknown): Promise<void> => {
    if (typeof accountId !== 'string' || typeof sessionId !== 'string' || !accountId || !sessionId) return
    origins.markUi(accountId, sessionId)
  })
}
