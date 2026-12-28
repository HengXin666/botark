import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { WebContentsViewManager } from '../webContentsViewManager'
import { MuseSessionManager } from './museSessionManager'

const mocks = vi.hoisted(() => ({
  applyProxy: vi.fn(),
  getCookies: vi.fn(),
  removeCookie: vi.fn(),
  setCookie: vi.fn(),
  flushStore: vi.fn(),
  clearStorageData: vi.fn(),
  fetch: vi.fn(),
  partition: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  BrowserWindow: vi.fn(),
  Notification: { isSupported: () => false },
  session: { fromPartition: mocks.partition },
  shell: {}
}))
vi.mock('../proxy/accountProxy', () => ({
  applyProxyToPartition: mocks.applyProxy,
  createProxyAgent: vi.fn().mockResolvedValue(undefined),
  releaseProxyPoolAccount: vi.fn()
}))
vi.mock('../webContentsViewManager', () => ({
  partitionForAccount: (id: string) => `persist:${id}`,
  webViewId: (botId: string, accountId: string) => `${botId}::${accountId}`,
  WebContentsViewManager: vi.fn(),
  cleanEmbeddedUserAgent: (ua: string) => ua
}))

function hatch(value: string) {
  return { name: 'hatch_sess', value, domain: 'muse.ai', path: '/', secure: true }
}

function json(status: number, body: unknown, contentType = 'application/json'): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': contentType }
  })
}

describe('Muse session auth verification', () => {
  let manager: MuseSessionManager
  let cookies: EventEmitter & {
    get: typeof mocks.getCookies
    remove: typeof mocks.removeCookie
    set: typeof mocks.setCookie
    flushStore: typeof mocks.flushStore
  }
  let createView: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('BOTHUB_MUSE_TRANSPORT', 'hook')
    cookies = Object.assign(new EventEmitter(), {
      get: mocks.getCookies,
      remove: mocks.removeCookie,
      set: mocks.setCookie,
      flushStore: mocks.flushStore
    })
    mocks.applyProxy.mockResolvedValue(undefined)
    mocks.getCookies.mockResolvedValue([])
    mocks.partition.mockReturnValue({
      cookies,
      clearStorageData: mocks.clearStorageData,
      fetch: mocks.fetch,
      getUserAgent: () => 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
      setUserAgent: vi.fn()
    })
    createView = vi.fn(({ botId, accountId }) => ({ viewId: `${botId}::${accountId}` }))
    manager = new MuseSessionManager(
      { isDestroyed: () => true } as unknown as BrowserWindow,
      {
        getView: () => undefined,
        create: createView,
        destroy: vi.fn(),
        setPinned: vi.fn()
      } as unknown as WebContentsViewManager
    )
  })

  afterEach(() => {
    manager.destroyAll()
    vi.unstubAllEnvs()
  })

  it('marks signed out and clears the cookie after two 401s on an unchanged cookie', async () => {
    mocks.getCookies.mockResolvedValue([hatch('old')])
    mocks.fetch.mockImplementation(async () => json(401, { type: 'hatchAdmissionInvalidated', status: 401 }))
    const status = await manager.ensure('bot', 'acc')
    expect(status.signedIn).toBe(false)
    expect(status.phase).toBe('signed-out')
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    // Clearing runs asynchronously after the status flips to signed-out.
    await vi.waitFor(() => expect(mocks.clearStorageData).toHaveBeenCalledWith({ storages: ['cookies'] }))
    expect(mocks.setCookie).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'hatch_sess' }))
  })

  it('does not sign out or clear on an HTML challenge response', async () => {
    mocks.getCookies.mockResolvedValue([hatch('old')])
    mocks.fetch.mockImplementation(async () => json(403, '<!doctype html><html>Just a moment</html>', 'text/html'))
    const status = await manager.ensure('bot', 'acc')
    expect(status.phase).not.toBe('signed-out')
    const authCalls = mocks.fetch.mock.calls.filter(([url]) => String(url).endsWith('/api/auth/check'))
    expect(authCalls).toHaveLength(1)
    expect(mocks.removeCookie).not.toHaveBeenCalled()
  })

  it('marks signed out after two 403s but keeps the cookie', async () => {
    mocks.getCookies.mockResolvedValue([hatch('old')])
    mocks.fetch.mockImplementation(async () => json(403, { error: 'Forbidden' }))
    const status = await manager.ensure('bot', 'acc')
    expect(status.signedIn).toBe(false)
    expect(status.phase).toBe('signed-out')
    expect(mocks.removeCookie).not.toHaveBeenCalled()
  })

  it('verifies when the second check accepts the cookie', async () => {
    mocks.getCookies.mockResolvedValue([hatch('old')])
    mocks.fetch
      .mockResolvedValueOnce(json(401, { ok: false }))
      .mockResolvedValueOnce(json(200, { ok: true, viewer_id: 'viewer_1' }))
    const status = await manager.ensure('bot', 'acc')
    expect(status.signedIn).toBe(true)
    expect(status.phase).not.toBe('signed-out')
    expect(mocks.removeCookie).not.toHaveBeenCalled()
  })

  it('does not flip back to signed in on the next refresh once marked signed out', async () => {
    mocks.getCookies.mockResolvedValue([hatch('old')])
    mocks.fetch.mockImplementation(async () => json(401, { ok: false }))
    await manager.ensure('bot', 'acc')
    const status = await manager.refreshSession('acc')
    expect(status?.signedIn).toBe(false)
    expect(status?.phase).toBe('signed-out')
  })

  it('sends session.start with method/params and sets the returned session id', async () => {
    const rpc = vi.spyOn(manager, 'rpc').mockResolvedValue({ ok: true, result: { session_id: 'sess_new' } })
    vi.spyOn(manager, 'listSessions').mockResolvedValue([])
    mocks.getCookies.mockResolvedValue([hatch('old')])
    mocks.fetch.mockImplementation(async () => json(200, { ok: true, viewer_id: 'viewer_1' }))
    await manager.ensure('bot', 'acc')
    const result = await manager.startSession('acc')
    expect(result).toEqual({ sessionId: 'sess_new' })
    expect(rpc).toHaveBeenCalledWith('acc', 'session.start', {
      method: '/api/session/start',
      params: { origin: 'fresh', lifecycle: 'persistent' }
    })
  })

  it('re-verifies and signs back in when a new cookie arrives after signing out', async () => {
    mocks.getCookies.mockResolvedValue([hatch('old')])
    mocks.fetch.mockImplementation(async () => json(401, { ok: false }))
    await manager.ensure('bot', 'acc')
    expect((await manager.refreshSession('acc'))?.signedIn).toBe(false)

    mocks.getCookies.mockResolvedValue([hatch('fresh-from-primary')])
    mocks.fetch.mockImplementation(async () => json(200, { ok: true, viewer_id: 'viewer_2' }))
    const status = await manager.refreshSession('acc')
    expect(status?.signedIn).toBe(true)
  })
})
