import { beforeEach, describe, expect, it, vi } from 'vitest'

const systemAwareFetch = vi.fn()

vi.mock('../proxy/proxyTransport', () => ({
  systemAwareFetch: (...args: unknown[]) => systemAwareFetch(...args)
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' }
}))

const { pullWorkspace } = await import('./remoteMirror')

beforeEach(() => {
  systemAwareFetch.mockReset()
})

describe('remote mirror transport', () => {
  it('reads the VPS workspace through the Electron-aware fetch', async () => {
    systemAwareFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            workspace: {
              groups: [{ id: 'g1', name: 'Group' }],
              accounts: [{ id: 'a1', handle: 'a@b.com' }],
              bots: [{ activeAccountId: 'a1', name: 'Bot', groupId: 'g1' }]
            }
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, accounts: [] }), { status: 200 }))

    const snapshot = await pullWorkspace({ url: 'https://vps.example/', token: 'bk_test' })

    expect(systemAwareFetch).toHaveBeenCalledTimes(2)
    expect(String(systemAwareFetch.mock.calls[0]?.[0])).toBe(
      'https://vps.example/api/v1/workspace'
    )
    expect(String(systemAwareFetch.mock.calls[1]?.[0])).toBe(
      'https://vps.example/api/v1/accounts/imports'
    )
    expect(snapshot).toEqual({
      groups: [{ id: 'g1', name: 'Group' }],
      accounts: ['a@b.com'],
      imports: [],
      bots: [{ handle: 'a@b.com', name: 'Bot', groupId: 'g1' }]
    })
  })
})

describe('metadata only sync', () => {
  it('posts groups and names without importing sessions', async () => {
    const { mirrorMetadata } = await import('./remoteMirror')
    systemAwareFetch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, workspace: { groups: [{ id: 'g1', name: 'Old' }], accounts: [] } }), {
          status: 200
        })
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, botsUpdated: 1 }), { status: 200 }))

    const result = await mirrorMetadata({
      url: 'https://vps.example/',
      token: 'bk_test',
      groups: [{ id: 'g1', name: 'Renamed' }],
      bots: [{ email: 'A@B.com', name: 'Bot A', groupId: 'g1' }]
    })

    expect(systemAwareFetch).toHaveBeenCalledTimes(2)
    const [url, init] = systemAwareFetch.mock.calls[1] as [string, { body: string }]
    expect(url).toBe('https://vps.example/api/v1/workspace/metadata')
    expect(JSON.parse(init.body)).toEqual({
      groups: [{ id: 'g1', name: 'Renamed', collapsed: false }],
      bots: [{ matchHandle: 'a@b.com', name: 'Bot A', groupId: 'g1' }],
      quotas: []
    })
    expect(init.body).not.toMatch(/session|token/i)
    expect(systemAwareFetch.mock.calls.some((call) => String(call[0]).includes('/accounts/import'))).toBe(false)
    expect(result.counts?.botsUpdated).toBe(1)
  })

  it('carries well-formed quota readings keyed by handle', async () => {
    const { mirrorMetadata } = await import('./remoteMirror')
    systemAwareFetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, workspace: { groups: [], accounts: [] } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    const reading = { platformId: 'hark', metricKey: 'month', metricLabel: 'Month', unit: 'percent', used: 3, limit: 100, capturedAt: 1 }
    await mirrorMetadata({
      url: 'https://vps.example',
      token: 'bk_test',
      groups: [{ id: 'g1', name: 'G' }],
      bots: [{ email: 'a@b.com', name: 'Bot A', groupId: 'g1' }],
      quotas: [
        { matchHandle: 'A@B.com', samples: [reading, { metricKey: 'week', used: 'x' }] },
        { matchHandle: '', samples: [reading] }
      ]
    })
    const [, init] = systemAwareFetch.mock.calls[1] as [string, { body: string }]
    expect(JSON.parse(init.body).quotas).toEqual([{ matchHandle: 'a@b.com', samples: [reading] }])
  })
})
