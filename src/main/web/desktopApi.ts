/**
 * Desktop local REST API: the same /api/v1/* RestApi the web gateway serves,
 * exposed by the desktop app (non --web) on 127.0.0.1 only, so local tools
 * (e.g. hxoad's cloud-agent plugin) can drive the user's running BotArk.
 *
 * REST + its SSE event stream only: no web UI, no password login, no
 * websocket UI bridge. This file holds the Electron-free pieces (config,
 * token bootstrap, HTTP server) so they are unit-testable; desktopApiMain.ts
 * wires them to the Electron main process.
 *
 * Env:
 *   BOTARK_DESKTOP_API=0          disable
 *   BOTARK_DESKTOP_API_PORT=<n>   port (default 29179; 0 = ephemeral)
 *   BOTARK_API_TOKEN[_FILE]       extra operator bearer, same as web mode
 * Auth: bearer = managed bk_ keys (userData/api-keys.json), the local token
 * in userData/local-api-token (created 0600 on first start), or the env token.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import type { ApiKeyIdentity } from '@shared/apiKeys'

export const DESKTOP_API_DEFAULT_PORT = 29179
export const DESKTOP_API_HOST = '127.0.0.1'
export const LOCAL_API_TOKEN_FILE = 'local-api-token'
export const LOCAL_TOKEN_KEY_ID = 'desktop-local-token'
const LOCAL_TOKEN_PREFIX = 'bkl_'

export interface DesktopApiConfig {
  enabled: boolean
  port: number
}

export function desktopApiConfig(env: NodeJS.ProcessEnv = process.env): DesktopApiConfig {
  const flag = env['BOTARK_DESKTOP_API']?.trim().toLowerCase()
  const enabled = !(flag === '0' || flag === 'false' || flag === 'off' || flag === 'no')
  const raw = env['BOTARK_DESKTOP_API_PORT']?.trim()
  const parsed = raw ? Number(raw) : DESKTOP_API_DEFAULT_PORT
  const port = Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535 ? parsed : DESKTOP_API_DEFAULT_PORT
  return { enabled, port }
}

export function localApiTokenPath(dir: string): string {
  return join(dir, LOCAL_API_TOKEN_FILE)
}

/**
 * Read userData/local-api-token, creating it (0600) when missing or empty.
 * An existing file is kept as is; only its mode is tightened back to 0600.
 */
export function ensureLocalApiToken(dir: string): string {
  const path = localApiTokenPath(dir)
  if (existsSync(path)) {
    const existing = readFileSync(path, 'utf8').trim()
    if (existing.length >= 16) {
      if (process.platform !== 'win32' && (statSync(path).mode & 0o077) !== 0) chmodSync(path, 0o600)
      return existing
    }
  }
  mkdirSync(dir, { recursive: true })
  const token = LOCAL_TOKEN_PREFIX + randomBytes(32).toString('base64url')
  writeFileSync(path, token + '\n', { mode: 0o600 })
  if (process.platform !== 'win32') chmodSync(path, 0o600)
  return token
}

/** Bearer check for the local token, constant-time. */
export function localTokenAuthenticator(token: string): (supplied: string) => ApiKeyIdentity | null {
  const expected = createHash('sha256').update(token).digest()
  return (supplied) => {
    if (!supplied) return null
    const digest = createHash('sha256').update(supplied).digest()
    if (!timingSafeEqual(digest, expected)) return null
    return { id: LOCAL_TOKEN_KEY_ID, name: 'Desktop local token' }
  }
}

export type RestHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(value))
}

/** Browsers must not reach the local API from a web page (DNS rebinding / CSRF). */
function hostAllowed(req: IncomingMessage, port: number): boolean {
  const host = String(req.headers.host || '').toLowerCase()
  if (!host) return true
  return host === '127.0.0.1:' + port || host === 'localhost:' + port || host === '127.0.0.1' || host === 'localhost'
}

export interface DesktopApiServer {
  server: Server
  port: number
  close: () => Promise<void>
}

/** Start the REST-only HTTP server on 127.0.0.1 (never any other interface). */
export function startDesktopApiServer(handle: RestHandler, port: number): Promise<DesktopApiServer> {
  let boundPort = port
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://' + DESKTOP_API_HOST)
    if (!hostAllowed(req, boundPort)) {
      sendJson(res, 421, { ok: false, error: { code: 'bad_host', message: 'Host not allowed' } })
      return
    }
    void handle(req, res, url)
      .then((handled) => {
        if (!handled) sendJson(res, 404, { ok: false, error: { code: 'not_found', message: 'Only /api/v1/* is served here' } })
      })
      .catch(() => {
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: { code: 'internal', message: 'Internal error' } })
        else res.end()
      })
  })
  return new Promise((resolvePromise, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = (): void => {
      server.off('error', onError)
      const address = server.address()
      boundPort = typeof address === 'object' && address ? address.port : port
      resolvePromise({
        server,
        port: boundPort,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections?.()
            server.close(() => done())
          })
      })
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, DESKTOP_API_HOST)
  })
}
