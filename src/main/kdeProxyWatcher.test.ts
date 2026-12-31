import { describe, expect, it } from 'vitest'
import { skipKdeProxyWatcher } from './kdeProxyWatcher'

function fakeSession(env: Record<string, string | undefined>) {
  const seen: Array<string | undefined> = []
  const session = {
    fromPartition(partition: string): { partition: string } {
      seen.push(env['XDG_CURRENT_DESKTOP'])
      if (partition === 'boom') throw new Error('boom')
      return { partition }
    }
  }
  return { session, seen }
}

describe('skipKdeProxyWatcher', () => {
  it('creates sessions under a desktop without a proxy watcher on KDE, then restores it', () => {
    const env: Record<string, string | undefined> = { XDG_CURRENT_DESKTOP: 'KDE' }
    const { session, seen } = fakeSession(env)
    skipKdeProxyWatcher(session, env, 'linux')

    expect(session.fromPartition('persist:a')).toEqual({ partition: 'persist:a' })
    expect(() => session.fromPartition('boom')).toThrow('boom')
    expect(seen).toEqual(['LXQt', 'LXQt'])
    expect(env['XDG_CURRENT_DESKTOP']).toBe('KDE')
  })

  it('matches KDE inside a colon list', () => {
    const env: Record<string, string | undefined> = { XDG_CURRENT_DESKTOP: 'ubuntu:KDE' }
    const { session, seen } = fakeSession(env)
    skipKdeProxyWatcher(session, env, 'linux')
    session.fromPartition('persist:a')
    expect(seen).toEqual(['LXQt'])
    expect(env['XDG_CURRENT_DESKTOP']).toBe('ubuntu:KDE')
  })

  it('leaves other desktops and platforms alone', () => {
    for (const [desktop, platform] of [
      ['GNOME', 'linux'],
      [undefined, 'linux'],
      ['KDE', 'darwin']
    ] as const) {
      const env: Record<string, string | undefined> = { XDG_CURRENT_DESKTOP: desktop }
      const { session, seen } = fakeSession(env)
      skipKdeProxyWatcher(session, env, platform)
      session.fromPartition('persist:a')
      expect(seen).toEqual([desktop])
    }
  })
})
