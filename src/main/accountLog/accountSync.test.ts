import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountOpInput, AccountOpsApply } from '@shared/accountOps'

const primaryDir = mkdtempSync(join(tmpdir(), 'botark-primary-'))

vi.mock('electron', () => ({
  app: { getPath: () => primaryDir },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => undefined }
}))
vi.mock('../hark/remoteMirror', () => ({ defaultMirrorSettings: () => ({ url: '', token: '' }) }))
vi.mock('./accountCredentials', () => ({
  credentialsFor: async () => ({}),
  materializeOps: async () => ({})
}))
vi.mock('../proxy/proxyTransport', () => ({ systemAwareFetch: (url: string, init: RequestInit) => fetch(url, init) }))

const { accountLog } = await import('./accountLogIpc')
const { handleAccountOpsRoute } = await import('../web/restApiAccountOps')
const { AccountLog } = await import('./accountLogStore')
const { AccountLocalIds } = await import('./accountLocalIds')
const { AccountReplica } = await import('./accountSync')

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {}))
  })
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(value))
}

let server: Server
let base = ''

async function startPrimary(): Promise<void> {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const parts = url.pathname.split('/').filter(Boolean)
    void handleAccountOpsRoute({ req, res, parts, method: req.method ?? 'GET', url, readJsonBody, sendJson }).then(
      (handled) => handled || sendJson(res, 404, {})
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
}

function names(log: InstanceType<typeof AccountLog>): Record<string, string> {
  return Object.fromEntries(log.entries().map((entry) => [entry.account, entry.name]))
}

async function until(check: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

const add = (handle: string, name: string): AccountOpInput => ({
  op: 'add',
  account: `grok:${handle}`,
  platformId: 'grok',
  handle,
  name
})
const rename = (handle: string, name: string): AccountOpInput => ({ ...add(handle, name), op: 'rename' })
const del = (handle: string): AccountOpInput => ({ ...add(handle, ''), op: 'delete' })

function replicaNode(dir = mkdtempSync(join(tmpdir(), 'botark-replica-'))) {
  const log = new AccountLog(dir)
  const applied: AccountOpsApply[] = []
  const replica = new AccountReplica(dir, log, new AccountLocalIds(dir), {
    apply: (batch) => applied.push(batch),
    changed: () => undefined,
    fallbackConfig: () => ({ url: base, token: 't' })
  })
  return { dir, log, replica, applied }
}

describe('account replication against the primary route', () => {
  beforeEach(startPrimary)
  afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())))

  it('pushes replica ops and pulls primary ops in both directions', async () => {
    const node = replicaNode()
    node.replica.start()
    node.log.record([add('a', 'A'), add('b', 'B')])
    await until(() => names(accountLog())['grok:b'] === 'B')

    accountLog().record([rename('a', 'A2'), add('c', 'C')])
    await until(() => names(node.log)['grok:c'] === 'C')
    expect(names(node.log)['grok:a']).toBe('A2')

    node.log.record([del('b')])
    await until(() => !('grok:b' in names(accountLog())))
    expect(names(accountLog())).toEqual(names(node.log))
    node.replica.stop()
  })

  it('replays ops recorded while offline once it connects', async () => {
    const node = replicaNode()
    node.log.record([add('off1', 'Off 1'), add('off2', 'Off 2')])
    node.log.record([rename('off1', 'Off 1b')])
    node.replica.start()
    await until(() => names(accountLog())['grok:off1'] === 'Off 1b')
    expect(names(accountLog())['grok:off2']).toBe('Off 2')
    node.replica.stop()
  })

  it('a conflict converges to the primary order, also after a restart', async () => {
    accountLog().record([add('x', 'X')])
    const node = replicaNode()
    node.replica.start()
    await until(() => names(node.log)['grok:x'] === 'X')
    node.replica.stop()

    accountLog().record([rename('x', 'Primary')])
    node.log.record([rename('x', 'Replica')])
    node.replica.start()
    await until(() => names(accountLog())['grok:x'] === 'Replica' && names(node.log)['grok:x'] === 'Replica')
    const lastApplied = node.applied.flatMap((batch) => batch.ops).filter((op) => op.account === 'grok:x').at(-1)
    expect(lastApplied?.name).toBe('Replica')
    node.replica.stop()

    accountLog().record([rename('x', 'Primary again')])
    node.replica.start()
    await until(() => names(node.log)['grok:x'] === 'Primary again')
    node.replica.stop()
    expect(names(new AccountLog(node.dir))['grok:x']).toBe('Primary again')
  })

  it('re-applying the same page is idempotent', async () => {
    const node = replicaNode()
    node.replica.start()
    accountLog().record([add('idem', 'Idem')])
    await until(() => names(node.log)['grok:idem'] === 'Idem')
    node.replica.stop()
    const head = node.log.head()
    node.log.ingest(accountLog().since(0))
    node.log.ingest(accountLog().since(0))
    expect(node.log.head()).toBe(head)
    expect(readFileSync(join(node.dir, 'account-ops.jsonl'), 'utf8').trim().split('\n')).toHaveLength(head)
  })

  it('a fresh replica never wipes the primary, and a wipe batch is refused', async () => {
    const before = names(accountLog())
    const node = replicaNode()
    node.replica.start()
    await until(() => Object.keys(names(node.log)).length >= Object.keys(before).length)
    node.replica.stop()
    expect(names(accountLog())).toEqual(before)

    const live = Object.keys(before).map((account) => account.split(':')[1]!)
    node.log.record(live.map((handle) => del(handle)))
    node.replica.start()
    await new Promise((resolve) => setTimeout(resolve, 500))
    node.replica.stop()
    expect(names(accountLog())).toEqual(before)
  })
})
