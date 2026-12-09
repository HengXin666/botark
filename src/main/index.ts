import { existsSync, unlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { app, BrowserWindow, ipcMain, Menu, nativeImage, screen, shell, Tray } from 'electron'
import { attachWebViewManager, registerWebViewIpc } from './webViewIpc'
import { attachMuseSessionManager, disposeAllMuseManagers, registerMuseIpc } from './muse/museIpc'
import { registerUpdaterIpc, startAutoUpdater } from './updater'
import { registerGrokIpc } from './grok/grokIpc'
import { stopGrokAccountWatch } from './grok/grokWatchManager'
import { registerHarkIpc } from './hark/harkIpc'
import { cancelHarkWatch } from './hark/harkClient'
import { unwatchAllHarkActivity } from './hark/harkActivityMonitor'
import { unwatchAllHarkStatuses } from './hark/harkStatusMonitor'
import { registerDotIpc } from './dot/dotIpc'
import { closeCelsiusWatcher } from './dot/dotClient'
import { registerHermesIpc } from './hermes/hermesIpc'
import { cancelAllHermesRuns } from './hermes/hermesClient'
import { registerAntigravityIpc } from './antigravity/antigravityIpc'
import { cancelAllAntigravityRuns } from './antigravity/antigravityClient'
import { registerMobileSyncIpc, stopMobileSyncServer } from './mobileSync/mobileSyncIpc'
import { applyAllStoredProxies, lookupProxyCredentials, purgeBlockedProxyPool } from './muse/accountProxy'
import { syncUrPool, urPoolSubUrl } from './muse/urPool'
import { persistMihomoBindings, restoreMihomoFromFile, stopMihomo } from './muse/mihomoManager'
import { hardenVaultFilePermissions, registerVaultIpc } from './securityVault'
import { registerWorkspaceIpc, stopWorkspaces } from './mcp/hub'
import { registerWorkspacePortalIpc, stopWorkspacePortals } from './mcp/workspacePortal'
import { captureIpcHandlers, startWebGateway, stopWebGateway } from './web/webGateway'
import { registerApiKeyIpc } from './apiKeys/apiKeyIpc'
import { ensureKdeFloatingWindowOnTop } from './kdeFloatingWindowRule'
import { FLOATING_TASK_OPEN_CHANNEL, type FloatingTaskTarget } from '../shared/floatingTasks'

app.setName('BotArk')
const WEB_MODE = process.env['BOTARK_WEB'] === '1' || process.argv.includes('--web')
const configuredDataDir = process.env['BOTARK_DATA_DIR']?.trim()
app.setPath(
  'userData',
  configuredDataDir
    ? resolve(configuredDataDir)
    : join(app.getPath('appData'), WEB_MODE ? 'botark-web' : 'botark')
)
if (WEB_MODE) app.disableHardwareAcceleration()

const isMac = process.platform === 'darwin'
const isLinux = process.platform === 'linux'
let mainWindow: BrowserWindow | null = null
let floatingWindow: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let pendingFloatingTask: FloatingTaskTarget | null = null

// Linux compositor/GPU tuning. Electron chooses X11/Wayland before this module
// runs; use ELECTRON_OZONE_PLATFORM_HINT=x11|wayland to override it.
if (isLinux) {
  const waylandSession =
    process.env['XDG_SESSION_TYPE'] === 'wayland' || Boolean(process.env['WAYLAND_DISPLAY'])
  if (waylandSession) {
    app.commandLine.appendSwitch('enable-wayland-ime')
    app.commandLine.appendSwitch('wayland-text-input-version', '3')
  }
  // Rasterize on the GPU and avoid a CPU copy for full-screen surfaces.
  app.commandLine.appendSwitch('enable-gpu-rasterization')
  app.commandLine.appendSwitch('enable-zero-copy')
  // Opt-in VA-API: safe on Mesa, but some proprietary drivers still crash.
  if (process.env['BOTARK_LINUX_VAAPI'] === '1') {
    app.commandLine.appendSwitch('enable-features', 'VaapiVideoDecoder,VaapiVideoEncoder')
  }
}

// Seamless upgrade from legacy "bothub" userData directory: if an existing user
// already has accounts/sessions in Application Support/bothub and no new botark
// directory yet, preserve their exact userData directory automatically.
try {
  const appData = app.getPath('appData')
  const newUserData = join(appData, 'botark')
  const legacyUserData = join(appData, 'bothub')
  if (!WEB_MODE && !existsSync(newUserData) && existsSync(legacyUserData)) {
    app.setPath('userData', legacyUserData)
  }
} catch {
  /* ignore */
}

// Two instances share userData and race on every JSON store and on
// Chromium's profile; hand the second launch over to the first.
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
    if (Array.isArray(argv) && argv.includes('--open-grok-login')) {
      void mainWindow.webContents
        .executeJavaScript("window.dispatchEvent(new CustomEvent('bothub:open-grok-login'))")
        .catch(() => undefined)
    }
  })
}

