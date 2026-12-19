import { beforeEach, describe, expect, it, vi } from 'vitest'

const { fetch } = vi.hoisted(() => ({ fetch: vi.fn() }))

vi.mock('electron', () => ({ session: { fromPartition: () => ({ fetch }) } }))
vi.mock('../webContentsViewManager', () => ({
  partitionForAccount: (id: string) => `persist:bothub-account-${id}`
}))
vi.mock('../proxy/accountProxy', () => ({ applyProxyToPartition: vi.fn() }))

import { callHarkApi, HarkApiError, isHarkCloudflareBlockPage } from './harkClient'

beforeEach(() => {
  fetch.mockReset()
})

async function captureError(promise: Promise<unknown>): Promise<HarkApiError> {
  try {
    await promise
  } catch (error) {
    return error as HarkApiError
  }
  throw new Error('Expected the Hark request to fail')
}

describe('Hark Cloudflare 403 detection', () => {
  it.each([
    '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><div id="cf-chl-widget"></div></body></html>',
    '<html><body><h1>Attention Required! | Cloudflare</h1></body></html>',
    '<html><body>Please enable JavaScript and cookies to continue.</body></html>',
    '<html><body><span class="cf-error-details">Cloudflare Ray ID</span></body></html>'
  ])('recognizes a Cloudflare challenge page', (body) => {
    expect(isHarkCloudflareBlockPage(body)).toBe(true)
  })

  it('does not treat a normal Hark JSON 403 as a Cloudflare block', () => {
    expect(isHarkCloudflareBlockPage('{"error":"Forbidden","message":"Not allowed"}')).toBe(false)
    expect(isHarkCloudflareBlockPage('')).toBe(false)
  })

  it('throws hark_cloudflare_403 with proxy guidance for a challenge page', async () => {
    fetch.mockResolvedValue(
      new Response('<html><head><title>Just a moment...</title></head><body><div id="cf-chl"></div></body></html>', {
        status: 403
      })
    )

    const error = await captureError(callHarkApi('account-1', { path: '/conversations/status' }))

    expect(error).toBeInstanceOf(HarkApiError)
    expect(error.status).toBe(403)
    expect(error.code).toBe('hark_cloudflare_403')
    expect(error.message).toBe(
      'Hark 403：当前代理出口被 Cloudflare 拦截，账号本身未必有问题，请更换能访问 app.hark.com 的代理'
    )
  })

  it('keeps a normal 403 as a plain Hark API error', async () => {
    fetch.mockResolvedValue(new Response('Forbidden', { status: 403 }))

    const error = await captureError(callHarkApi('account-1', { path: '/conversations/status' }))

    expect(error).toBeInstanceOf(HarkApiError)
    expect(error.status).toBe(403)
    expect(error.code).toBeUndefined()
    expect(error.message).toBe('Hark API error 403')
  })
})
