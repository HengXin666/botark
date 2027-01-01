/**
 * Desktop local REST API end to end: desktopApiMain -> restApiHost -> ipcCapture -> RestApi,
 * with Electron and the renderer-fed workspace mocked the way the other main tests do.
 */
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { MobileWorkspaceSnapshot } from '@shared/mobileSync'
import { HARK_CHANNELS } from '@shared/ipc'

const state = vi.hoisted(() => ({ dir: '' }))
const registered = vi.hoisted(() => ({ handle: new Map<string, unknown>(), on: new Map<string, unknown>() }))

vi.mock('electron', () => ({
  app: { getPath: () => state.dir, getVersion: () => '9.9.9-test' },
  ipcMain: {
    handle: (channel: string, listener: unknown) => registered.handle.set(channel, listener),
    on: (channel: string, listener: unknown) => registered.on.set(channel, listener)
  }
}))

const snapshot = {
  version: 1,
  updatedAtMs: 1_700_000_000_000,
  hostName: 'desk',
  selectedBotId: 'bot1',
  groupsRev: 7,
  groups: [],
  bots: [
    { id: 'bot1', platformId: 'hark', name: 'Hark One', groupId: 'g1', activeAccountId: 'h1', activeSessionId: 'p1', activeSessionKind: 'project', lastActivityAt: 1 }
  ],
  accounts: { h1: { id: 'h1', platformId: 'hark', displayName: 'Hark One', handle: 'one@example.com', status: 'online' } },
  messages: { bot1: [] },
  approvals: {}
} as unknown as MobileWorkspaceSnapshot

vi.mock('../mobileSync/mobileSyncIpc', () => ({
  getMobileWorkspaceSnapshot: () => snapshot,
  getChatLogStore: () => undefined,
  setMuseAccountStatus: () => undefined,
  subscribeMobileSyncEvents: () => () => undefined
}))
vi.mock('../accountLog/accountLogIpc', () => ({
  accountSyncHealth: () => ({ role: 'replica', nodeId: 'node-desk', primaryNodeId: 'node-vps', accountHead: 42 })
}))
vi.mock('../apiKeys/apiKeyIpc', async () => {
  const { ApiKeyStore } = await import('../apiKeys/apiKeyStore')
  let store: InstanceType<typeof ApiKeyStore> | null = null
  return { getApiKeyStore: () => (store ??= new ApiKeyStore(state.dir)) }
})

const { ipcMain } = await import('electron')
const { captureIpcHandlers, setIpcHostWindow, resetIpcCaptureForTests } = await import('./ipcCapture')
const { startDesktopApi, stopDesktopApi } = await import('./desktopApiMain')
const { localApiTokenPath } = await import('./desktopApi')

/** Stand-in for the desktop main window: records what reaches the real renderer. */
function fakeWindow() {
  const delivered: Array<{ channel: string; args: unknown[] }> = []
  const webContents = {
    id: 1,
    mainFrame: { id: 'frame' },
    send: (channel: string, ...args: unknown[]) => delivered.push({ channel, args })
  }
  return { window: { webContents, isDestroyed: () => false } as never, webContents, delivered }
}

const rpcCalls: Array<{ event: any; request: Record<string, unknown> }> = []
const envBefore = { ...process.env }

