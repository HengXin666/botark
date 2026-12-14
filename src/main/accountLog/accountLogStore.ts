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
/** Whether the table disagrees with the state this op leaves its account in. */
function differs(table: Map<string, AccountEntry>, op: AccountOp): boolean {
  const current = table.get(op.account)
  if (op.op === 'delete') return Boolean(current)
  return !current || current.name !== op.name
}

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
      if (!parsed) continue
      if (this.ids.has(parsed.id)) applyAccountOp(this.table, parsed)
      else this.keep({ ...parsed, seq: this.ops.length + 1 })
    }
  }

  private keep(op: AccountOp): void {
    this.ops.push(op)
    this.ids.add(op.id)
    this.known.add(op.account)
    applyAccountOp(this.table, op)
  }

  private append(ops: AccountOp[]): void {
    this.writeOrdered(ops.map((op) => ({ op, fresh: true })))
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

  /** A copy of the folded account table. */
  tableCopy(): Map<string, AccountEntry> {
    return new Map(this.table)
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

  /**
   * Append ops recorded on another node, keeping their id, origin and time,
   * and fold the page in the order given. A replica passes the primary's page
   * here: an op it already holds is written again (same id, skipped by
   * since() and by load()'s dedup) only when the table disagrees with it, so
   * the table follows the primary's order across restarts.
   */
  ingest(page: AccountOp[]): AccountOp[] {
    const fresh: AccountOp[] = []
    const last = new Map<string, AccountOp>()
    const seen = new Set<string>()
    for (const op of page) {
      if (seen.has(op.id)) continue
      seen.add(op.id)
      last.set(op.account, op)
      if (!this.ids.has(op.id)) fresh.push({ ...op, seq: this.ops.length + fresh.length + 1 })
    }
    const local = new Map(this.table)
    for (const op of fresh) applyAccountOp(local, op)
    const lines = fresh.map((op) => ({ op, fresh: true }))
    for (const op of last.values()) {
      if (differs(local, op)) lines.push({ op, fresh: false })
    }
    this.writeOrdered(lines)
    return fresh
  }

  private writeOrdered(lines: Array<{ op: AccountOp; fresh: boolean }>): void {
    if (lines.length === 0) return
    const prefix = this.tornTail ? '\n' : ''
    const body = prefix + lines.map(({ op }) => JSON.stringify(op)).join('\n') + '\n'
    const fd = openSync(this.path, 'a', 0o600)
    try {
      writeSync(fd, body)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    this.tornTail = false
    const fresh: AccountOp[] = []
    for (const line of lines) {
      if (line.fresh) {
        this.keep(line.op)
        fresh.push(line.op)
      } else {
        applyAccountOp(this.table, line.op)
      }
    }
    if (fresh.length > 0) for (const listener of this.listeners) listener(fresh)
  }

  onAppend(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}
