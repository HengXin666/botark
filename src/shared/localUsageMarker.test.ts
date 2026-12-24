import { describe, expect, it } from 'vitest'
import { LOCAL_USAGE_ROOT_ID, buildLocalUsageProjection } from './localUsageMarker'
import { stripAioaFromPayload } from './workspaceMetadata'
import { applyWorkspaceMetadataPatch } from '../main/mobileSync/workspaceMetadataPatch'
import type { MobileWorkspaceSnapshot } from './mobileSync'
import { lockedHandleSetFromSnapshot } from '../main/remoteLockGuard'

describe('localUsageMarker projection', () => {
  it('puts non-AIOA locally used bots under 本地使用中/<平台>/使用中 and locked ones under 本地锁定', () => {
    const p = buildLocalUsageProjection([
      { handle: 'A@x.top', platform: 'hark', local: true, aioa: false },
      { handle: 'b@y.top', platform: 'hark', local: false, aioa: false, locked: true },
      { handle: 'c@z.top', platform: 'meta-muse', local: true, aioa: true }
    ])
    expect(p.lockedHandles).toEqual(['b@y.top'])
    expect(p.botGroupByHandle['a@x.top']).toBeTruthy()
    expect(p.botGroupByHandle['c@z.top']).toBeUndefined()
    const root = p.groups.find((g) => g.id === LOCAL_USAGE_ROOT_ID)
    expect(root).toMatchObject({ name: '本地使用中', localUsage: true })
    const lockedLeaf = p.groups.find((g) => g.localLocked === true)
    expect(lockedLeaf?.name).toBe('本地锁定')
    const lockedPlat = p.groups.find((g) => g.id === lockedLeaf!.parentId)
    expect(lockedPlat?.parentId).toBe(LOCAL_USAGE_ROOT_ID)
  })

  it('keeps localUsage groups and locked bots through stripAioaFromPayload while stripping AIOA synthetic groups', () => {
    const proj = buildLocalUsageProjection([
      { handle: 'a@x.top', platform: 'hark', local: true, aioa: false },
      { handle: 'b@y.top', platform: 'hark', local: false, aioa: false, locked: true }
    ])
    const clean = stripAioaFromPayload({
      groups: [
        { id: 'g_root_aioa', name: 'AIOA使用中' },
        { id: 'g_root_local', name: '本地使用中' },
        { id: 'g_1cbc9c', name: '\u0000unknown' },
        ...proj.groups
      ],
      bots: [
        { matchHandle: 'a@x.top', name: 'A', groupId: proj.botGroupByHandle['a@x.top']! },
        { matchHandle: 's@x.top', name: 'S', groupId: 'g_1cbc9c' }
      ]
    }) as Record<string, unknown>
    const ids = (clean.groups as Array<{ id: string }>).map((g) => g.id)
    expect(ids).toContain('g_root_local')
    expect(ids).not.toContain('g_1cbc9c')
    for (const g of proj.groups) expect(ids).toContain(g.id)
    expect((clean.bots as unknown[]).length).toBe(1)
  })

  it('applies localUsage subtree, localLocks and replaceLocalUsage on the VPS snapshot and guards handles', () => {
    const base: MobileWorkspaceSnapshot = {
      version: 1, updatedAtMs: 0, hostName: 'vps', selectedBotId: null, groupsRev: 5,
      groups: [
        { id: 'g-work', name: 'Workspace', collapsed: false },
        { id: 'g_oldlu', name: 'Old', collapsed: false, localUsage: true, localLocked: true }
      ],
      bots: [
        { id: 'b1', platformId: 'hark', name: 'A', groupId: 'g-work', activeAccountId: 'a1', lastActivityAt: 1 },
        { id: 'b2', platformId: 'hark', name: 'B', groupId: 'g_oldlu', activeAccountId: 'a2', lastActivityAt: 1 }
      ],
      accounts: {
        a1: { id: 'a1', platformId: 'hark', displayName: 'A', handle: 'a@x.top', status: 'online' },
        a2: { id: 'a2', platformId: 'hark', displayName: 'B', handle: 'b@y.top', status: 'online' }
      },
      messages: {},
      approvals: {}
    }
    const proj = buildLocalUsageProjection([
      { handle: 'a@x.top', platform: 'hark', local: true, aioa: false },
      { handle: 'b@y.top', platform: 'hark', local: false, aioa: false, locked: true }
    ])
    const patch = applyWorkspaceMetadataPatch(base, {
      groups: proj.groups,
      bots: [
        { matchHandle: 'a@x.top', name: 'A', groupId: proj.botGroupByHandle['a@x.top']! },
        { matchHandle: 'b@y.top', name: 'B', groupId: proj.botGroupByHandle['b@y.top']! }
      ],
      localLocks: proj.lockedHandles,
      replaceLocalUsage: true
    }).snapshot
    expect(patch.groups.some((g) => g.id === 'g_oldlu')).toBe(false)
    expect(patch.groups.find((g) => g.id === LOCAL_USAGE_ROOT_ID)).toMatchObject({ name: '本地使用中' })
    expect(patch.bots.find((b) => b.id === 'b1')?.localLocked).toBeUndefined()
    expect(patch.bots.find((b) => b.id === 'b2')?.localLocked).toBe(true)
    expect(patch.bots.find((b) => b.id === 'b1')?.groupId).toBe(proj.botGroupByHandle['a@x.top'])
    const locked = lockedHandleSetFromSnapshot(patch)
    expect([...locked]).toEqual(['b@y.top'])
  })
})
