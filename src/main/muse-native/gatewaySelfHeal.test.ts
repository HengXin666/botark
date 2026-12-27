import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  computeSessionPathFallback,
  extractRequiredMethodPath,
  MuseNativeGateway,
  requiresParamsEnvelope
} from './gateway'
import { extractStartedSessionId } from './sessions'

function makeGatewayWithResponder(
  responder: (req: { verb: string; path: string; body: Record<string, unknown> }) => {
    status: number
    body: unknown
  }
) {
  const gw = new MuseNativeGateway({ fetch: vi.fn() as unknown as typeof fetch })
  const calls: Array<{ verb: string; path: string; body: Record<string, unknown> }> = []
  let nextId = 1n

  vi.spyOn(gw, 'connect').mockResolvedValue(undefined)
  vi.spyOn(gw as unknown as { send: (...args: unknown[]) => bigint }, 'send').mockImplementation(
    (_service: unknown, verb: unknown, path: unknown, bodyBytes: unknown) => {
      const id = nextId++
      const text = bodyBytes instanceof Uint8Array && bodyBytes.length ? new TextDecoder().decode(bodyBytes) : '{}'
      const req = { verb: String(verb), path: String(path), body: JSON.parse(text) as Record<string, unknown> }
      calls.push(req)
      const res = responder(req)
      queueMicrotask(() => {
        const streams = (
          gw as unknown as { streams: Map<bigint, { resolveUnary?: (v: unknown) => void; timer?: ReturnType<typeof setTimeout> }> }
        ).streams
        const st = streams.get(id)
        if (!st) return
        streams.delete(id)
        if (st.timer) clearTimeout(st.timer)
        st.resolveUnary?.({ status: res.status, body: new TextEncoder().encode(JSON.stringify(res.body)) })
      })
      return id
    }
  )
  return { gw, calls }
}

describe('Muse gateway self-healing and session.start validation', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('extracts canonical method path and computes session prefix fallbacks', () => {
    const body = JSON.stringify({ ok: false, error: { code: 'invalid_params', message: '`method` must be `/api/session/start`' } })
    expect(extractRequiredMethodPath(body)).toBe('/api/session/start')
    expect(extractRequiredMethodPath('{"message":"`method` must be `//evil.com/x`"}')).toBeNull()
    expect(extractRequiredMethodPath('{"message":"`method` must be `/api/../etc`"}')).toBeNull()
    expect(extractRequiredMethodPath('unrelated error')).toBeNull()
    expect(requiresParamsEnvelope('{"message":"`params` is required"}')).toBe(true)
    expect(requiresParamsEnvelope('{"message":"bad"}')).toBe(false)
    expect(computeSessionPathFallback('/api/session/start')).toBe('/session/start')
    expect(computeSessionPathFallback('/session/start')).toBe('/api/session/start')
    expect(computeSessionPathFallback('/chat/stream')).toBeNull()
  })

  it('injects the required body method and caches it', async () => {
    const { gw, calls } = makeGatewayWithResponder(({ path, body }) => {
      if (path === '/api/session/start' && body['method'] !== '/api/session/start') {
        return { status: 400, body: { ok: false, error: { code: 'invalid_params', message: '`method` must be `/api/session/start`' } } }
      }
      return { status: 200, body: { ok: true, result: { session_id: 'sess_1' } } }
    })
    expect(extractStartedSessionId(await gw.request('session.start', {}))).toBe('sess_1')
    expect(calls).toEqual([
      { verb: 'POST', path: '/api/session/start', body: {} },
      { verb: 'POST', path: '/api/session/start', body: { method: '/api/session/start' } }
    ])
    await gw.request('session.start', {})
    expect(calls).toHaveLength(3)
    expect(calls[2]).toEqual({ verb: 'POST', path: '/api/session/start', body: { method: '/api/session/start' } })
  })

  it('falls back from /api/session/* to /session/* and wraps params when required', async () => {
    const { gw, calls } = makeGatewayWithResponder(({ path, body }) => {
      if (path === '/api/session/start') return { status: 404, body: 'Not Found' }
      if (body['method'] !== '/api/session/start') {
        return { status: 400, body: { ok: false, error: { code: 'invalid_params', message: '`method` must be `/api/session/start`' } } }
      }
      if (typeof body['params'] !== 'object' || body['params'] === null) {
        return { status: 400, body: { ok: false, error: { code: 'invalid_params', message: '`params` is required' } } }
      }
      return { status: 200, body: { session: { id: 'sess_legacy_route' } } }
    })
    const res = await gw.request('session.start', { origin: 'fresh', lifecycle: 'persistent' })
    expect(extractStartedSessionId(res)).toBe('sess_legacy_route')
    expect(calls).toEqual([
      { verb: 'POST', path: '/api/session/start', body: { origin: 'fresh', lifecycle: 'persistent' } },
      { verb: 'POST', path: '/session/start', body: { origin: 'fresh', lifecycle: 'persistent' } },
      {
        verb: 'POST',
        path: '/session/start',
        body: { method: '/api/session/start', origin: 'fresh', lifecycle: 'persistent' }
      },
      {
        verb: 'POST',
        path: '/session/start',
        body: { method: '/api/session/start', params: { origin: 'fresh', lifecycle: 'persistent' } }
      }
    ])
  })

  it('does not accept a session.start response without a session id', async () => {
    const { gw } = makeGatewayWithResponder(() => ({ status: 200, body: { ok: true, result: {} } }))
    const res = await gw.request('session.start', {})
    expect(extractStartedSessionId(res)).toBeNull()
  })
})
