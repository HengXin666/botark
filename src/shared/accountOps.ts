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
  /** This node's account id for the entry; never written to the log or replicated. */
  localAccountId?: string
}

export const ACCOUNT_OPS_CHANNELS = {
  record: 'botark:accountOps:record',
  seed: 'botark:accountOps:seed',
  since: 'botark:accountOps:since',
  snapshot: 'botark:accountOps:snapshot',
  syncStatus: 'botark:accountOps:syncStatus',
  syncConfigure: 'botark:accountOps:syncConfigure',
  appended: 'botark:accountOps:appended',
  apply: 'botark:accountOps:apply',
  syncChanged: 'botark:accountOps:syncChanged'
} as const

export interface AccountOpsPage {
  ops: AccountOp[]
  head: number
}

/** What the renderer reconciles against on start: the log's account table and its deletes. */
export interface AccountOpsSnapshot {
  entries: AccountEntry[]
  deleted: string[]
  head: number
}

/** Ops the renderer must replay in this order; localIds names the account each add should use. */
export interface AccountOpsApply {
  ops: AccountOpInput[]
  localIds: Record<string, string>
}

export type AccountSyncRole = 'primary' | 'replica' | 'off'

export interface AccountSyncStatus {
  role: AccountSyncRole
  url: string
  enabled: boolean
  connected: boolean
  head: number
  pushedSeq: number
  pulledSeq: number
  lastSyncAt: number | null
  lastError: string
}

export interface AccountSyncConfig {
  url: string
  token: string
  enabled: boolean
}

export interface AccountOpsBridge {
  record(inputs: AccountOpInput[]): Promise<AccountOp[]>
  seed(entries: AccountEntry[]): Promise<AccountOp[]>
  since(seq: number): Promise<AccountOpsPage>
  snapshot(): Promise<AccountOpsSnapshot>
  syncStatus(): Promise<AccountSyncStatus>
  syncConfigure(config: AccountSyncConfig): Promise<AccountSyncStatus>
  onAppended(listener: (ops: AccountOp[]) => void): () => void
  onApply(listener: (batch: AccountOpsApply) => void): () => void
  onSyncChanged(listener: (status: AccountSyncStatus) => void): () => void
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

/**
 * Drop the deletes of a batch that would empty a table holding two or more
 * accounts. A fresh or reset peer must never wipe the other side; deleting
 * the last accounts one at a time still replicates.
 */
export function withoutWipeDeletes<T extends AccountOpInput>(table: Map<string, AccountEntry>, ops: T[]): T[] {
  if (table.size < 2 || !ops.some((op) => op.op === 'delete')) return ops
  const scratch = new Map(table)
  for (const op of ops) applyAccountOp(scratch, op)
  if (scratch.size > 0) return ops
  console.warn('[account-ops] refused a batch that deletes every account')
  return ops.filter((op) => op.op !== 'delete')
}

/** Whether recording this op would change the table. */
export function changesTable(table: Map<string, AccountEntry>, op: AccountOpInput): boolean {
  const current = table.get(op.account)
  if (op.op === 'delete') return Boolean(current)
  if (op.op === 'add') return !current
  return !current || current.name !== op.name
}

type BotLike = { platformId: string; name: string; activeAccountId: string; accountIds: string[]; selectedAgentId?: string }

export interface WorkspaceAccountsLike {
  bots: BotLike[]
  accounts: Record<string, { handle?: string; displayName?: string } | undefined>
}

/** The bot's account key and its local account id, or null when the bot has no handle. */
export function botAccountKey(
  bot: BotLike,
  accounts: WorkspaceAccountsLike['accounts']
): { account: string; handle: string; localAccountId: string } | null {
  const localAccountId = accounts[bot.activeAccountId] ? bot.activeAccountId : (bot.accountIds[0] ?? '')
  const row = accounts[localAccountId]
  const handle = (row?.handle || row?.displayName || '').trim()
  if (!handle) return null
  const variant = bot.platformId === 'grok' ? bot.selectedAgentId : undefined
  return { account: accountKey(bot.platformId, handle, variant), handle, localAccountId }
}

/** One entry per bot, keyed by its account; grok bots of one account differ by agent. */
export function accountEntries(state: WorkspaceAccountsLike): Map<string, AccountEntry> {
  const out = new Map<string, AccountEntry>()
  for (const bot of state.bots) {
    const key = botAccountKey(bot, state.accounts)
    const name = bot.name.trim()
    if (!key || !name || out.has(key.account)) continue
    out.set(key.account, {
      account: key.account,
      platformId: bot.platformId,
      handle: key.handle,
      name,
      ...(key.localAccountId ? { localAccountId: key.localAccountId } : {})
    })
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
