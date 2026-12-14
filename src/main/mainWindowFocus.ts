import type { BrowserWindow } from 'electron'
import { activateMainWindowOnKde } from './kdeKwin'

let focuser: (() => void) | null = null

/** index.ts owns the main window; other modules raise it through this hook. */
export function setMainWindowFocuser(fn: () => void): void {
  focuser = fn
}

export function focusMainWindow(): void {
  focuser?.()
}

/** Restore, show and focus a window, and ask KWin to activate it on KDE Wayland. */
export function raiseWindow(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  void activateMainWindowOnKde()
}
