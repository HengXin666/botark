import { createServer, type Server } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] }, ipcMain: { handle: () => undefined } }))
vi.mock('../proxy/proxyTransport', () => ({ systemAwareFetch: (url: string, init: RequestInit) => fetch(url, init) }))
vi.mock('./accountCredentials', () => ({
  credentialsFor: async () => ({}),
  materializeOps: async () => ({})
}))
vi.mock('../muse/museIpc', () => ({ refreshMuseSessions: () => undefined }))
const applySnapshot = vi.hoisted(() => vi.fn(async () => ['acc_a']))
vi.mock('./museVault', () => ({ applyMuseVaultSnapshot: applySnapshot }))

const { AccountReplica } = await import('./accountSync')
const { AccountLog } = await import('./accountLogStore')
const { AccountLocalIds } = await import('./accountLocalIds')

let server: Server
let base = ''
let served = 0
const vault = { 'meta-muse:a@lolioa.com': { platformId: 'meta-muse', cookies: [{ name: 'hatch_sess', value: 'fresh' }] } }

async function start(): Promise<void> {
  server = createServer((_req, res) => {
    served += 1
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, ops: [], head: 0, nodeId: 'primary-vault', vault }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
}

describe('account replica applies the primary Muse vault without new ops', () => {
  beforeEach(async () => {
    served = 0
    applySnapshot.mockClear()
    await start()
  })
  afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())))

  it('applies the snapshot on a poll that carried no new ops', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'botark-vault-'))
    const log = new AccountLog(dir)
    const localIds = new AccountLocalIds(dir)
    localIds.merge([['meta-muse:a@lolioa.com', 'acc_a']])
    const vaultApplied: string[][] = []
    const replica = new AccountReplica(dir, log, localIds, {
      apply: () => undefined,
      changed: () => undefined,
      vaultApplied: (ids) => vaultApplied.push(ids),
      fallbackConfig: () => ({ url: base, token: 't' })
    })
    replica.start()
    const end = Date.now() + 3000
    while (vaultApplied.length < 2 && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20))
    replica.stop()
    expect(served).toBeGreaterThanOrEqual(2)
    expect(applySnapshot).toHaveBeenCalledWith(vault, localIds)
    expect(vaultApplied.length).toBeGreaterThanOrEqual(2)
    expect(vaultApplied.every((ids) => ids.length === 1 && ids[0] === 'acc_a')).toBe(true)
  })
})
