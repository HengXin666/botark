import { createServer, type Server } from 'node:http'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountOp, AccountOpInput } from '@shared/accountOps'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => undefined }
}))
vi.mock('./accountCredentials', () => ({
  credentialsFor: async () => ({}),
  materializeOps: async () => ({})
}))
vi.mock('../proxy/proxyTransport', () => ({ systemAwareFetch: (url: string, init: RequestInit) => fetch(url, init) }))

const { AccountLog } = await import('./accountLogStore')
const { AccountLocalIds } = await import('./accountLocalIds')
const { AccountReplica } = await import('./accountSync')

/** In-memory primary: its own nodeId, ops numbered in arrival order, ids kept once. */
class FakePrimary {
  nodeId = 'primary-a'
  ops: AccountOp[] = []
  posts = 0

  reset(nodeId: string): void {
    this.nodeId = nodeId
    this.ops = []
  }

  accept(ops: AccountOp[]): number {
    let accepted = 0
    for (const op of ops) {
      if (this.ops.some((held) => held.id === op.id)) continue
      this.ops.push({ ...op, seq: this.ops.length + 1 })
      accepted += 1
    }
    return accepted
  }

  accounts(): Record<string, string> {
    const table: Record<string, string> = {}
    for (const op of this.ops) {
      if (op.op === 'delete') delete table[op.account]
      else table[op.account] = op.name ?? ''
    }
    return table
  }
}

const primary = new FakePrimary()
let server: Server
let base = ''

beforeEach(async () => {
  primary.reset('primary-a')
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const reply = (value: unknown): void => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    if (req.method === 'POST') {
      let raw = ''
      req.on('data', (chunk) => (raw += chunk))
      req.on('end', () => {
        primary.posts += 1
        const accepted = primary.accept((JSON.parse(raw) as { ops: AccountOp[] }).ops)
        reply({ ok: true, accepted, head: primary.ops.length })
      })
      return
    }
    const after = Number(url.searchParams.get('after')) || 0
    const page = (): void =>
      reply({ ok: true, ops: primary.ops.filter((op) => op.seq > after), head: primary.ops.length, nodeId: primary.nodeId })
    if (primary.ops.length > after) page()
    else setTimeout(page, 100)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
})

afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())))

const add = (handle: string, name: string): AccountOpInput => ({
  op: 'add',
  account: `grok:${handle}`,
  platformId: 'grok',
  handle,
  name
})

function foreignOp(handle: string, name: string): AccountOp {
  return { ...add(handle, name), id: `foreign-${handle}`, seq: 0, ts: Date.now(), origin: 'third-node' } as AccountOp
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

function replicaNode() {
  const dir = mkdtempSync(join(tmpdir(), 'botark-replica-'))
  const log = new AccountLog(dir)
  const replica = new AccountReplica(dir, log, new AccountLocalIds(dir), {
    apply: () => undefined,
    changed: () => undefined,
    fallbackConfig: () => ({ url: base, token: 't' })
  })
  const cursor = (): Record<string, unknown> =>
    JSON.parse(readFileSync(join(dir, 'account-sync.json'), 'utf8')) as Record<string, unknown>
  return { log, replica, cursor }
}

describe('account replica when the primary is replaced', () => {
  it('first contact only records the primary nodeId', async () => {
    const node = replicaNode()
    primary.accept([foreignOp('p', 'P')])
    node.replica.start()
    await until(() => names(node.log)['grok:p'] === 'P')
    node.replica.stop()
    expect(node.cursor()['primaryNodeId']).toBe('primary-a')
    expect(node.cursor()['pushAllUntil']).toBe(0)
    expect(primary.posts).toBe(0)
  })

  it('re-pushes every held op to a primary with a new nodeId and keeps pulling from it', async () => {
    const node = replicaNode()
    primary.accept([foreignOp('p', 'P')])
    node.replica.start()
    node.log.record([add('r', 'R')])
    await until(() => names(node.log)['grok:p'] === 'P' && primary.accounts()['grok:r'] === 'R')

    primary.reset('primary-b')
    await until(() => Object.keys(primary.accounts()).length === 2)
    expect(primary.accounts()).toEqual({ 'grok:p': 'P', 'grok:r': 'R' })
    expect(new Set(primary.ops.map((op) => op.id)).size).toBe(primary.ops.length)
    expect(names(node.log)).toEqual({ 'grok:p': 'P', 'grok:r': 'R' })

    primary.accept([foreignOp('q', 'Q')])
    await until(() => names(node.log)['grok:q'] === 'Q')
    node.replica.stop()
    expect(node.cursor()).toMatchObject({ primaryNodeId: 'primary-b', pulledSeq: primary.ops.length })
  })
})
