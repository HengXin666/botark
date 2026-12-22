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

describe('group tree sync', () => {
  it('pulls parents, sorts siblings by the VPS order key and reports groupsRev', async () => {
    systemAwareFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            workspace: {
              groupsRev: 7,
              groups: [
                { id: 'p', name: 'P' },
                { id: 'c2', name: 'C2', parentId: 'p', order: 1 },
                { id: 'x', name: 'X' },
                { id: 'c1', name: 'C1', parentId: 'p', order: 0 }
              ],
              accounts: [],
              bots: []
            }
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, accounts: [] }), { status: 200 }))
    const snapshot = await pullWorkspace({ url: 'https://vps.example', token: 'bk_test' })
    expect(snapshot.groupsRev).toBe(7)
    expect(snapshot.groups).toEqual([
      { id: 'p', name: 'P' },
      { id: 'c1', name: 'C1', parentId: 'p' },
      { id: 'x', name: 'X' },
      { id: 'c2', name: 'C2', parentId: 'p' }
    ])
  })

  it('pushes parents mapped to VPS ids, sibling order and baseRev; a 409 becomes stale_rev', async () => {
    const { mirrorMetadata } = await import('./remoteMirror')
    const workspace = () =>
      new Response(JSON.stringify({ ok: true, workspace: { groups: [{ id: 'vps-p', name: 'P' }], accounts: [] } }), {
        status: 200
      })
    systemAwareFetch
      .mockResolvedValueOnce(workspace())
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, groupsRev: 9 }), { status: 200 }))
    const request = {
      url: 'https://vps.example',
      token: 'bk_test',
      baseRev: 8,
      groups: [
        { id: 'p', name: 'P', parentId: null },
        { id: 'c1', name: 'C1', parentId: 'p' },
        { id: 'c2', name: 'C2', parentId: 'p' }
      ],
      bots: [{ email: 'a@b.com', name: 'Bot A', groupId: 'c1' }]
    }
    const result = await mirrorMetadata(request)
    const [, init] = systemAwareFetch.mock.calls[1] as [string, { body: string }]
    const body = JSON.parse(init.body)
    expect(body.baseRev).toBe(8)
    expect(body.groups).toEqual([
      { id: 'vps-p', name: 'P', collapsed: false, parentId: null, order: 0 },
      { id: 'c1', name: 'C1', collapsed: false, parentId: 'vps-p', order: 0 },
      { id: 'c2', name: 'C2', collapsed: false, parentId: 'vps-p', order: 1 }
    ])
    expect(result.groupsRev).toBe(9)

    systemAwareFetch
      .mockResolvedValueOnce(workspace())
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: { code: 'stale_rev' } }), { status: 409 }))
    await expect(mirrorMetadata(request)).rejects.toThrow(/stale_rev/)
  })
})
