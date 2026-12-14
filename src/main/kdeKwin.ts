import { execFile } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { FLOATING_WINDOW_TITLE } from '../shared/floatingTasks'

const FLOATING_SCRIPT = 'botark-floating-window'
const ACTIVATE_SCRIPT = 'botark-activate'
const ACTIVATE_UNLOAD_MS = 1500

export function isKdeSession(env: NodeJS.ProcessEnv = process.env): boolean {
  if (process.platform !== 'linux') return false
  const desktop = (env['XDG_CURRENT_DESKTOP'] || '').toLowerCase()
  return desktop.includes('kde') || Boolean(env['KDE_FULL_SESSION'])
}

export function isWaylandSession(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['XDG_SESSION_TYPE'] === 'wayland' || Boolean(env['WAYLAND_DISPLAY'])
}

/**
 * KWin script that keeps the floating window above others. It parks the
 * window top-right the first time and restores the last dragged geometry
 * every time the window is mapped again, since hide/show unmaps it on Wayland.
 * The window never keeps keyboard focus: Wayland ignores showInactive, so
 * activation is handed straight back to the window the user was in.
 */
export function floatingWindowScript(title: string = FLOATING_WINDOW_TITLE): string {
  return `
let placed = null
let lastOther = null
function isFloating(window) {
  return Boolean(window) && window.caption === ${JSON.stringify(title)}
}
if (!isFloating(workspace.activeWindow)) lastOther = workspace.activeWindow
workspace.windowActivated.connect(function (window) {
  if (!window) return
  if (!isFloating(window)) {
    lastOther = window
    return
  }
  if (lastOther && workspace.windowList().indexOf(lastOther) >= 0 && !lastOther.minimized) {
    workspace.activeWindow = lastOther
  }
})
function applyFloating(window) {
  if (!isFloating(window)) return
  window.keepAbove = true
  window.skipTaskbar = true
  window.skipPager = true
  if (placed) {
    window.frameGeometry = placed
  } else {
    const area = workspace.clientArea(KWin.PlacementArea, window)
    window.frameGeometry = {
      x: area.x + area.width - window.frameGeometry.width - 24,
      y: area.y + 24,
      width: window.frameGeometry.width,
      height: window.frameGeometry.height
    }
  }
  window.frameGeometryChanged.connect(function () {
    const g = window.frameGeometry
    placed = { x: g.x, y: g.y, width: g.width, height: g.height }
  })
}
workspace.windowList().forEach(applyFloating)
workspace.windowAdded.connect(applyFloating)
`
}

/**
 * One-shot KWin script that activates this process's main window. KWin's
 * focus-stealing prevention ignores win.focus() on Wayland when the request
 * has no xdg-activation token (a notification click has none); a script
 * runs inside the compositor and is not subject to it.
 */
export function activateWindowScript(pid: number, excludeTitle: string = FLOATING_WINDOW_TITLE): string {
  return `
workspace.windowList().forEach(function (window) {
  if (window.pid !== ${pid} || window.caption === ${JSON.stringify(excludeTitle)} || window.skipTaskbar) return
  if (window.minimized) window.minimized = false
  workspace.activeWindow = window
})
`
}

function qdbus(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('qdbus6', ['org.kde.KWin', '/Scripting', ...args], { timeout: 3000 }, (error) =>
      error ? reject(error) : resolve()
    )
  })
}

async function runScript(name: string, source: string): Promise<void> {
  const path = join(tmpdir(), `${name}-${process.pid}.js`)
  writeFileSync(path, source, 'utf8')
  await qdbus(['org.kde.kwin.Scripting.unloadScript', name]).catch(() => undefined)
  await qdbus(['org.kde.kwin.Scripting.loadScript', path, name])
  await qdbus(['org.kde.kwin.Scripting.start'])
}

export async function ensureKdeFloatingWindowOnTop(): Promise<boolean> {
  if (!isKdeSession()) return false
  try {
    await runScript(FLOATING_SCRIPT, floatingWindowScript())
    console.info('[floating] KWin keep-above script loaded')
    return true
  } catch (error) {
    console.warn('[floating] cannot install KWin script:', error instanceof Error ? error.message : error)
    return false
  }
}

/** Raise and focus this process's main window through KWin on a KDE Wayland session. */
export async function activateMainWindowOnKde(): Promise<boolean> {
  if (!isKdeSession() || !isWaylandSession()) return false
  try {
    await runScript(ACTIVATE_SCRIPT, activateWindowScript(process.pid))
    setTimeout(() => {
      void qdbus(['org.kde.kwin.Scripting.unloadScript', ACTIVATE_SCRIPT]).catch(() => undefined)
    }, ACTIVATE_UNLOAD_MS).unref()
    return true
  } catch (error) {
    console.warn('[window] KWin activation failed:', error instanceof Error ? error.message : error)
    return false
  }
}
