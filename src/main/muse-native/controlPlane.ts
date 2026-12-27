/**
 * muse.ai HTTPS control plane: wake / lease / token / notary.
 * Uses the account partition's own cookies via `session.fetch` — this module
 * never reads, stores or logs cookie or token values.
 */

import { setTimeout as delay } from 'node:timers/promises'
import {
  buildChromeClientHints,
  chromeVersionFromUserAgent,
  cleanChromeUserAgentForGoogle,
  inferPlatformFromUa
} from '../chromeClientHints'

const ORIGIN = 'https://muse.ai'
const REQUEST_TIMEOUT_MS = 20_000

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>

export interface GatewayCreds {
  vmId: string
  vmName: string
  gatewayUrl: string
  authToken: string
  notaryToken?: string
}

export interface MuseControlPlaneOptions {
  /** Clean desktop Chrome UA shared with login windows and the Noise WSS handshake. */
  userAgent?: string
}

export class MuseControlPlaneError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: 'signed_out' | 'vm_unavailable' | 'cvm_required' | 'http' | 'egress'
  ) {
    super(message)
    this.name = 'MuseControlPlaneError'
  }
}

function vmIdFromGateway(url: string): string | null {
  const m = /^wss:\/\/([a-z0-9-]{8,64})\.metaaivm\.com\/?/i.exec(url.trim())
  return m ? m[1]!.toLowerCase() : null
}

export class MuseControlPlane {
  private lease: { vmId: string; vmName: string; gatewayUrl: string } | null = null
  private wakeRetry = 0
  private readonly userAgent: string
  private readonly clientHints: ReturnType<typeof buildChromeClientHints>

  constructor(private readonly fetchFn: FetchFn, opts: MuseControlPlaneOptions = {}) {
    this.userAgent = opts.userAgent || cleanChromeUserAgentForGoogle('')
    this.clientHints = buildChromeClientHints(
      chromeVersionFromUserAgent(this.userAgent),
      inferPlatformFromUa(this.userAgent)
    )
  }

