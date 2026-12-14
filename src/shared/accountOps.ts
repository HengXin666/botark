/** Account operation log: only add, delete and rename of workspace accounts are recorded. */

export const ACCOUNT_OP_KINDS = ['add', 'delete', 'rename'] as const
export type AccountOpKind = (typeof ACCOUNT_OP_KINDS)[number]

export interface AccountOpInput {
  op: AccountOpKind
  /** Stable cross-node identity, `${platformId}:${handle}` lowercased (see accountKey). */
  account: string
  platformId: string
  handle: string
  /** Bot name after the op; the last known name for a delete. */
  name: string
}

export interface AccountOp extends AccountOpInput {
  /** Globally unique op id; replication dedupes on it. */
  id: string
  /** Position in the log of the node that holds it, 1-based and gap-free. */
  seq: number
  /** Epoch ms when the origin node recorded it. */
  ts: number
  /** Node id that recorded the op first. */
  origin: string
}

export interface AccountEntry {
  account: string
  platformId: string
  handle: string
  name: string
}

export const ACCOUNT_OPS_CHANNELS = {
  record: 'botark:accountOps:record',
  seed: 'botark:accountOps:seed',
  since: 'botark:accountOps:since',
  appended: 'botark:accountOps:appended'
} as const

export interface AccountOpsPage {
  ops: AccountOp[]
  head: number
}

export interface AccountOpsBridge {
  record(inputs: AccountOpInput[]): Promise<AccountOp[]>
  seed(entries: AccountEntry[]): Promise<AccountOp[]>
  since(seq: number): Promise<AccountOpsPage>
  onAppended(listener: (ops: AccountOp[]) => void): () => void
}

const MAX_TEXT = 200

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_TEXT) : ''
}

export function accountKey(platformId: string, handle: string, variant?: string): string {
  const base = `${platformId.trim().toLowerCase()}:${handle.trim().toLowerCase()}`
  return variant ? `${base}#${variant.trim()}` : base
}

export function parseAccountOpInput(raw: unknown): AccountOpInput | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const op = row['op']
  if (typeof op !== 'string' || !(ACCOUNT_OP_KINDS as readonly string[]).includes(op)) return null
  const account = clean(row['account']).toLowerCase()
  const platformId = clean(row['platformId'])
  const handle = clean(row['handle'])
  const name = clean(row['name'])
  if (!account || !platformId || !handle) return null
  if (op !== 'delete' && !name) return null
  return { op: op as AccountOpKind, account, platformId, handle, name }
}

export function parseAccountOp(raw: unknown): AccountOp | null {
  const input = parseAccountOpInput(raw)
  if (!input) return null
  const row = raw as Record<string, unknown>
  const id = clean(row['id'])
  const origin = clean(row['origin'])
  const seq = Number(row['seq'])
  const ts = Number(row['ts'])
  if (!id || !origin || !Number.isSafeInteger(seq) || seq < 1 || !Number.isFinite(ts) || ts <= 0) return null
  return { ...input, id, origin, seq, ts }
}

/** Apply one op to an account table; the same op applied twice leaves the same table. */
export function applyAccountOp(table: Map<string, AccountEntry>, op: AccountOpInput): void {
  if (op.op === 'delete') {
    table.delete(op.account)
    return
  }
  table.set(op.account, { account: op.account, platformId: op.platformId, handle: op.handle, name: op.name })
}

/** Whether recording this op would change the table. */
export function changesTable(table: Map<string, AccountEntry>, op: AccountOpInput): boolean {
  const current = table.get(op.account)
  if (op.op === 'delete') return Boolean(current)
  if (op.op === 'add') return !current
  return !current || current.name !== op.name
}

export interface WorkspaceAccountsLike {
  bots: Array<{ platformId: string; name: string; activeAccountId: string; accountIds: string[]; selectedAgentId?: string }>
  accounts: Record<string, { handle?: string; displayName?: string } | undefined>
}

/** One entry per bot, keyed by its account; grok bots of one account differ by agent. */
export function accountEntries(state: WorkspaceAccountsLike): Map<string, AccountEntry> {
  const out = new Map<string, AccountEntry>()
  for (const bot of state.bots) {
    const account = state.accounts[bot.activeAccountId] ?? state.accounts[bot.accountIds[0] ?? '']
    const handle = (account?.handle || account?.displayName || '').trim()
    const name = bot.name.trim()
    if (!handle || !name) continue
    const variant = bot.platformId === 'grok' ? bot.selectedAgentId : undefined
    const key = accountKey(bot.platformId, handle, variant)
    if (!out.has(key)) out.set(key, { account: key, platformId: bot.platformId, handle, name })
  }
  return out
}

/** Ops that turn `prev` into `next`, deletes first so a re-added account reads in order. */
export function diffAccountEntries(prev: Map<string, AccountEntry>, next: Map<string, AccountEntry>): AccountOpInput[] {
  const ops: AccountOpInput[] = []
  for (const [key, entry] of prev) if (!next.has(key)) ops.push({ op: 'delete', ...entry })
  for (const [key, entry] of next) {
    const before = prev.get(key)
    if (!before) ops.push({ op: 'add', ...entry })
    else if (before.name !== entry.name) ops.push({ op: 'rename', ...entry })
  }
  return ops
}
