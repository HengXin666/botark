import { describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({
  hark: vi.fn(async () => ({ added: 1, existing: 2 })),
  muse: vi.fn(async () => ({ added: 3, existing: 0 })),
  pool: vi.fn(async () => ({ added: 4, existing: 5, failed: 1 }))
}))

vi.mock('./remoteHarkSync', () => ({ syncRemoteHarkAccounts: calls.hark }))
vi.mock('./remoteMuseSync', () => ({ syncRemoteMuseAccounts: calls.muse }))
vi.mock('./harkPoolSync', () => ({ syncHarkPool: calls.pool }))
vi.mock('@/services/accountOpsApplier', () => ({ reconcileWithAccountLog: async () => undefined }))
vi.mock('@/services/workspaceMetadataBridge', () => ({ applySavedWorkspaceMetadata: async () => undefined }))

import { hotReloadAccounts } from './accountHotReload'

describe('hotReloadAccounts', () => {
  it('sums every account source and reports failed pool accounts', async () => {
    const result = await hotReloadAccounts()
    expect(result).toEqual({ added: 8, existing: 7, failed: 1, warnings: [] })
    expect(calls.hark).toHaveBeenCalledTimes(1)
    expect(calls.muse).toHaveBeenCalledTimes(1)
    expect(calls.pool).toHaveBeenCalledTimes(1)
  })
})