  private async post(path: string, body: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
    let lastErr: unknown
    for (let attempt = 0; attempt < 3; attempt++) {
      signal?.throwIfAborted()
      if (attempt > 0) {
        await delay(300 * attempt, undefined, { signal })
        signal?.throwIfAborted()
      }
      try {
        const res = await this.fetchFn(ORIGIN + path, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'Accept-Language': 'en-US,en;q=0.9,zh-CN;q=0.8',
            Origin: ORIGIN,
            Referer: ORIGIN + '/',
            'User-Agent': this.userAgent,
            'Sec-Ch-Ua': this.clientHints.secChUa,
            'Sec-Ch-Ua-Mobile': '?0',
            'Sec-Ch-Ua-Platform': this.clientHints.secChUaPlatform,
            'Sec-Fetch-Site': 'same-origin',
            'Sec-Fetch-Mode': 'cors',
            'Sec-Fetch-Dest': 'empty'
          },
          body: JSON.stringify(body ?? {}),
          signal: signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        })
        signal?.throwIfAborted()
        let json: Record<string, unknown> = {}
        try {
          json = (await res.json()) as Record<string, unknown>
        } catch {
          /* non-JSON */
        }
        if (res.status === 401 || res.status === 403) {
          throw new MuseControlPlaneError(`${path}: not signed in (${res.status})`, res.status, 'signed_out')
        }
        // muse.ai refuses this exit IP; another attempt from the same exit gets the same answer.
        if (res.status === 503 && json['code'] === 'lease_rejected') {
          throw new MuseControlPlaneError(`${path}: HTTP 503 lease_rejected`, res.status, 'egress')
        }
        if ((res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) && attempt < 2) {
          lastErr = new MuseControlPlaneError(`${path}: HTTP ${res.status}`, res.status, 'http')
          continue
        }
        if (!res.ok) {
          const err = typeof json['error'] === 'string' ? (json['error'] as string).slice(0, 120) : ''
          throw new MuseControlPlaneError(`${path}: HTTP ${res.status}${err ? ` ${err}` : ''}`, res.status, 'http')
        }
        return json
      } catch (err) {
        lastErr = err
        signal?.throwIfAborted()
        if (err instanceof MuseControlPlaneError) throw err
        // A timeout or a refused/failed tunnel is the account's egress proxy, not muse.ai.
        const message = `${path}: ${err instanceof Error ? err.message : String(err)}`
        if (err instanceof Error && err.name === 'TimeoutError') throw new MuseControlPlaneError(message, undefined, 'egress')
        if (attempt >= 2) throw new MuseControlPlaneError(message, undefined, 'egress')
      }
    }
    throw lastErr instanceof Error ? lastErr : new MuseControlPlaneError(`${path}: failed`, undefined, 'http')
  }

  async authCheck(): Promise<{ ok: boolean; viewerId: string }> {
    const d = await this.post('/api/auth/check', {})
    return { ok: d['ok'] === true, viewerId: String(d['viewer_id'] ?? '') }
  }

  async wake(signal?: AbortSignal): Promise<void> {
    try {
      await this.post('/api/hatch/vm/wake', { vm_id: this.lease?.vmId, retry_count: this.wakeRetry++ }, signal)
    } catch (e) {
      signal?.throwIfAborted()
      if (e instanceof MuseControlPlaneError && e.code === 'egress') throw e
    }
  }

  async leaseVm(signal?: AbortSignal): Promise<{ vmId: string; vmName: string; gatewayUrl: string }> {
    let last: unknown
    let firstError: unknown
    for (const vmType of ['standard', 'hatch_vm']) {
      try {
        signal?.throwIfAborted()
        const d = await this.post('/api/hatch/lease-vm', { vmType }, signal)
        signal?.throwIfAborted()
        const gatewayUrl = typeof d['gatewayUrl'] === 'string' ? (d['gatewayUrl'] as string) : ''
        const vmName = typeof d['vmName'] === 'string' ? (d['vmName'] as string) : ''
        const vmId = (typeof d['vmId'] === 'string' && d['vmId']) || vmIdFromGateway(gatewayUrl) || vmName
        if (d['status'] === 'assigned' && gatewayUrl && vmId) {
          this.lease = { vmId: String(vmId), vmName: vmName || String(vmId), gatewayUrl }
          return this.lease
        }
        last = new MuseControlPlaneError(`lease-vm: status ${String(d['status'] ?? 'unknown')}`, undefined, 'vm_unavailable')
      } catch (e) {
        signal?.throwIfAborted()
        if (e instanceof MuseControlPlaneError && (e.code === 'signed_out' || e.code === 'egress')) throw e
        if (firstError === undefined) firstError = e
        last = e
      }
    }
    const primary = firstError ?? last
    throw primary instanceof Error ? primary : new MuseControlPlaneError('lease-vm failed', undefined, 'vm_unavailable')
  }

  /** Full credential fetch for a Noise connect. */
  async credentials(opts: { forceRefresh?: boolean; signal?: AbortSignal } = {}): Promise<GatewayCreds> {
    const { signal } = opts
    await this.wake(signal)
    const lease = this.lease && !opts.forceRefresh ? this.lease : await this.leaseVm(signal)
    const body: Record<string, unknown> = { vmAddress: lease.gatewayUrl, vmName: lease.vmName }
    if (opts.forceRefresh) body['force_refresh'] = true
    const t = await this.post('/api/hatch/token', body, signal)
    const authToken = typeof t['token'] === 'string' ? (t['token'] as string) : ''
    if (!authToken) throw new MuseControlPlaneError('hatch/token: no token', undefined, 'http')
    let notaryToken = typeof t['notary_token'] === 'string' ? (t['notary_token'] as string) : undefined
    if (!notaryToken) {
      try {
        const n = await this.post('/api/hatch/noise-notary-token', { vmName: lease.vmName }, signal)
        const v = n['notaryToken'] ?? n['notary_token']
        if (typeof v === 'string' && v.trim()) notaryToken = v.trim()
      } catch {
        signal?.throwIfAborted()
        /* optional */
      }
    }
    // delegation.* notary tokens need a client-side endorsement (CVM path); skip them.
    if (notaryToken?.startsWith('delegation.')) notaryToken = undefined
    return { ...lease, authToken, notaryToken }
  }
}
