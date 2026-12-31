import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useBotStore } from '@/store/botStore'
import { applyAccountOps, type PlacementContext } from './accountOpsApplier'

vi.mock('@/lib/bridge', () => ({ getBridge: () => null }))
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
})
