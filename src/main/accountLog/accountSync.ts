import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  parseAccountOp,
  withoutWipeDeletes,
  type AccountOp,
  type AccountOpsApply,
  type AccountSyncConfig,
  type AccountSyncRole,
  type AccountSyncStatus
} from '@shared/accountOps'
import { systemAwareFetch } from '../proxy/proxyTransport'
import type { AccountLocalIds } from './accountLocalIds'
import { writeFileDurable, type AccountLog } from './accountLogStore'
import { credentialsFor, materializeOps } from './accountCredentials'
import { applyMuseVaultSnapshot } from './museVault'

const FILE = 'account-sync.json'
const PUSH_BATCH = 200
const POLL_WAIT_S = 25
const REQUEST_SLACK_MS = 15_000
const BACKOFF_MIN_MS = 5_000
const BACKOFF_MAX_MS = 5 * 60_000
const BROWSER_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'

interface SyncFile extends AccountSyncConfig {
  pushedSeq: number
  pulledSeq: number
  primaryNodeId: string
  pushAllUntil: number
}

export interface ReplicaHooks {
  apply(batch: AccountOpsApply): void
  changed(status: AccountSyncStatus): void
  vaultApplied?(accountIds: string[]): void
  fallbackConfig(): { url: string; token: string }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

/**
 * Replica side of account replication. The primary (the VPS deployment) owns
 * the order: this node pushes the ops it recorded and long-polls the ops it
 * has not seen, then replays the primary's page in order so the primary's
 * order wins any conflict. One request is in flight per direction; there is
 * no timer while the long poll waits.
 */
export class AccountReplica {
  private readonly path: string
  private file: SyncFile
  private connected = false
  private lastSyncAt: number | null = null
  private lastError = ''
  private generation = 0
  private pushing: Promise<void> = Promise.resolve()
  private pushAgain = false
  private resets = 0
  private abort: AbortController | null = null

  constructor(
    dir: string,
    private readonly log: AccountLog,
    private readonly localIds: AccountLocalIds,
    private readonly hooks: ReplicaHooks
  ) {
    this.path = join(dir, FILE)
    this.file = this.read()
    log.onAppend((ops) => {
      if (ops.some((op) => op.origin === log.nodeId)) this.schedulePush()
    })
  }

  private read(): SyncFile {
    try {
      const doc = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<SyncFile>
      return {
        url: text(doc.url),
        token: text(doc.token),
        enabled: doc.enabled !== false,
        pushedSeq: count(doc.pushedSeq),
        pulledSeq: count(doc.pulledSeq),
        primaryNodeId: text(doc.primaryNodeId),
        pushAllUntil: count(doc.pushAllUntil)
      }
    } catch {
      const fallback = this.hooks.fallbackConfig()
      return {
        url: text(fallback.url),
        token: text(fallback.token),
        enabled: true,
        pushedSeq: 0,
        pulledSeq: 0,
        primaryNodeId: '',
        pushAllUntil: 0
      }
    }
  }

  private save(): void {
    writeFileDurable(this.path, JSON.stringify(this.file, null, 2) + '\n')
  }

  private base(): string {
    return this.file.url.replace(/\/+$/, '')
  }

  private active(): boolean {
    return this.file.enabled && Boolean(this.file.url && this.file.token)
  }

  status(): AccountSyncStatus {
    const role: AccountSyncRole = this.active() ? 'replica' : 'off'
    return {
      role,
      url: this.file.url,
      enabled: this.file.enabled,
      connected: this.connected,
      head: this.log.head(),
      pushedSeq: this.file.pushedSeq,
      pulledSeq: this.file.pulledSeq,
      lastSyncAt: this.lastSyncAt,
      lastError: this.lastError
    }
  }

  /** Node id of the primary this replica last synced with ('' before the first page). */
  primaryNodeId(): string {
    return this.file.primaryNodeId
  }

  private notify(): void {
    this.hooks.changed(this.status())
  }

  configure(config: AccountSyncConfig): AccountSyncStatus {
    const url = text(config.url)
    const token = text(config.token)
    const target = url !== this.file.url || token !== this.file.token
    this.file = {
      url,
      token,
      enabled: config.enabled,
      pushedSeq: target ? 0 : this.file.pushedSeq,
      pulledSeq: target ? 0 : this.file.pulledSeq,
      primaryNodeId: target ? '' : this.file.primaryNodeId,
      pushAllUntil: target ? 0 : this.file.pushAllUntil
    }
    this.save()
    this.restart()
    return this.status()
  }

  start(): void {
    this.restart()
  }

  stop(): void {
    this.generation += 1
    this.abort?.abort()
    this.connected = false
  }

  private restart(): void {
    this.stop()
    if (!this.active()) {
      this.notify()
      return
    }
    const generation = this.generation
    this.abort = new AbortController()
    this.schedulePush()
    void this.pullLoop(generation)
  }

