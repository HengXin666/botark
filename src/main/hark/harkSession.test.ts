import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./harkClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./harkClient')>()),
  getAuthSession: vi.fn()
}))

import { getAuthSession, HarkApiError } from './harkClient'
import { probeHarkSession } from './harkSession'

const getAuthSessionMock = vi.mocked(getAuthSession)

beforeEach(() => {
  getAuthSessionMock.mockReset()
})

describe('Hark session validation', () => {
  it.each([null, {}, { user: null, session: null }])(
    'does not authenticate an empty get-session response: %j',
    async (response) => {
      getAuthSessionMock.mockResolvedValue(response)
      await expect(probeHarkSession('account')).resolves.toEqual({ signedIn: false })
    }
  )

  it('does not authenticate or call it a sign-out when the probe request throws', async () => {
    getAuthSessionMock.mockRejectedValue(new Error('proxy unavailable'))
    expect(await probeHarkSession('account')).toEqual({
      signedIn: false,
      unavailable: true,
      error: { message: 'proxy unavailable' }
    })
  })

  it('surfaces a Cloudflare 403 code so the UI can rotate the proxy', async () => {
    getAuthSessionMock.mockRejectedValue(
      new HarkApiError(403, '<html>Just a moment...</html>', {
        code: 'hark_cloudflare_403',
        message: 'Hark 403：当前代理出口被 Cloudflare 拦截'
      })
    )
    expect(await probeHarkSession('account')).toEqual({
      signedIn: false,
      unavailable: true,
      error: {
        status: 403,
        code: 'hark_cloudflare_403',
        message: 'Hark 403：当前代理出口被 Cloudflare 拦截'
      }
    })
  })

  it('returns profile data for a valid session', async () => {
    getAuthSessionMock.mockResolvedValue({ user: { id: 'user', name: 'Hark user' } })
    await expect(probeHarkSession('account')).resolves.toEqual({
      session: { user: { id: 'user', name: 'Hark user' } },
      handle: 'Hark user',
      displayName: 'Hark user',
      userId: 'user'
    })
  })
})
