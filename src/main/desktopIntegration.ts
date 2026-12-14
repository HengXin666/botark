import { app, nativeImage } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const DESKTOP_ID = 'botark'

export function appIconPath(): string | undefined {
  const candidates = [
    join(process.resourcesPath, 'icon.png'),
    join(__dirname, '../../build/icon.png'),
    join(app.getAppPath(), 'build/icon.png')
  ]
  return candidates.find((path) => existsSync(path))
}

export function desktopEntry(execPath: string): string {
  const exec = `"${execPath.replace(/(["`$\\])/g, '\\$1')}" %U`
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=BotArk',
    'GenericName=AI Agent Workspace',
    'Comment=All your personal AI agents in one desktop workspace',
    `Exec=${exec}`,
    `Icon=${DESKTOP_ID}`,
    `StartupWMClass=${DESKTOP_ID}`,
    'StartupNotify=true',
    'Terminal=false',
    'Categories=Utility;Development;',
    'Keywords=AI;agent;chat;Grok;ChatGPT;Muse;Hark;Hermes;Antigravity;',
    ''
  ].join('\n')
}

function writeIfChanged(path: string, data: Buffer | string): void {
  const next = typeof data === 'string' ? Buffer.from(data) : data
  if (existsSync(path)) {
    const digest = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
    if (digest(readFileSync(path)) === digest(next)) return
  }
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, next)
  renameSync(tmp, path)
}

/**
 * KDE and GNOME on Wayland look up the window icon by app_id ("botark"), so a
 * desktop file with that id must exist. An AppImage installs none, so write
 * one that points at the running AppImage (or the stable symlink to it).
 */
export function installDesktopIntegration(): void {
  const appImage = process.env['APPIMAGE']
  if (process.platform !== 'linux' || !appImage) return
  try {
    const dataHome = process.env['XDG_DATA_HOME'] || join(homedir(), '.local/share')
    const stable = join(dirname(appImage), 'BotArk.AppImage')
    const execPath = existsSync(stable) ? stable : appImage
    const icon = appIconPath()
    if (icon) {
      const png = nativeImage.createFromPath(icon).resize({ width: 512, height: 512, quality: 'best' }).toPNG()
      writeIfChanged(join(dataHome, 'icons/hicolor/512x512/apps', `${DESKTOP_ID}.png`), png)
    }
    writeIfChanged(join(dataHome, 'applications', `${DESKTOP_ID}.desktop`), desktopEntry(execPath))
  } catch (error) {
    console.warn('[desktop] could not install desktop entry:', error instanceof Error ? error.message : error)
  }
}
