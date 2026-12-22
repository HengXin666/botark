// Webhook run.started / run.failed for one REST send (HX-AIOA#1055): one terminal event per replyTo, never both
export type RunFailedReason = 'upstream_unreachable' | 'quota_limit' | 'auth' | 'other'
export type RunQuota = { used: number; total: number; resetAt: number | null }

export type TrackedRun = {
  keyId: string
  replyTo: string
  botId: string
  accountId: string
  projectId: string
}

type Entry = TrackedRun & { state: 'pending' | 'started' | 'failed'; at: number }

const PREFIX = 'hark_'
const raw = (id: string): string => (id.startsWith(PREFIX) ? id.slice(PREFIX.length) : id)
// A run is watched at most 6 hours (FOLLOW_MAX_MS) plus the first-reply wait; keep entries a bit longer
const RUN_TTL_MS = 7 * 60 * 60_000
const RUN_MAX = 2000

/**
 * Sends the gateway accepted and still owes a run.started / run.failed. The first of start() / fail()
 * for a replyTo wins and the other becomes a no-op, so a fragment that shows up after a failure (or a
 * late failure after the run started) never produces a second lifecycle event.
 */
export class RunTracker {
  private readonly runs = new Map<string, Entry>()

  track(run: TrackedRun, now = Date.now()): void {
    if (!run.replyTo) return
    for (const [id, entry] of this.runs) if (now - entry.at > RUN_TTL_MS) this.runs.delete(id)
    while (this.runs.size >= RUN_MAX) this.runs.delete(this.runs.keys().next().value!)
    this.runs.set(raw(run.replyTo), { ...run, state: 'pending', at: now })
  }

  /** First upstream fragment for replyTo: returns the run once, then null. */
  start(replyTo: string): TrackedRun | null {
    return this.settle(replyTo, 'started')
  }

  /** Upstream failed before any fragment: returns the run once, then null (also null after start). */
  fail(replyTo: string): TrackedRun | null {
    return this.settle(replyTo, 'failed')
  }

  pending(replyTo: string): boolean {
    return this.runs.get(raw(replyTo))?.state === 'pending'
  }

  private settle(replyTo: string, state: 'started' | 'failed'): TrackedRun | null {
    if (!replyTo) return null
    const entry = this.runs.get(raw(replyTo))
    if (!entry || entry.state !== 'pending') return null
    entry.state = state
    const { state: _state, at: _at, ...run } = entry
    return run
  }
}

const QUOTA_RE = /quota|usage[ _-]?limit|limit reached|cost[ _-]?capped|out of (credits|tokens)|insufficient (credits|balance|quota)|credits? (exhausted|used up)|额度|用量|余额不足/i
const AUTH_RE = /unauthori[sz]ed|signed[ _-]?out|not signed in|session (expired|invalid)|login required|re-?login|invalid (token|credentials)|未登录|登录已失效/i
const NET_RE = /ECONN(REFUSED|RESET|ABORTED)|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPIPE|socket|proxy|tunnel|fetch failed|network|timed? ?out|TLS|certificate|出口 ?IP/i

/**
 * Map an upstream failure to the run.failed reason. Hark answers 403 when the account's egress IP is
 * blocked (the REST layer turns it into code hark_forbidden), so that is upstream_unreachable, not auth.
 * A bare 429 is egress throttling for Hark (isHarkEgressFailure); only quota wording makes it quota_limit.
 */
export function classifyRunFailure(input: { status?: number; code?: string; message?: string; jobStatus?: string }): RunFailedReason {
  const message = input.message || ''
  const status = input.status
  if (/^cost_capped$/i.test(input.jobStatus || '') || QUOTA_RE.test(message) || input.code === 'quota_limit') return 'quota_limit'
  if (input.code === 'hark_forbidden') return 'upstream_unreachable'
  if (status === 401 || status === 403 || AUTH_RE.test(message)) return 'auth'
  // status 0: harkIpc's answer for a request that never got an HTTP response
  if (status === 0 || status === 407 || status === 408 || status === 429 || (status !== undefined && status >= 500) || NET_RE.test(message)) {
    return 'upstream_unreachable'
  }
  return 'other'
}

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return null
}

function time(value: unknown): number | null {
  const n = num(value)
  if (n !== null) return n < 1e12 ? n * 1000 : n
  if (typeof value === 'string') {
    const ms = Date.parse(value)
    return Number.isFinite(ms) ? ms : null
  }
  return null
}

/**
 * {used,total,resetAt(ms)} from Hark's /billing/summary (meters.harkTokens daily / pool, the same fields the
 * sidebar reads). Picks the exhausted meter, else the fuller one; null when the summary has neither.
 */
export function quotaFromHarkSummary(rawSummary: unknown): RunQuota | null {
  const root = rawSummary && typeof rawSummary === 'object' ? (rawSummary as Record<string, unknown>) : null
  if (!root) return null
  const pick = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' ? (value as Record<string, unknown>) : null)
  const meters = pick(root['meters']) ?? root
  const tokens = pick(meters['harkTokens']) ?? pick(root['harkTokens']) ?? meters
  const meter = (used: unknown, limit: unknown, reset: unknown): RunQuota | null => {
    const u = num(used)
    const t = num(limit)
    return u !== null && t !== null && t > 0 ? { used: u, total: t, resetAt: time(reset) } : null
  }
  const all = [
    meter(tokens['dailyUsed'], tokens['dailyLimit'], tokens['dailyResetsAt']),
    meter(tokens['poolUsed'], tokens['poolLimit'], tokens['poolResetsAt'])
  ].filter((item): item is RunQuota => item !== null)
  if (all.length === 0) return null
  return all.find((item) => item.used >= item.total) ?? all.sort((a, b) => b.used / b.total - a.used / a.total)[0]!
}
