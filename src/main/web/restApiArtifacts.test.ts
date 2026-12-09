import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { MobileWorkspaceSnapshot } from '@shared/mobileSync'
import { ApiError, RestApi, resolveArtifactRef } from './restApi'

const TOKEN = 'test-api-token-artifacts-123456'
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])

const snapshot = {
  version: 1,
  updatedAtMs: Date.now(),
  hostName: 'test',
  selectedBotId: null,
  groups: [],
  bots: [],
  accounts: {
    h1: { id: 'h1', platformId: 'hark', displayName: 'Hark One', handle: 'one@example.com', status: 'online' },
    g1: { id: 'g1', platformId: 'grok', displayName: 'Grok', handle: 'g@example.com', status: 'online' }
  },
  messages: {},
  approvals: {}
} as unknown as MobileWorkspaceSnapshot

const downloads: Array<Record<string, unknown>> = []
const api = new RestApi({
  version: '1.0.0-test',
  getSnapshot: () => snapshot,
  invokeIpc: async (channel, args) => {
    const request = args[0] as Record<string, unknown>
    if (channel !== 'bothub:hark:rpc' || request.op !== 'downloadArtifact') return { ok: false, status: 500, message: 'unexpected' }
    downloads.push(request)
    const ref = String(request.fileId ?? request.url ?? '')
    if (ref.includes('missing')) return { ok: false, status: 404, code: 'artifact_not_found', message: 'Hark artifact URL or S3 key could not be resolved' }
    if (ref.includes('spa')) {
      return { ok: true, data: { dataBase64: Buffer.from('<html></html>').toString('base64'), mimeType: 'text/html', filename: 'spa' } }
    }
    return { ok: true, data: { dataBase64: PNG.toString('base64'), mimeType: 'image/png', filename: '图表 chart.png' } }
  },
  apiToken: TOKEN
})

let server: Server
let base: string

