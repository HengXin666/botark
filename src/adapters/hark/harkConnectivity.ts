/**
 * Hark account connectivity: "online" means the gateway can send the account a
 * message and get a reply, whether or not its cloud Agent is working.
 *
 * One probe (`authStatus`) is classified into four outcomes:
 *  - ok         signed in and app.hark.com answered        -> online
 *  - signedOut  Hark said this session is not signed in    -> offline, no IP swap
 *  - egress     the exit IP cannot reach Hark (Cloudflare 403, proxy refused)
 *                                                           -> swap proxy, probe again
 *  - transient  timeout / 5xx / blip                        -> probe again once, then
 *                                                              treat as an exit problem
 *
 * The account is only reported offline at the end of `resolveHarkConnectivity`:
 * after the session is known to be gone, or after a bounded number of proxy
 * swaps (with backoff) still could not reach Hark.
 */

export type HarkConnectivityKind = 'ok' | 'signedOut' | 'egress' | 'transient'

/** The subset of `HarkAuthStatus` this module reads. */
export interface HarkProbeStatus {
  signedIn: boolean
  /** The probe itself failed (network/proxy), so it says nothing about the session. */
  unavailable?: boolean
  handle?: string
  displayName?: string
  error?: { status?: number; code?: string; message: string }
}

export interface HarkConnectivityOptions {
  /** Probes repeated without a swap when the failure looks transient. */
  transientRetries: number
  /** Proxy swaps before giving up. */
  maxRotations: number
  /** Wait before each re-probe; the last value repeats. */
  backoffMs: readonly number[]
}

export const DEFAULT_HARK_CONNECTIVITY: HarkConnectivityOptions = {
  transientRetries: 1,
  maxRotations: 3,
  backoffMs: [2_000, 5_000, 10_000]
}

export interface HarkConnectivityDeps {
  probe(): Promise<HarkProbeStatus>
  /** Swap this account to another pool exit; false when none is available. */
  rotate(): Promise<boolean>
  sleep(ms: number): Promise<void>
  log?(message: string): void
}

export type HarkConnectivityResult =
  | { status: 'online'; probe: HarkProbeStatus; rotations: number }
  | {
      status: 'offline'
      reason: 'signedOut' | 'rotationFailed' | 'exhausted'
      detail: string
      rotations: number
    }

export const HARK_SIGNED_OUT_DETAIL = '需要重新登录 Hark'

const EGRESS_MESSAGE_RE =
  /cloudflare|ERR_PROXY|ERR_TUNNEL|ERR_SOCKS|ERR_CONNECTION_(REFUSED|RESET|CLOSED)|ERR_ADDRESS_UNREACHABLE|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|socket hang up|proxy|tunnel|代理/i

/** Classify an error thrown by a Hark call (send, poll, read). */
export function classifyHarkError(error: unknown): Exclude<HarkConnectivityKind, 'ok'> {
  const record = (error && typeof error === 'object' ? error : {}) as {
    status?: unknown
    code?: unknown
    message?: unknown
  }
  const status = typeof record.status === 'number' ? record.status : undefined
  const code = typeof record.code === 'string' ? record.code : ''
  const message = typeof record.message === 'string' ? record.message : String(error ?? '')
  if (code === 'hark_cloudflare_403' || status === 403 || status === 407) return 'egress'
  if (status === 401 || code === 'not-connected' || code === 'unknown-account') return 'signedOut'
  if (EGRESS_MESSAGE_RE.test(message)) return 'egress'
  // HarkAdapter surfaces upstream failures as "Hark API error 403 ..." text.
  if (/\b(403|407)\b/.test(message)) return 'egress'
  if (/\b401\b|unauthori[sz]ed|unauthenticated|not signed in|session (has )?expired/i.test(message)) {
    return 'signedOut'
  }
  return 'transient'
}

/** Classify one `authStatus` answer. */
export function classifyHarkProbe(status: HarkProbeStatus): HarkConnectivityKind {
  if (status.signedIn) return 'ok'
  if (!status.error && !status.unavailable) return 'signedOut'
  return classifyHarkError(status.error ?? {})
}

function probeMessage(status: HarkProbeStatus): string {
  return status.error?.message?.trim() || '无法访问 app.hark.com'
}

/**
 * Probe, and on an exit problem swap the proxy and probe again, at most
 * `maxRotations` times with backoff. Never reports offline for a single
 * transient failure, and never swaps proxies for a signed-out account.
 */
export async function resolveHarkConnectivity(
  deps: HarkConnectivityDeps,
  options: HarkConnectivityOptions = DEFAULT_HARK_CONNECTIVITY
): Promise<HarkConnectivityResult> {
  const backoff = (index: number): number =>
    options.backoffMs.length === 0 ? 0 : options.backoffMs[Math.min(index, options.backoffMs.length - 1)]!
  let rotations = 0
  let transientLeft = options.transientRetries
  for (;;) {
    const status: HarkProbeStatus = await deps.probe().catch((error: unknown) => ({
      signedIn: false,
      unavailable: true,
      error: { message: error instanceof Error ? error.message : String(error) }
    }))
    const kind = classifyHarkProbe(status)
    if (kind === 'ok') return { status: 'online', probe: status, rotations }
    if (kind === 'signedOut') {
      return { status: 'offline', reason: 'signedOut', detail: HARK_SIGNED_OUT_DETAIL, rotations }
    }
    const message = probeMessage(status)
    if (kind === 'transient' && transientLeft > 0) {
      transientLeft -= 1
      await deps.sleep(backoff(0))
      continue
    }
    if (rotations >= options.maxRotations) {
      return {
        status: 'offline',
        reason: 'exhausted',
        detail: `已自动换 ${rotations} 次 IP, 仍无法访问 Hark: ${message}`,
        rotations
      }
    }
    const rotated = await deps.rotate().catch(() => false)
    if (!rotated) {
      return {
        status: 'offline',
        reason: 'rotationFailed',
        detail: `出口 IP 无法访问 Hark, 自动换 IP 失败 (代理池暂无可用出口): ${message}`,
        rotations
      }
    }
    rotations += 1
    deps.log?.(`换 IP 第 ${rotations} 次 (${kind}): ${message}`)
    await deps.sleep(backoff(rotations - 1))
  }
}