// A stray rejection or transient socket error in a timer/proxy/IPC handler
// should be logged cleanly instead of crashing the whole desktop workspace.
process.on('unhandledRejection', (reason) => {
  const text = reason instanceof Error ? `${reason.name}: ${reason.message}` : typeof reason
  console.error('[bothub] unhandled rejection:', text.slice(0, 300))
})
process.on('uncaughtException', (error) => {
  console.error('[bothub] uncaught exception:', `${error.name}: ${error.message}`.slice(0, 300))
})

/**
 * In web mode the browser is the visible UI. This hidden window only exists
 * to own WebContentsViews (Muse/Hark login partitions) and to give every
 * ipcMain handler a real sender/event identity.
 */
function createHostWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    title: 'BotArk Web Host',
    backgroundColor: '#ffffff',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The hidden host keeps IPC and platform views alive while the user is
      // in another window; throttling it stalls pushed sync frames.
      backgroundThrottling: false
    }
  })

  const views = attachWebViewManager(win)
  attachMuseSessionManager(win, views)

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[botark-web] host renderer gone:', details.reason, 'exitCode=', details.exitCode)
  })

  // No UI is loaded here; about:blank is enough for IPC dispatch.
  void win.loadURL('about:blank')
  return win
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1080,
    minHeight: 620,
    show: false,
    title: 'BotArk',
    backgroundColor: '#f7f7f8',
    autoHideMenuBar: true,
    ...(isMac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 18, y: 28 } } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Hark pushes live transcript frames over IPC for the open project. Do
      // not let Chromium freeze the renderer when the window loses focus.
      backgroundThrottling: false
    }
  })

  // Embedded platform web sessions (hidden until the renderer attaches one).
  const views = attachWebViewManager(win)
  attachMuseSessionManager(win, views)

  win.once('ready-to-show', () => win.show())
  win.webContents.once('did-finish-load', () => {
    if (!pendingFloatingTask || win.isDestroyed()) return
    win.webContents.send(FLOATING_TASK_OPEN_CHANNEL, pendingFloatingTask)
    pendingFloatingTask = null
  })

  // macOS: the red button hides the window instead of destroying it. A
  // re-created window used to start a second Muse session manager while the
  // old one kept its timers and gateways running (one leak per reopen).
  win.on('close', (event) => {
    if (isMac && !quitting) {
      event.preventDefault()
      // Hiding a fullscreen window leaves an empty black Space behind.
      if (win.isFullScreen()) {
        win.once('leave-full-screen', () => win.hide())
        win.setFullScreen(false)
      } else {
        win.hide()
      }
    }
  })
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
    if (floatingWindow && !floatingWindow.isDestroyed()) floatingWindow.close()
  })

  // Never open new Electron windows from the renderer; hand http(s) links to the OS.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  // The app is a single page: block navigations (e.g. a file dropped onto the
  // window) that would replace the UI. Reloads are not affected.
  win.webContents.on('will-navigate', (event) => event.preventDefault())

  // Self-heal if Chromium's renderer process crashes or runs out of memory.
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[bothub] renderer gone:', details.reason, 'exitCode=', details.exitCode)
    if (!quitting && !win.isDestroyed() && details.reason !== 'clean-exit') {
      setTimeout(() => {
        if (!quitting && !win.isDestroyed()) win.webContents.reload()
      }, 600)
    }
  })
  win.on('unresponsive', () => {
    console.warn('[bothub] main window became unresponsive')
  })

  const wantGrokLogin = process.argv.includes('--open-grok-login')
  const harkMarker = join(app.getPath('userData'), 'hark-pool-sync.json')
  const wantHarkSync = process.argv.includes('--hark-pool-sync') || existsSync(harkMarker)
  if (existsSync(harkMarker)) {
    try {
      unlinkSync(harkMarker)
    } catch {
      /* one-shot marker, best effort */
    }
  }
  const query: Record<string, string> = {}
  if (wantGrokLogin) query.openGrokLogin = '1'
  if (wantHarkSync) query.harkPoolSync = '1'
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devUrl) {
    const search = new URLSearchParams(query).toString()
    const targetUrl = search ? `${devUrl}${devUrl.includes('?') ? '&' : '?'}${search}` : devUrl
    void win.loadURL(targetUrl)
  } else {
    void win.loadFile(
      join(__dirname, '../renderer/index.html'),
      Object.keys(query).length > 0 ? { query } : undefined
    )
  }

  return win
}

function focusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow()
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

/** Bring the workspace forward and ask the renderer to open the task's conversation. */
function sendFloatingTaskToMain(target: FloatingTaskTarget): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.webContents.isLoadingMainFrame()) {
    pendingFloatingTask = target
    return
  }
  mainWindow.webContents.send(FLOATING_TASK_OPEN_CHANNEL, target)
}

/** Small always-on-top task window for the Linux desktop workspace. */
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
    title: 'BotArk 任务',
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
    win.setTitle('BotArk 任务')
  })
  win.on('close', (event) => {
    if (!quitting) {
      event.preventDefault()
      win.hide()
      tray?.setContextMenu(buildTrayMenu())
    }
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
  if (!floatingWindow || floatingWindow.isDestroyed()) floatingWindow = createFloatingWindow()
  if (floatingWindow.isMinimized()) floatingWindow.restore()
  floatingWindow.showInactive()
  floatingWindow.setAlwaysOnTop(true, 'screen-saver')
  tray?.setContextMenu(buildTrayMenu())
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

function buildTrayMenu(): Menu {
  const visible = Boolean(floatingWindow && !floatingWindow.isDestroyed() && floatingWindow.isVisible())
  return Menu.buildFromTemplate([
    {
      label: visible ? '隐藏任务窗' : '显示任务窗',
      click: () => {
        if (visible) {
          floatingWindow?.hide()
          tray?.setContextMenu(buildTrayMenu())
        } else {
          showFloatingWindow()
        }
      }
    },
    { label: '打开工作区', click: () => focusMainWindow() },
    { type: 'separator' },
    { label: '退出 BotArk', click: () => app.quit() }
  ])
}

function createTray(): void {
  if (tray) return
  try {
    tray = new Tray(trayIcon())
    tray.setToolTip('BotArk 任务')
    tray.setContextMenu(buildTrayMenu())
    tray.on('click', () => {
      if (floatingWindow && !floatingWindow.isDestroyed() && floatingWindow.isVisible()) {
        floatingWindow.hide()
        tray?.setContextMenu(buildTrayMenu())
      } else {
        showFloatingWindow()
      }
    })
  } catch (error) {
    console.warn('[floating] tray unavailable:', error instanceof Error ? error.message : error)
  }
}

app.on('before-quit', () => {
  quitting = true
  if (floatingWindow && !floatingWindow.isDestroyed()) floatingWindow.close()
  stopGrokAccountWatch('*')
  closeCelsiusWatcher('*')
  cancelHarkWatch('*')
  unwatchAllHarkActivity()
  unwatchAllHarkStatuses()
  cancelAllHermesRuns('*')
  cancelAllAntigravityRuns('*')
  void stopWebGateway()
  void stopMobileSyncServer()
  void stopWorkspaces()
  void stopWorkspacePortals()
  disposeAllMuseManagers()
  persistMihomoBindings()
  stopMihomo()
})

app.on('login', (event, _webContents, _request, authInfo, callback) => {
  if (!authInfo.isProxy) return
  const cred = lookupProxyCredentials(authInfo.host || '', Number(authInfo.port) || 0)
  if (cred) { event.preventDefault(); callback(cred.username, cred.password); return }
  // Unmatched proxy auth must not leak credentials or fall open.
  event.preventDefault()
  callback('', '')
})

app.whenReady().then(async () => {
  if (!gotLock) return
  hardenVaultFilePermissions()
  await purgeBlockedProxyPool().catch((error) => console.warn('[proxy] blocked-node purge failed:', error))
  // Before any partition loads: otherwise the first requests go direct.
  await Promise.race([applyAllStoredProxies(), new Promise((r) => setTimeout(r, 5_000))])
  void syncUrPool()
    .then((result) => {
      if (result.configured) console.info('[ur-pool] startup sync:', result.imported, '/', result.total)
    })
    .catch((error) => console.warn('[ur-pool] startup sync failed:', error))
  const urSyncIntervalMs = Number(process.env['UR_POOL_SYNC_INTERVAL_MS'] || '600000')
  if (urPoolSubUrl() && Number.isFinite(urSyncIntervalMs) && urSyncIntervalMs >= 60_000) {
    setInterval(() => {
      void syncUrPool()
        .then((result) => {
          if (result.configured) console.info('[ur-pool] periodic sync:', result.imported, '/', result.total)
        })
        .catch((error) => console.warn('[ur-pool] periodic sync failed:', error))
    }, urSyncIntervalMs).unref()
  }
  void restoreMihomoFromFile()
  if (WEB_MODE) captureIpcHandlers()
  registerWebViewIpc()
  registerMuseIpc()
  if (!WEB_MODE) registerUpdaterIpc()
  registerGrokIpc()
  registerHarkIpc()
  registerDotIpc()
  registerHermesIpc()
  registerAntigravityIpc()
  registerMobileSyncIpc()
  registerVaultIpc()
  registerApiKeyIpc()
  registerWorkspaceIpc(() => mainWindow)
  registerWorkspacePortalIpc(() => mainWindow)
  ipcMain.handle('bothub:floating:focus', (_event, target?: FloatingTaskTarget) => {
    focusMainWindow()
    if (target?.botId) sendFloatingTaskToMain(target)
    return true
  })
  mainWindow = WEB_MODE ? createHostWindow() : createMainWindow()
  if (!WEB_MODE) {
    ensureKdeFloatingWindowOnTop()
    floatingWindow = createFloatingWindow()
    createTray()
  }
  if (WEB_MODE) {
    try {
      await startWebGateway(mainWindow)
    } catch (error) {
      console.error('[web] failed to start gateway:', error)
      app.quit()
      return
    }
  } else {
    startAutoUpdater()
  }

  app.on('activate', () => {
    if (WEB_MODE) {
      if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createHostWindow()
      return
    }
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show()
    else mainWindow = createMainWindow()
    if (!floatingWindow || floatingWindow.isDestroyed()) floatingWindow = createFloatingWindow()
  })
})

app.on('window-all-closed', () => {
  if (!isMac) app.quit()
})
