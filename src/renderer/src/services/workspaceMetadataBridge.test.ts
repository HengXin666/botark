import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useBotStore } from '@/store/botStore'
import { SYNC_STAGING_GROUPS } from '@shared/workspaceMetadata'
import { clearQuotaSamples, loadQuotaSamples } from '@/lib/quotaUsageHistory'
import { loadQuotaFetchStatus } from '@/lib/quotaFetchStatus'
import { applyWorkspaceMetadata } from './workspaceMetadataBridge'

vi.mock('@/lib/bridge', () => ({ getBridge: () => null }))

const HANDLE = 'hk052n7xhb@crying.top'

function vpsWorkspace(): void {
  useBotStore.setState({
    groups: [
      { id: 'grp_stage', name: SYNC_STAGING_GROUPS.harkImport },
      { id: 'grp_hand', name: 'VPS 手建' }
    ],
    bots: [
      {
        id: 'bot_acc_hark_hk052n7xhb',
        platformId: 'hark',
        name: 'Hark hk052n7xhb',
        groupId: 'grp_stage',
        accountIds: ['acc_hark_hk052n7xhb'],
        activeAccountId: 'acc_hark_hk052n7xhb'
      }
    ],
    accounts: {
      acc_hark_hk052n7xhb: { id: 'acc_hark_hk052n7xhb', platformId: 'hark', displayName: HANDLE, handle: HANDLE, status: 'online' }
    }
  } as never)
}

beforeEach(() => clearQuotaSamples())

describe('applying a desktop patch on the VPS web UI', () => {
  it('moves the imported bot, drops the emptied staging group and keeps the hand-made one', () => {
    vpsWorkspace()
    applyWorkspaceMetadata({
      groups: [{ id: 'grp_pro2', name: 'Pro2' }],
      bots: [{ matchHandle: HANDLE, name: 'HX-A', groupId: 'grp_pro2' }]
    })
    const state = useBotStore.getState()
    expect(state.groups.map((group) => group.id)).toEqual(['grp_hand', 'grp_pro2'])
    expect(state.bots[0]).toMatchObject({ name: 'HX-A', groupId: 'grp_pro2' })
  })

  it('takes a parent the patch carries, clears it on null and keeps it when absent', () => {
    vpsWorkspace()
    const groups = (rows: Array<{ id: string; name: string; parentId?: string | null }>) =>
      applyWorkspaceMetadata({ groups: rows, bots: [{ matchHandle: HANDLE, name: 'HX-A', groupId: 'grp_pro2' }] })
    groups([{ id: 'grp_p', name: 'P' }, { id: 'grp_pro2', name: 'Pro2', parentId: 'grp_p' }])
    expect(useBotStore.getState().groups.find((g) => g.id === 'grp_pro2')!.parentId).toBe('grp_p')
    groups([{ id: 'grp_p', name: 'P' }, { id: 'grp_pro2', name: 'Pro2' }])
    expect(useBotStore.getState().groups.find((g) => g.id === 'grp_pro2')!.parentId).toBe('grp_p')
    groups([{ id: 'grp_p', name: 'P' }, { id: 'grp_pro2', name: 'Pro2', parentId: null }])
    expect(useBotStore.getState().groups.find((g) => g.id === 'grp_pro2')!.parentId).toBeUndefined()
  })

  it('records pushed quota under the VPS account id', () => {
    vpsWorkspace()
    const capturedAt = Date.now() - 1000
    applyWorkspaceMetadata({
      groups: [{ id: 'grp_pro2', name: 'Pro2' }],
      bots: [{ matchHandle: HANDLE, name: 'HX-A', groupId: 'grp_pro2' }],
      quotas: [
        {
          matchHandle: HANDLE,
          samples: [{ platformId: 'hark', metricKey: 'hark-daily', metricLabel: '今日额度', unit: 'tokens', used: 5, limit: 10, capturedAt }]
        }
      ]
    })
    expect(loadQuotaSamples()).toEqual([
      expect.objectContaining({ accountId: 'acc_hark_hk052n7xhb', used: 5, source: 'mirror', capturedAt })
    ])
    expect(loadQuotaFetchStatus()['acc_hark_hk052n7xhb']).toEqual({ at: capturedAt, ok: true })
  })
})

describe('section order from a desktop patch', () => {
  it('takes the desktop order and keeps sections only the web UI has in their slot', () => {
    useBotStore.setState({
      groups: [
        { id: 'a', name: 'A' },
        { id: 'web-only', name: 'Web only' },
        { id: 'b', name: 'B' }
      ],
      bots: [],
      accounts: {}
    })
    applyWorkspaceMetadata({ groups: [{ id: 'b', name: 'B' }, { id: 'a', name: 'A' }], bots: [] })
    expect(useBotStore.getState().groups.map((group) => group.id)).toEqual(['b', 'web-only', 'a'])
  })
})
