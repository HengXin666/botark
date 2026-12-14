import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, Menu, nativeImage, screen, shell, Tray } from 'electron'
import { ensureKdeFloatingWindowOnTop } from './kdeKwin'
import {
  FLOATING_TASK_FOCUS_CHANNEL,
  FLOATING_TASKS_PUBLISH_CHANNEL,
  FLOATING_TASKS_SNAPSHOT_CHANNEL,
  FLOATING_TASKS_UPDATE_CHANNEL,
  FLOATING_WINDOW_TITLE,
  parseFloatingTasks,
  type FloatingTask,
  type FloatingTaskTarget
} from '../shared/floatingTasks'

export interface FloatingHost {
  isQuitting(): boolean
  focusMain(): void
  openTask(target: FloatingTaskTarget): void
}

let host: FloatingHost | null = null
let floatingWindow: BrowserWindow | null = null
let tray: Tray | null = null
let latest: FloatingTask[] = []

function alive(win: BrowserWindow | null): win is BrowserWindow {
  return Boolean(win && !win.isDestroyed())
}

function createFloatingWindow(): BrowserWindow {
  const area = screen.getPrimaryDisplay().workArea
  const width = 320
  const height = 440
  const win = new BrowserWindow({
    width,
    height,
    x: area.x + area.width - width - 24,
    y: area.y + 24,
    minWidth: 260,
    minHeight: 220,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: true,
    movable: true,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: true,
    title: FLOATING_WINDOW_TITLE,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  })
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  win.on('page-title-updated', (event) => {
    event.preventDefault()
    win.setTitle(FLOATING_WINDOW_TITLE)
  })
  win.on('close', (event) => {
    if (host?.isQuitting()) return
    event.preventDefault()
    win.hide()
    refreshTrayMenu()
  })
  win.once('ready-to-show', () => {
    win.showInactive()
    win.setAlwaysOnTop(true, 'screen-saver')
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.on('closed', () => {
    if (floatingWindow === win) floatingWindow = null
  })
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devUrl) {
    const sep = devUrl.includes('?') ? '&' : '?'
    void win.loadURL(`${devUrl}${sep}floating=1`)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), { query: { floating: '1' } })
  }
  return win
}

function showFloatingWindow(): void {
  if (!alive(floatingWindow)) floatingWindow = createFloatingWindow()
  if (floatingWindow.isMinimized()) floatingWindow.restore()
  floatingWindow.showInactive()
  floatingWindow.setAlwaysOnTop(true, 'screen-saver')
  refreshTrayMenu()
}

function toggleFloatingWindow(): void {
  if (alive(floatingWindow) && floatingWindow.isVisible()) {
    floatingWindow.hide()
    refreshTrayMenu()
  } else {
    showFloatingWindow()
  }
}

function trayIcon(): Electron.NativeImage {
  const candidates = [
    join(process.resourcesPath, 'icon.png'),
    join(__dirname, '../../build/icon.png'),
    join(app.getAppPath(), 'build/icon.png')
  ]
  for (const path of candidates) {
    const image = nativeImage.createFromPath(path)
    if (!image.isEmpty()) return image
  }
  return nativeImage.createEmpty()
}

function refreshTrayMenu(): void {
  if (!tray) return
  const visible = alive(floatingWindow) && floatingWindow.isVisible()
  const working = latest.filter((task) => task.state === 'working').length
  tray.setToolTip(working > 0 ? `BotArk · ${working} 个任务进行中` : 'BotArk')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: visible ? '隐藏任务窗' : '显示任务窗', click: toggleFloatingWindow },
      { label: '打开工作区', click: () => host?.focusMain() },
      { type: 'separator' },
      { label: '退出 BotArk', click: () => app.quit() }
    ])
  )
}

function createTray(): void {
  if (tray) return
  try {
    tray = new Tray(trayIcon())
    tray.on('click', toggleFloatingWindow)
    refreshTrayMenu()
  } catch (error) {
    console.warn('[floating] tray unavailable:', error instanceof Error ? error.message : error)
  }
}

function publish(raw: unknown): void {
  const next = parseFloatingTasks(raw)
  const changedCount =
    next.filter((task) => task.state === 'working').length !==
    latest.filter((task) => task.state === 'working').length
  latest = next
  if (alive(floatingWindow)) floatingWindow.webContents.send(FLOATING_TASKS_UPDATE_CHANNEL, latest)
  if (changedCount) refreshTrayMenu()
}

/** Register the floating task IPC. The desktop also gets the window and tray. */
export function registerFloatingWindow(nextHost: FloatingHost, withWindow: boolean): void {
  host = nextHost
  ipcMain.handle(FLOATING_TASK_FOCUS_CHANNEL, (_event, target?: FloatingTaskTarget) => {
    nextHost.focusMain()
    if (target?.botId) nextHost.openTask(target)
    return true
  })
  ipcMain.on(FLOATING_TASKS_PUBLISH_CHANNEL, (_event, tasks: unknown) => publish(tasks))
  ipcMain.handle(FLOATING_TASKS_SNAPSHOT_CHANNEL, () => latest)
  if (!withWindow) return
  void ensureKdeFloatingWindowOnTop()
  floatingWindow = createFloatingWindow()
  createTray()
}

export function ensureFloatingWindow(): void {
  if (!alive(floatingWindow)) floatingWindow = createFloatingWindow()
}

export function closeFloatingWindow(): void {
  if (alive(floatingWindow)) floatingWindow.close()
}