  private async call(path: string, init: { method: string; body?: unknown; timeoutMs: number }): Promise<unknown> {
    const signals = [AbortSignal.timeout(init.timeoutMs)]
    if (this.abort) signals.push(this.abort.signal)
    const signal = AbortSignal.any(signals)
    const response = await systemAwareFetch(this.base() + path, {
      method: init.method,
      headers: {
        Authorization: 'Bearer ' + this.file.token,
        'Content-Type': 'application/json',
        'User-Agent': BROWSER_UA
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal
    })
    const raw = await response.text()
    if (!response.ok) throw new Error(`${path.split('?')[0]} 返回 ${response.status}: ${raw.slice(0, 160)}`)
    return JSON.parse(raw) as unknown
  }

  private schedulePush(): void {
    if (!this.active()) return
    this.pushAgain = true
    this.pushing = this.pushing.then(async () => {
      while (this.pushAgain && this.active()) {
        this.pushAgain = false
        await this.pushOnce().catch((error) => this.fail(error))
      }
    })
  }

  private async pushOnce(): Promise<void> {
    for (;;) {
      const resets = this.resets
      const window = this.log.since(this.file.pushedSeq, PUSH_BATCH * 4)
      if (window.length === 0) return
      const pending = window
        .filter((op) => op.origin === this.log.nodeId || op.seq <= this.file.pushAllUntil)
        .slice(0, PUSH_BATCH)
      if (pending.length > 0) {
        const live = new Set(this.log.entries().map((entry) => entry.account))
        const credentials = await credentialsFor(pending, (account) => live.has(account), this.localIds)
        await this.call('/api/v1/account-ops', { method: 'POST', body: { ops: pending, credentials }, timeoutMs: 60_000 })
        this.ok()
      }
      if (resets !== this.resets) continue
      this.file.pushedSeq = (pending.length === PUSH_BATCH ? pending[pending.length - 1]! : window[window.length - 1]!).seq
      this.save()
    }
  }

  private async pullLoop(generation: number): Promise<void> {
    let backoff = BACKOFF_MIN_MS
    while (generation === this.generation) {
      try {
        const query = `?after=${this.file.pulledSeq}&wait=${POLL_WAIT_S}&credentials=1`
        const body = (await this.call('/api/v1/account-ops' + query, {
          method: 'GET',
          timeoutMs: POLL_WAIT_S * 1000 + REQUEST_SLACK_MS
        })) as { ops?: unknown; credentials?: unknown; vault?: unknown; nodeId?: unknown }
        if (generation !== this.generation) return
        if (this.primaryChanged(text(body.nodeId))) continue
        await this.applyPage(body)
        backoff = BACKOFF_MIN_MS
        this.ok()
      } catch (error) {
        if (generation !== this.generation) return
        this.fail(error)
        await new Promise((resolve) => setTimeout(resolve, backoff).unref())
        backoff = Math.min(BACKOFF_MAX_MS, backoff * 2)
      }
    }
  }

  /**
   * A primary that answers with a different nodeId has a log this replica's
   * cursors do not point into (for example a fresh data dir). Start reading it
   * from the beginning and push every op this node holds once more; the
   * primary drops ids it already has, and nothing is deleted by the switch.
   */
  private primaryChanged(nodeId: string): boolean {
    if (!nodeId || nodeId === this.file.primaryNodeId) return false
    const known = this.file.primaryNodeId !== ''
    this.file.primaryNodeId = nodeId
    if (known) {
      this.resets += 1
      this.file.pulledSeq = 0
      this.file.pushedSeq = 0
      this.file.pushAllUntil = this.log.head()
    }
    this.save()
    if (known) this.schedulePush()
    return known
  }

  private async applyPage(body: { ops?: unknown; credentials?: unknown; vault?: unknown }): Promise<void> {
    // The primary is the only source of truth for Muse sessions: apply its
    // current snapshot even when this poll brought no new ops.
    if (body.vault) {
      const applied = await applyMuseVaultSnapshot(body.vault, this.localIds)
      if (applied.length > 0) this.hooks.vaultApplied?.(applied)
    }
    const page = (Array.isArray(body.ops) ? body.ops : []).map(parseAccountOp).filter((op): op is AccountOp => op !== null)
    if (page.length === 0) return
    const ops = withoutWipeDeletes(this.log.tableCopy(), page)
    const credentials: Record<string, string> = {}
    if (body.credentials && typeof body.credentials === 'object') {
      for (const [account, value] of Object.entries(body.credentials as Record<string, unknown>)) {
        if (typeof value === 'string' && value) credentials[account] = value
      }
    }
    const fresh = this.log.ingest(ops)
    const localIds = await materializeOps(fresh, credentials, this.localIds)
    for (const op of ops) {
      const id = this.localIds.get(op.account)
      if (id && !localIds[op.account]) localIds[op.account] = id
    }
    this.file.pulledSeq = page[page.length - 1]!.seq
    this.save()
    this.hooks.apply({ ops, localIds })
  }

  private ok(): void {
    const changed = !this.connected || this.lastError !== ''
    this.connected = true
    this.lastError = ''
    this.lastSyncAt = Date.now()
    if (changed) this.notify()
  }

  private fail(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    if (/abort/i.test(message) && !this.active()) return
    const changed = this.connected || this.lastError !== message
    this.connected = false
    this.lastError = message.slice(0, 200)
    if (changed) this.notify()
  }
}
