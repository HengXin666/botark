import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useBotStore } from '@/store/botStore'
import { syncHarkPool } from './harkPoolSync'

const importMock = vi.hoisted(() => vi.fn())
const rpcMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bridge', () => ({
  getBridge: () => ({ hark: { importCredentials: importMock, rpc: rpcMock } })
}))

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response
}

function seed() {
  importMock.mockReset()
  rpcMock.mockReset()
  importMock.mockResolvedValue({ signedIn: true })
  rpcMock.mockResolvedValue({ ok: false, status: 0, message: 'no live quota' })
  useBotStore.setState({
    groups: [
      { id: 'g-work', name: 'Workspace' },
      { id: 'grp_pro2', name: 'Pro2' },
      { id: 'grp_pro1', name: 'Pro1' },
      { id: 'grp_cron', name: '定时任务' }
    ],
    bots: [
      {
        id: 'bot_existing',
        name: 'existing',
        emoji: '-',
        description: '',
        platformId: 'hark',
        groupId: 'grp_pro2',
        accountIds: ['acc_existing'],
        activeAccountId: 'acc_existing',
        memory: [],
        notes: '',
        createdAt: 1,
        unread: 0
      }
    ],
    accounts: {
      acc_existing: {
        id: 'acc_existing',
        platformId: 'hark',
        displayName: 'existing@example.com',
        handle: 'existing@example.com',
        status: 'online'
      }
    },
    messages: { bot_existing: [] },
    selectedBotId: 'bot_existing',
    connectAccount: async () => undefined
  })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/api/accounts/export')) {
      return jsonResponse({
        accounts: [
          { email: 'existing@example.com', session_token: 't1' },
          { email: 'new@example.com', session_token: 't2' }
        ]
      })
    }
    return jsonResponse({ accounts: [{ email: 'existing@example.com', limit: 8_000_000 }] })
  }))
}

describe('syncHarkPool', () => {
  beforeEach(seed)

  it('imports new accounts into Workspace and never moves an existing bot', async () => {
    const result = await syncHarkPool()
    expect(result).toMatchObject({ added: 1, moved: 0, kept: 0, existing: 1, refreshed: 0, failed: 0 })
    expect(importMock).toHaveBeenCalledTimes(1)
    expect(importMock).toHaveBeenCalledWith({ accountId: 'acc_hark_new_example_com', rawInput: 't2', skipProbe: true })
    const state = useBotStore.getState()
    expect(state.bots.find((bot) => bot.id === 'bot_existing')?.groupId).toBe('grp_pro2')
    const added = state.bots.find((bot) => bot.id !== 'bot_existing')
    expect(added?.groupId).toBe('g-work')
  })

  it('does not create quota groups', async () => {
    await syncHarkPool()
    const names = useBotStore.getState().groups.map((group) => group.name)
    expect(names).toEqual(['Workspace', 'Pro2', 'Pro1', '定时任务'])
  })

  it('only imports the emails named by the pool watcher', async () => {
    const result = await syncHarkPool(undefined, { emails: ['new@example.com'] })
    expect(result).toMatchObject({ added: 1, existing: 0 })
    expect(importMock).toHaveBeenCalledTimes(1)
  })

  it('serialises overlapping pool syncs without importing the same account twice', async () => {
    const [first, second] = await Promise.all([syncHarkPool(), syncHarkPool()])
    expect(first.added + second.added).toBe(1)
    expect(importMock).toHaveBeenCalledTimes(1)
  })

  it('surfaces a gateway failure instead of pretending success', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) } as Response)))
    await expect(syncHarkPool()).rejects.toThrow('Hark 网关返回 503')
  })
})
