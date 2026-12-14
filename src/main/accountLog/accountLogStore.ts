import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import {
  applyAccountOp,
  changesTable,
  parseAccountOp,
  type AccountEntry,
  type AccountOp,
  type AccountOpInput
} from '@shared/accountOps'

const LOG_FILE = 'account-ops.jsonl'
const NODE_FILE = 'account-node.json'

type Listener = (ops: AccountOp[]) => void

/** Write a small file so a crash leaves either the old or the new content. */
export function writeFileDurable(path: string, content: string): void {
  const tmp = `${path}.${process.pid}.tmp`
  const fd = openSync(tmp, 'w', 0o600)
  try {
    writeSync(fd, content)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, path)
}

function readNodeId(dir: string): string {
  const path = join(dir, NODE_FILE)
  try {
    const doc = JSON.parse(readFileSync(path, 'utf8')) as { nodeId?: unknown }
    if (typeof doc.nodeId === 'string' && doc.nodeId) return doc.nodeId
  } catch {
    /* first run */
  }
  const nodeId = randomUUID()
  writeFileDurable(path, JSON.stringify({ nodeId }) + '\n')
  return nodeId
}

/**
 * Append-only account op log, one JSON object per line. Every append is one
 * write of a whole line followed by fsync, so an op is either fully on disk
 * or absent; a torn last line from a crash is skipped on load and the next
 * append starts on a fresh line.
 */
export class AccountLog {
  readonly nodeId: string
  private readonly path: string
  private readonly ops: AccountOp[] = []
  private readonly ids = new Set<string>()
  private readonly table = new Map<string, AccountEntry>()
  private readonly known = new Set<string>()
  private readonly listeners = new Set<Listener>()
  private readonly now: () => number
  private tornTail = false

  constructor(dir: string, now: () => number = Date.now) {
    mkdirSync(dir, { recursive: true })
    this.path = join(dir, LOG_FILE)
    this.nodeId = readNodeId(dir)
    this.now = now
    this.load()
  }

  private load(): void {
    if (!existsSync(this.path)) return
    const raw = readFileSync(this.path, 'utf8')
    this.tornTail = raw.length > 0 && !raw.endsWith('\n')
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      let parsed: AccountOp | null = null
      try {
        parsed = parseAccountOp(JSON.parse(line))
      } catch {
        parsed = null
      }
      if (!parsed || this.ids.has(parsed.id)) continue
      this.keep({ ...parsed, seq: this.ops.length + 1 })
    }
  }

  private keep(op: AccountOp): void {
    this.ops.push(op)
    this.ids.add(op.id)
    this.known.add(op.account)
    applyAccountOp(this.table, op)
  }

  private append(ops: AccountOp[]): void {
    if (ops.length === 0) return
    const prefix = this.tornTail ? '\n' : ''
    const body = prefix + ops.map((op) => JSON.stringify(op)).join('\n') + '\n'
    const fd = openSync(this.path, 'a', 0o600)
    try {
      writeSync(fd, body)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    this.tornTail = false
    for (const op of ops) this.keep(op)
    for (const listener of this.listeners) listener(ops)
  }

  head(): number {
    return this.ops.length
  }

  has(id: string): boolean {
    return this.ids.has(id)
  }

  entries(): AccountEntry[] {
    return [...this.table.values()]
  }

  /** Accounts the log has seen and whose last op was a delete. */
  deleted(): string[] {
    return [...this.known].filter((account) => !this.table.has(account))
  }

  since(seq: number, limit = 500): AccountOp[] {
    const start = Math.max(0, Math.floor(seq))
    return this.ops.slice(start, start + limit)
  }

  /** Record local ops; ops that would not change the account table are dropped. */
  record(inputs: AccountOpInput[]): AccountOp[] {
    const scratch = new Map(this.table)
    const out: AccountOp[] = []
    for (const input of inputs) {
      if (!changesTable(scratch, input)) continue
      applyAccountOp(scratch, input)
      out.push({
        ...input,
        id: randomUUID(),
        seq: this.ops.length + out.length + 1,
        ts: this.now(),
        origin: this.nodeId
      })
    }
    this.append(out)
    return out
  }

  /**
   * Record an add for every account the log has never seen. Known accounts
   * are left alone: a workspace cached before a remote rename or delete must
   * not roll the log back.
   */
  seed(entries: AccountEntry[]): AccountOp[] {
    const unseen = entries.filter((entry) => !this.known.has(entry.account))
    return this.record(unseen.map((entry) => ({ op: 'add' as const, ...entry })))
  }

  /** Append ops recorded on another node, keeping their id, origin and time. */
  ingest(foreign: AccountOp[]): AccountOp[] {
    const fresh: AccountOp[] = []
    const seen = new Set<string>()
    for (const op of foreign) {
      if (this.ids.has(op.id) || seen.has(op.id)) continue
      seen.add(op.id)
      fresh.push({ ...op, seq: this.ops.length + fresh.length + 1 })
    }
    this.append(fresh)
    return fresh
  }

  onAppend(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}