describe('desktop local REST API', () => {
  let base = ''
  let token = ''
  let win: ReturnType<typeof fakeWindow>

  beforeAll(async () => {
    state.dir = mkdtempSync(join(tmpdir(), 'botark-desktop-main-'))
    delete process.env['BOTARK_DESKTOP_API']
    delete process.env['BOTARK_API_TOKEN']
    process.env['BOTARK_DESKTOP_API_PORT'] = '0'
    resetIpcCaptureForTests()
    // index.ts order: capture, register handlers (desktop IPC stays registered), create window, start API
    captureIpcHandlers()
    ipcMain.handle('bothub:hark:rpc', (async (event: unknown, request: Record<string, unknown>) => {
      rpcCalls.push({ event, request })
      if (request['op'] === 'sendMessage') return { ok: true, data: { responseMessageId: 'm2' } }
      if (request['op'] === 'conversationMessages') return { ok: true, data: { messages: [] } }
      return { ok: true, data: {} }
    }) as never)
    win = fakeWindow()
    setIpcHostWindow(win.window)
    const port = await startDesktopApi()
    expect(port).toBeGreaterThan(0)
    base = 'http://127.0.0.1:' + port
    token = readFileSync(localApiTokenPath(state.dir), 'utf8').trim()
  })

  afterAll(async () => {
    await stopDesktopApi()
    resetIpcCaptureForTests()
    process.env = { ...envBefore }
    rmSync(state.dir, { recursive: true, force: true })
  })

  const auth = (init: RequestInit = {}): RequestInit => ({
    ...init,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...(init.headers ?? {}) }
  })

  it('still registers the handler with Electron for the desktop renderer', () => {
    expect(registered.handle.has('bothub:hark:rpc')).toBe(true)
  })

  it('creates userData/local-api-token with mode 0600', () => {
    expect(statSync(localApiTokenPath(state.dir)).mode & 0o777).toBe(0o600)
    expect(token).toMatch(/^bkl_/)
  })

  it('health reports desktop mode; node/sync facts only when authenticated', async () => {
    const open = (await (await fetch(base + '/api/v1/health')).json()) as Record<string, unknown>
    expect(open).toMatchObject({ ok: true, app: 'botark', api: 'v1', mode: 'desktop', version: '9.9.9-test', auth: 'bearer' })
    expect(open['node']).toBeUndefined()
    const authed = (await (await fetch(base + '/api/v1/health', auth())).json()) as Record<string, unknown>
    expect(authed['node']).toMatchObject({ role: 'replica', nodeId: 'node-desk', primaryNodeId: 'node-vps', accountHead: 42, groupsRev: 7 })
  })

  it('accepts the local token and refuses everything else', async () => {
    expect((await fetch(base + '/api/v1/workspace')).status).toBe(401)
    expect((await fetch(base + '/api/v1/workspace', { headers: { Authorization: 'Bearer bkl_wrong-token-0000000000' } })).status).toBe(401)
    const res = await fetch(base + '/api/v1/workspace', auth())
    expect(res.status).toBe(200)
    const body = (await res.json()) as { workspace: MobileWorkspaceSnapshot }
    expect(body.workspace.bots[0]!.id).toBe('bot1')
    expect((await fetch(base + '/', auth())).status).toBe(404)
  })

  it('also accepts a managed bk_ key from the desktop api-keys.json', async () => {
    const { getApiKeyStore } = await import('../apiKeys/apiKeyIpc')
    const created = getApiKeyStore().create('hxoad') as unknown as { token?: string; key?: string; plaintext?: string }
    const plaintext = created.token ?? created.key ?? created.plaintext
    expect(typeof plaintext).toBe('string')
    const res = await fetch(base + '/api/v1/bots', { headers: { Authorization: 'Bearer ' + plaintext } })
    expect(res.status).toBe(200)
  })

  it('does not take workspace metadata patches in desktop mode', async () => {
    const res = await fetch(base + '/api/v1/workspace/metadata', auth({ method: 'POST', body: '{}' }))
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(res.status).toBeLessThan(600)
    expect(res.status).not.toBe(401)
  })

  it('sends a message through the captured handler as the desktop main window', async () => {
    rpcCalls.length = 0
    const res = await fetch(base + '/api/v1/bots/bot1/messages', auth({ method: 'POST', body: JSON.stringify({ text: 'hi from hxoad' }) }))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, accountId: 'h1', projectId: 'p1', messageId: 'm2', botId: 'bot1' })
    const send = rpcCalls.find((call) => call.request['op'] === 'sendMessage')!
    expect(send.request).toMatchObject({ accountId: 'h1', conversationId: 'p1', text: 'hi from hxoad' })
    expect(send.event.sender).toBe(win.webContents)
    expect(send.event.senderFrame).toBe(win.webContents.mainFrame)
  })

  it('relays Hark events the main process sends the desktop window onto the SSE stream, renderer still gets them', async () => {
    const controller = new AbortController()
    try {
      const response = await fetch(base + '/api/v1/events', { ...auth(), signal: controller.signal })
      expect(response.status).toBe(200)
      const reader = response.body!.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      const waitFor = async (needle: string): Promise<void> => {
        while (!buffer.includes(needle)) {
          const chunk = await reader.read()
          if (chunk.done) throw new Error('stream ended')
          buffer += decoder.decode(chunk.value, { stream: true })
        }
      }
      await waitFor('event: snapshot')
      win.delivered.length = 0
      // what harkIpc does: mainWindow.webContents.send(HARK_CHANNELS.event, ...)
      win.webContents.send(HARK_CHANNELS.event, { type: 'activity', accountId: 'h1', conversationId: 'p1', busy: true, activityText: 'Thinking' })
      expect(win.delivered).toHaveLength(1)
      expect(win.delivered[0]!.channel).toBe(HARK_CHANNELS.event)
      await waitFor('event: activity')
      expect(buffer).toContain('"text":"Thinking"')
    } finally {
      controller.abort()
    }
  })
})

describe('desktop local REST API disabled', () => {
  afterEach(() => {
    process.env = { ...envBefore }
  })
  it('does not start with BOTARK_DESKTOP_API=0', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'botark-desktop-off-'))
    state.dir = dir
    process.env['BOTARK_DESKTOP_API'] = '0'
    try {
      expect(await startDesktopApi()).toBe(0)
      expect(() => statSync(localApiTokenPath(dir))).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
