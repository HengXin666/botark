import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT_NAME = 'botark-floating-window'
const SCRIPT = `
function applyFloating(window) {
  if (!window || window.caption !== 'BotArk 任务') return
  window.keepAbove = true
  window.skipTaskbar = true
  const area = workspace.clientArea(KWin.FullArea, window)
  window.frameGeometry = {
    x: area.x + area.width - 344,
    y: area.y + 24,
    width: 320,
    height: 440
  }
}
workspace.windowList().forEach(applyFloating)
workspace.windowAdded.connect(applyFloating)
`

/**
 * KWin rules do not reliably apply to a native Wayland window that changes
 * its title after mapping. A tiny KWin script sets keepAbove directly on the
 * exact floating-window title, and also parks it at the top-right of its
 * current output. This is loaded per desktop session; no X11/wmctrl needed.
 */
export function ensureKdeFloatingWindowOnTop(): boolean {
  if (process.platform !== 'linux') return false
  const desktop = (process.env['XDG_CURRENT_DESKTOP'] || '').toLowerCase()
  if (!desktop.includes('kde') && !process.env['KDE_FULL_SESSION']) return false
  try {
    const scriptPath = join(tmpdir(), 'botark-floating-window.js')
    writeFileSync(scriptPath, SCRIPT, 'utf8')
    try {
      execFileSync(
        'qdbus6',
        ['org.kde.KWin', '/Scripting', 'org.kde.kwin.Scripting.unloadScript', SCRIPT_NAME],
        { stdio: 'ignore' }
      )
    } catch {
      // No previous instance is normal.
    }
    execFileSync(
      'qdbus6',
      ['org.kde.KWin', '/Scripting', 'org.kde.kwin.Scripting.loadScript', scriptPath, SCRIPT_NAME],
      { stdio: 'ignore' }
    )
    execFileSync('qdbus6', ['org.kde.KWin', '/Scripting', 'org.kde.kwin.Scripting.start'], {
      stdio: 'ignore'
    })
    console.info('[floating] KWin keep-above script loaded')
    return true
  } catch (error) {
    console.warn('[floating] cannot install KWin script:', error instanceof Error ? error.message : error)
    return false
  }
}
