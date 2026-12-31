import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useBotStore } from '@/store/botStore'
import { applyAccountOps, reconcileWithAccountLog, type PlacementContext } from './accountOpsApplier'

const bridgeMock = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('@/lib/bridge', () => ({ getBridge: () => bridgeMock.current }))
vi.mock('./accountOpsRecorder', () => ({ withoutRecording: (fn: () => void) => fn() }))

describe('applyAccountOps group placement', () => {
  beforeEach(() => {
    useBotStore.setState({
      groups: [
        { id: 'g-work', name: 'Workspace', collapsed: false },
        { id: 'g-sync', name: '同步', collapsed: false }
      ],
      bots: [],
      accounts: {},
      messages: {}
    } as never)
  })

  it('never dumps rebuilt accounts into staging 同步; uses placement when provided', () => {
    const placement: PlacementContext = {
      groups: [
        { id: 'grp_pro1', name: 'Pro1' },
        { id: 'grp_muse', name: 'muse' }
      ],
      botsByHandle: new Map([
        ['h1@x.com', { groupId: 'grp_pro1' }],
        ['m1@x.com', { groupId: 'grp_muse' }]
      ])
    }
    applyAccountOps(
      [
        { op: 'add', account: 'hark:h1@x.com', platformId: 'hark', handle: 'h1@x.com', name: 'H1' },
        { op: 'add', account: 'meta-muse:m1@x.com', platformId: 'meta-muse', handle: 'm1@x.com', name: 'M1' }
      ],
      { 'hark:h1@x.com': 'acc_h1', 'meta-muse:m1@x.com': 'acc_m1' },
      placement
    )
    const st = useBotStore.getState()
    const byName = Object.fromEntries(st.groups.map((g) => [g.name, g.id]))
    expect(st.bots.find((b) => b.name === 'H1')?.groupId).toBe(byName['Pro1'])
    expect(st.bots.find((b) => b.name === 'M1')?.groupId).toBe(byName['muse'])
    expect(st.bots.some((b) => st.groups.find((g) => g.id === b.groupId)?.name === '同步')).toBe(false)
  })

  it('falls back to a non-staging group when placement is absent', () => {
    applyAccountOps(
      [{ op: 'add', account: 'hark:h2@x.com', platformId: 'hark', handle: 'h2@x.com', name: 'H2' }],
      { 'hark:h2@x.com': 'acc_h2' }
    )
    const st = useBotStore.getState()
    const bot = st.bots.find((b) => b.name === 'H2')!
    expect(st.groups.find((g) => g.id === bot.groupId)?.name).toBe('Workspace')
  })

  it('reconcileWithAccountLog recovers a stripped workspace from VPS snapshot', async () => {
    // Stripped local state: only Workspace + 同步, existing bots piled in 同步
    useBotStore.setState({
      groups: [
        { id: 'g-work', name: 'Workspace', collapsed: false },
        { id: 'g-sync', name: '同步', collapsed: false }
      ],
      bots: [
        { id: 'bot_acc_h1', platformId: 'hark', name: 'H1', groupId: 'g-sync', activeAccountId: 'acc_h1', accountIds: ['acc_h1'] },
        { id: 'bot_acc_m1', platformId: 'meta-muse', name: 'M1', groupId: 'g-sync', activeAccountId: 'acc_m1', accountIds: ['acc_m1'] }
      ],
      accounts: {
        acc_h1: { id: 'acc_h1', platformId: 'hark', handle: 'h1@x.com', displayName: 'h1', status: 'offline' },
        acc_m1: { id: 'acc_m1', platformId: 'meta-muse', handle: 'm1@x.com', displayName: 'm1', status: 'offline' }
      },
      messages: {}
    } as never)
    bridgeMock.current = {
      accountOps: {
        snapshot: async () => ({
          head: 2,
          deleted: [],
          entries: [
            { account: 'hark:h1@x.com', platformId: 'hark', handle: 'h1@x.com', name: 'H1', localAccountId: 'acc_h1' },
            { account: 'meta-muse:m1@x.com', platformId: 'meta-muse', handle: 'm1@x.com', name: 'M1', localAccountId: 'acc_m1' },
            { account: 'meta-muse:m2@x.com', platformId: 'meta-muse', handle: 'm2@x.com', name: 'M2', localAccountId: 'acc_m2' }
          ]
        })
      },
      hark: {
        mirrorSettings: async () => ({ url: 'https://vps.example', token: 'tok' }),
        mirrorPull: async () => ({
          groups: [
            { id: 'g-work', name: 'Workspace' },
            { id: 'grp_pro1', name: 'Pro1' },
            { id: 'grp_muse', name: 'muse' }
          ],
          bots: [
            { handle: 'h1@x.com', name: 'H1', groupId: 'grp_pro1' },
            { handle: 'm1@x.com', name: 'M1', groupId: 'grp_muse' },
            { handle: 'm2@x.com', name: 'M2', groupId: 'grp_muse' }
          ],
          accounts: [],
          imports: []
        })
      }
    }
    await reconcileWithAccountLog()
    const st = useBotStore.getState()
    const gname = (id: string) => st.groups.find((g) => g.id === id)?.name
    expect(st.bots.find((b) => b.activeAccountId === 'acc_h1')?.groupId).toBe('grp_pro1')
    expect(st.bots.find((b) => b.activeAccountId === 'acc_m1')?.groupId).toBe('grp_muse')
    expect(gname(st.bots.find((b) => b.activeAccountId === 'acc_m1')!.groupId)).toBe('muse')
    expect(st.bots.find((b) => b.activeAccountId === 'acc_m2')?.groupId).toBe('grp_muse')
  })
})
