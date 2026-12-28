import { describe, expect, it } from 'vitest'
import type { MobileWorkspaceSnapshot } from './mobileSync'
import {
  applyMuseAccountStatusOverrides,
  museLoginToAccountView,
  museStatusFieldsToAccountView
} from './museAccountStatus'

describe('museAccountStatus', () => {
  it('maps signed-out sessions to offline', () => {
    expect(
      museStatusFieldsToAccountView({
        signedIn: false,
        ready: false,
        hook: 'none',
        phase: 'signed-out',
        phaseDetail: 'Sign in to muse.ai in the web session',
        pendingApprovals: 0
      })
    ).toEqual({ status: 'offline', detail: 'Sign in to muse.ai in the web session' })
  })

  it('maps a ready session to online without a detail', () => {
    expect(
      museStatusFieldsToAccountView({
        signedIn: true,
        ready: true,
        hook: 'sendRequest',
        phase: 'ready',
        pendingApprovals: 0
      })
    ).toEqual({ status: 'online', detail: undefined })
  })

  it('keeps signed-in but non-ready sessions busy, and pending approvals as attention', () => {
    expect(
      museStatusFieldsToAccountView({
        signedIn: true,
        ready: false,
        hook: 'dom',
        phase: 'hydrating',
        phaseDetail: 'Loading muse.ai…',
        pendingApprovals: 0
      })
    ).toEqual({ status: 'busy', detail: 'Loading muse.ai…' })
    expect(
      museStatusFieldsToAccountView({
        signedIn: true,
        ready: false,
        hook: 'none',
        phase: 'ready',
        pendingApprovals: 2
      })
    ).toEqual({ status: 'attention', detail: 'Waiting for muse.ai gateway…' })
    expect(museLoginToAccountView(false)).toEqual({ status: 'offline', detail: undefined })
    expect(museLoginToAccountView(true)).toEqual({ status: 'online', detail: undefined })
  })

  it('overlays only meta-muse accounts and keeps other platforms untouched', () => {
    const snapshot = {
      accounts: {
        m1: { id: 'm1', platformId: 'meta-muse', displayName: 'M1', handle: 'm1@x', status: 'offline', statusDetail: 'old' },
        h1: { id: 'h1', platformId: 'hark', displayName: 'H1', handle: 'h1@x', status: 'offline' }
      }
    } as unknown as MobileWorkspaceSnapshot
    const overrides = new Map([['m1', { status: 'online' as const }], ['h1', { status: 'online' as const }]])
    const next = applyMuseAccountStatusOverrides(snapshot, overrides)
    expect(next.accounts['m1']).toEqual({
      id: 'm1',
      platformId: 'meta-muse',
      displayName: 'M1',
      handle: 'm1@x',
      status: 'online'
    })
    expect(next.accounts['h1']?.status).toBe('offline')
    expect(snapshot.accounts['m1']?.status).toBe('offline')
    expect(applyMuseAccountStatusOverrides(snapshot, new Map())).toBe(snapshot)
  })
})
