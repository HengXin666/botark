import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getAppPath: () => '/nonexistent' } }))

import { desktopEntry } from './desktopIntegration'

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
