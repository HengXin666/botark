import { mkdtempSync, rmSync, statSync, writeFileSync, chmodSync, readFileSync } from 'node:fs'
import { request } from 'node:http'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DESKTOP_API_DEFAULT_PORT,
  desktopApiConfig,
  ensureLocalApiToken,
  LOCAL_TOKEN_KEY_ID,
  localApiTokenPath,
  localTokenAuthenticator,
  startDesktopApiServer
} from './desktopApi'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'botark-desktop-api-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('desktopApiConfig', () => {
  it('is on by default at 29179', () => {
    expect(desktopApiConfig({})).toEqual({ enabled: true, port: DESKTOP_API_DEFAULT_PORT })
    expect(DESKTOP_API_DEFAULT_PORT).toBe(29179)
  })
  it('is disabled by BOTARK_DESKTOP_API=0', () => {
    expect(desktopApiConfig({ BOTARK_DESKTOP_API: '0' }).enabled).toBe(false)
    expect(desktopApiConfig({ BOTARK_DESKTOP_API: 'off' }).enabled).toBe(false)
    expect(desktopApiConfig({ BOTARK_DESKTOP_API: '1' }).enabled).toBe(true)
  })
  it('takes BOTARK_DESKTOP_API_PORT and ignores garbage', () => {
    expect(desktopApiConfig({ BOTARK_DESKTOP_API_PORT: '31000' }).port).toBe(31000)
    expect(desktopApiConfig({ BOTARK_DESKTOP_API_PORT: 'nope' }).port).toBe(DESKTOP_API_DEFAULT_PORT)
    expect(desktopApiConfig({ BOTARK_DESKTOP_API_PORT: '70000' }).port).toBe(DESKTOP_API_DEFAULT_PORT)
  })
})

describe('local api token', () => {
  it('creates the token file 0600 once and keeps it', () => {
    const dir = tempDir()
    const token = ensureLocalApiToken(dir)
    expect(token).toMatch(/^bkl_[A-Za-z0-9_-]{40,}$/)
    const path = localApiTokenPath(dir)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(readFileSync(path, 'utf8').trim()).toBe(token)
    expect(ensureLocalApiToken(dir)).toBe(token)
  })
  it('tightens a loose existing file and regenerates an empty one', () => {
    const dir = tempDir()
    const path = localApiTokenPath(dir)
    writeFileSync(path, 'operator-chosen-token-123456\n')
    chmodSync(path, 0o644)
    expect(ensureLocalApiToken(dir)).toBe('operator-chosen-token-123456')
    expect(statSync(path).mode & 0o777).toBe(0o600)
    writeFileSync(path, '')
    expect(ensureLocalApiToken(dir)).toMatch(/^bkl_/)
  })
  it('authenticates only the exact token', () => {
    const check = localTokenAuthenticator('bkl_secret-value-abcdefgh')
    expect(check('bkl_secret-value-abcdefgh')).toEqual({ id: LOCAL_TOKEN_KEY_ID, name: 'Desktop local token' })
    expect(check('bkl_secret-value-abcdefgX')).toBeNull()
    expect(check('')).toBeNull()
  })
})

function get(port: number, path: string, host = '127.0.0.1', headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host, port, path, headers, timeout: 2000 }, (res) => {
      let body = ''
      res.on('data', (chunk) => (body += chunk))
      res.on('end', () => resolve({ status: res.statusCode || 0, body }))
    })
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.end()
  })
}

describe('startDesktopApiServer', () => {
  it('binds 127.0.0.1 only and serves only what the REST handler claims', async () => {
    const started = await startDesktopApiServer(async (_req, res, url) => {
      if (!url.pathname.startsWith('/api/v1/')) return false
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
      return true
    }, 0)
    try {
      const address = started.server.address()
      expect(typeof address === 'object' && address?.address).toBe('127.0.0.1')
      expect((await get(started.port, '/api/v1/health')).status).toBe(200)
      expect((await get(started.port, '/')).status).toBe(404)
      // DNS-rebinding guard: a foreign Host header is refused
      expect((await get(started.port, '/api/v1/health', '127.0.0.1', { Host: 'evil.example:' + started.port })).status).toBe(421)
      // not reachable on any other interface
      const external = Object.values(networkInterfaces())
        .flat()
        .find((item) => item && item.family === 'IPv4' && !item.internal)
      if (external) await expect(get(started.port, '/api/v1/health', external.address)).rejects.toThrow()
    } finally {
      await started.close()
    }
  })
  it('rejects when the port is taken', async () => {
    const first = await startDesktopApiServer(async () => false, 0)
    try {
      await expect(startDesktopApiServer(async () => false, first.port)).rejects.toThrow(/EADDRINUSE/)
    } finally {
      await first.close()
    }
  })
})
