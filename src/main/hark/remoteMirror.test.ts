import { beforeEach, describe, expect, it, vi } from 'vitest'

const systemAwareFetch = vi.fn()

vi.mock('../proxyTransport', () => ({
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