beforeAll(async () => {
  server = createServer((req, res) => {
    void api.handle(req, res, new URL(req.url || '/', 'http://localhost')).then((handled) => {
      if (!handled) {
        res.writeHead(404)
        res.end()
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no address')
  base = 'http://127.0.0.1:' + address.port
})

afterAll(async () => {
  api.dispose()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

function get(account: string, ref: string | null, token: string | null = TOKEN): Promise<Response> {
  const query = ref === null ? '' : '?ref=' + encodeURIComponent(ref)
  return fetch(`${base}/api/v1/accounts/${account}/artifacts${query}`, {
    headers: token ? { Authorization: 'Bearer ' + token } : {}
  })
}

function badRef(ref: string): void {
  expect(() => resolveArtifactRef(ref, 'h1')).toThrow(ApiError)
  try {
    resolveArtifactRef(ref, 'h1')
  } catch (error) {
    expect((error as ApiError).status).toBe(400)
  }
}

describe('resolveArtifactRef', () => {
  it('accepts Hark internal references and relative keys', () => {
    expect(resolveArtifactRef('harkatt://users/u1/out/chart.png', 'h1')).toEqual({ kind: 'key', key: 'users/u1/out/chart.png' })
    expect(resolveArtifactRef('harkfile://outputs/report.pdf', 'h1')).toEqual({ kind: 'key', key: 'outputs/report.pdf' })
    expect(resolveArtifactRef('outputs/report.pdf', 'h1')).toEqual({ kind: 'key', key: 'outputs/report.pdf' })
    expect(resolveArtifactRef('/api/files/abc', 'h1')).toEqual({ kind: 'url', url: 'https://app.hark.com/api/files/abc' })
  })

  it('accepts Hark and presigned storage https URLs only', () => {
    expect(resolveArtifactRef('https://app.hark.com/api/files/x.png', 'h1')).toMatchObject({ kind: 'url' })
    expect(resolveArtifactRef('https://files.hark.com/x.png', 'h1')).toMatchObject({ kind: 'url' })
    const signed = 'https://bucket.s3.us-east-1.amazonaws.com/k/x.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=abc'
    expect(resolveArtifactRef(signed, 'h1')).toEqual({ kind: 'url', url: signed })
    expect(resolveArtifactRef('harkatt://' + signed, 'h1')).toEqual({ kind: 'url', url: signed })
    badRef('https://bucket.s3.amazonaws.com/k/x.png')
    badRef('https://evil.example.com/x.png')
    badRef('https://hark.com.evil.example/x.png')
    badRef('http://app.hark.com/x.png')
    badRef('https://user:pw@app.hark.com/x.png')
    badRef('https://app.hark.com:8443/x.png')
    badRef('https://169.254.169.254/latest/meta-data')
  })

  it('rejects other schemes and malformed references', () => {
    badRef('')
    badRef('file:///etc/passwd')
    badRef('ftp://app.hark.com/x')
    badRef('//evil.example.com/x')
    badRef('harkatt://')
    badRef('harkatt://file:///etc/passwd')
    badRef('a/../../secret')
    badRef('a\\b')
    badRef('a\nb')
    badRef('x'.repeat(1025))
  })

  it('unwraps this API\'s own artifacts URL for the same account only', () => {
    const own = 'https://botark.example.com/api/v1/accounts/h1/artifacts?ref=' + encodeURIComponent('harkatt://k/x.png')
    expect(resolveArtifactRef(own, 'h1')).toEqual({ kind: 'key', key: 'k/x.png' })
    expect(resolveArtifactRef('/api/v1/accounts/h1/artifacts?ref=harkfile%3A%2F%2Fk%2Fy.pdf', 'h1')).toEqual({ kind: 'key', key: 'k/y.pdf' })
    badRef('https://botark.example.com/api/v1/accounts/other/artifacts?ref=harkatt%3A%2F%2Fk')
  })
})

describe('GET /api/v1/accounts/:id/artifacts', () => {
  it('requires a bearer token', async () => {
    const res = await get('h1', 'harkatt://k/x.png', null)
    expect(res.status).toBe(401)
  })

  it('streams the file with type, length and filename', async () => {
    const res = await get('h1', 'harkatt://users/u1/chart.png')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('content-length')).toBe(String(PNG.byteLength))
    expect(res.headers.get('content-disposition')).toContain("filename*=UTF-8''%E5%9B%BE%E8%A1%A8%20chart.png")
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG)
    expect(downloads.at(-1)).toMatchObject({ accountId: 'h1', op: 'downloadArtifact', fileId: 'users/u1/chart.png' })
  })

  it('passes allowed https URLs through as url', async () => {
    const res = await get('h1', 'https://app.hark.com/api/files/x.png')
    expect(res.status).toBe(200)
    expect(downloads.at(-1)).toMatchObject({ url: 'https://app.hark.com/api/files/x.png' })
  })

  it('rejects foreign URLs without calling Hark', async () => {
    const before = downloads.length
    const res = await get('h1', 'https://evil.example.com/x.png')
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid_ref')
    const missing = await get('h1', null)
    expect(missing.status).toBe(400)
    expect(downloads.length).toBe(before)
  })

  it('returns 404 for unknown files, SPA fallbacks and unknown accounts', async () => {
    const missing = await get('h1', 'harkatt://missing/x.png')
    expect(missing.status).toBe(404)
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('artifact_not_found')
    const spa = await get('h1', '/spa/x.png')
    expect(spa.status).toBe(404)
    const account = await get('nope', 'harkatt://k/x.png')
    expect(account.status).toBe(404)
    expect(((await account.json()) as { error: { code: string } }).error.code).toBe('account_not_found')
  })

  it('returns 501 for non-Hark accounts', async () => {
    const res = await get('g1', 'harkatt://k/x.png')
    expect(res.status).toBe(501)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('platform_not_supported')
  })
})
