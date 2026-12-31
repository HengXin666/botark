/**
 * On KDE, Chromium gives every Session its own system-proxy watcher: an
 * inotify instance on ~/.config, ~/.config/kdedefaults and /etc/xdg, kept until
 * the process exits because Electron never frees a Session. One partition per
 * account made ~700 of them, against fs.inotify.max_user_instances (1024),
 * which every program of the same user shares.
 *
 * Chromium picks that watcher from XDG_CURRENT_DESKTOP while the session is
 * created, so name a desktop it has no watcher for during creation only. Such a
 * session reads the system proxy from http_proxy / https_proxy / all_proxy,
 * which a KDE session exports with the same proxy.
 */

type Env = Record<string, string | undefined>
type SessionModule = { fromPartition: (...args: never[]) => unknown }

const DESKTOP_WITHOUT_WATCHER = 'LXQt'

export function isKdeDesktop(env: Env): boolean {
  return (env['XDG_CURRENT_DESKTOP'] ?? '').split(':').some((value) => value.trim() === 'KDE')
}

export function skipKdeProxyWatcher(session: SessionModule, env: Env = process.env, platform = process.platform): void {
  if (platform !== 'linux') return
  const fromPartition = session.fromPartition.bind(session)
  session.fromPartition = ((...args: never[]) => {
    const desktop = env['XDG_CURRENT_DESKTOP']
    if (desktop === undefined || !isKdeDesktop(env)) return fromPartition(...args)
    env['XDG_CURRENT_DESKTOP'] = DESKTOP_WITHOUT_WATCHER
    try {
      return fromPartition(...args)
    } finally {
      env['XDG_CURRENT_DESKTOP'] = desktop
    }
  }) as SessionModule['fromPartition']
}
