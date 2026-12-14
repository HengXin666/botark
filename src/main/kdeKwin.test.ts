import { describe, expect, it } from 'vitest'
import { activateWindowScript, floatingWindowScript, isKdeSession, isWaylandSession } from './kdeKwin'

describe('kdeKwin', () => {
  it('detects KDE and Wayland sessions from the environment', () => {
    expect(isKdeSession({ XDG_CURRENT_DESKTOP: 'KDE' })).toBe(process.platform === 'linux')
    expect(isKdeSession({ XDG_CURRENT_DESKTOP: 'GNOME' })).toBe(false)
    expect(isWaylandSession({ XDG_SESSION_TYPE: 'wayland' })).toBe(true)
    expect(isWaylandSession({ XDG_SESSION_TYPE: 'x11' })).toBe(false)
  })

  it('activates only the main window of the given process', () => {
    const script = activateWindowScript(4242, 'BotArk 任务')
    expect(script).toContain('window.pid !== 4242')
    expect(script).toContain('"BotArk 任务"')
    expect(script).toContain('workspace.activeWindow = window')
  })

  it('keeps the floating window above and restores its last geometry', () => {
    const script = floatingWindowScript('BotArk 任务')
    expect(script).toContain('window.keepAbove = true')
    expect(script).toContain('if (placed)')
    expect(script).toContain('frameGeometryChanged.connect')
    expect(script).toContain('workspace.activeWindow = lastOther')
  })
})
