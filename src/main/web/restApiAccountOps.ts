import type { IncomingMessage, ServerResponse } from 'node:http'
import { parseAccountOp, type AccountOp } from '@shared/accountOps'
import { acceptReplicaOps, accountLog, pageCredentials } from '../accountLog/accountLogIpc'
import { pageMuseVault } from '../accountLog/accountLogIpc'

const MAX_WAIT_S = 25
const PAGE_LIMIT = 500

export interface AccountOpsRouteContext {
  req: IncomingMessage
  res: ServerResponse
  parts: string[]
  method: string
  url: URL
  readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>>
  sendJson(res: ServerResponse, status: number, value: unknown): void
}

function waitForAppend(req: IncomingMessage, waitMs: number): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      unsubscribe()
      req.off('close', done)
      resolve()
    }
    const timer = setTimeout(done, waitMs)
    const unsubscribe = accountLog().onAppend(done)
    req.once('close', done)
  })
}

/**
 * Primary side of account replication.
 * GET  /api/v1/account-ops?after=N&wait=S[&credentials=1] long-polls ops after seq N.
 * POST /api/v1/account-ops {ops, credentials} ingests a replica's ops once each.
 */
export async function handleAccountOpsRoute(ctx: AccountOpsRouteContext): Promise<boolean> {
  const { req, res, parts, method, url } = ctx
  if (parts[2] !== 'account-ops' || parts.length !== 3) return false
  const log = accountLog()

  if (method === 'GET') {
    const after = Math.max(0, Math.floor(Number(url.searchParams.get('after')) || 0))
    const waitS = Math.min(MAX_WAIT_S, Math.max(0, Number(url.searchParams.get('wait')) || 0))
    if (log.head() <= after && waitS > 0) await waitForAppend(req, waitS * 1000)
    if (req.destroyed) return true
    const ops = log.since(after, PAGE_LIMIT)
    const credentials = url.searchParams.get('credentials') === '1' ? await pageCredentials(ops) : undefined
    const vault = url.searchParams.get('credentials') === '1' ? await pageMuseVault() : undefined
    ctx.sendJson(res, 200, {
      ok: true,
      ops,
      head: log.head(),
      nodeId: log.nodeId,
      ...(credentials ? { credentials } : {}),
      ...(vault ? { vault } : {})
    })
    return true
  }

  if (method === 'POST') {
    const body = await ctx.readJsonBody(req)
    const ops = (Array.isArray(body['ops']) ? body['ops'] : [])
      .map(parseAccountOp)
      .filter((op): op is AccountOp => op !== null)
    const credentials: Record<string, string> = {}
    const raw = body['credentials']
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [account, value] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof value === 'string' && value) credentials[account] = value
      }
    }
    const accepted = await acceptReplicaOps(ops, credentials)
    ctx.sendJson(res, 200, { ok: true, accepted: accepted.length, head: log.head() })
    return true
  }

  ctx.sendJson(res, 405, { ok: false, error: { code: 'method_not_allowed', message: '只支持 GET 和 POST' } })
  return true
}
