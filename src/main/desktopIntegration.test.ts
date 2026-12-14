import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getAppPath: () => '/nonexistent' } }))

import { desktopEntry, notifyDesktop } from './desktopIntegration'

describe('desktopEntry', () => {
  it('matches the Wayland app_id and quotes the AppImage path', () => {
    const entry = desktopEntry('/home/hx/Apps/BotArk.AppImage')
    expect(entry).toContain('Exec="/home/hx/Apps/BotArk.AppImage" %U')
    expect(entry).toContain('Icon=botark')
    expect(entry).toContain('StartupWMClass=botark')
  })

  it('escapes shell-special characters in the path', () => {
    expect(desktopEntry('/a "b"/$x.AppImage')).toContain('Exec="/a \\"b\\"/\\$x.AppImage" %U')
  })
})

describe('notifyDesktop', () => {
  it('rebuilds the KDE service cache before asking every icon group to reload', () => {
    const calls: string[] = []
    const run = vi.fn((cmd: string, args: readonly string[]) => {
      calls.push([cmd, ...args].join(' '))
      return {} as never
    })
    notifyDesktop(run as never)
    expect(calls[0]).toBe('kbuildsycoca6')
    expect(calls.slice(1)).toHaveLength(6)
    expect(calls[1]).toBe('dbus-send --session --type=signal /KIconLoader org.kde.KIconLoader.iconChanged int32:0')
  })
})
