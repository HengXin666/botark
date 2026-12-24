import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  REMOTE_LOCK_STORAGE_KEY,
  effectiveLockedAccountIds,
  expandLockedGroupIds,
  isBotLocallyLocked,
  loadRemoteLock,
  saveRemoteLock
} from '@shared/localLock'

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map<string, string>(Object.entries(initial))
  return {
    get length() { return map.size },
    clear() { map.clear() },
    getItem(key: string) { return map.get(key) ?? null },
    key(index: number) { return [...map.keys()][index] ?? null },
    removeItem(key: string) { map.delete(key) },
    setItem(key: string, value: string) { map.set(key, String(value)) }
  } as Storage
}

const groups = [
  { id: 'root' },
  { id: 'child', parentId: 'root' },
  { id: 'grandchild', parentId: 'child' },
  { id: 'other' }
]

const bots = [
  { id: 'b1', groupId: 'grandchild', activeAccountId: 'acc-1', accountIds: ['acc-1', 'acc-1b'] },
  { id: 'b2', groupId: 'child', activeAccountId: 'acc-2', accountIds: ['acc-2'] },
  { id: 'b3', groupId: 'other', activeAccountId: 'acc-3', accountIds: ['acc-3'] },
  { id: 'b4', groupId: 'other', activeAccountId: 'acc-4', accountIds: ['acc-4'] }
]

beforeEach(() => {
  vi.stubGlobal('localStorage', createMemoryStorage())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('localLock persistence (shared module)', () => {
  it('saves and reloads lock state via localStorage under REMOTE_LOCK_STORAGE_KEY', () => {
    saveRemoteLock({ version: 2, accountIds: ['acc-3'], groupIds: ['root'] })
    expect(localStorage.getItem(REMOTE_LOCK_STORAGE_KEY)).not.toBeNull()
    expect(loadRemoteLock()).toEqual({ version: 2, accountIds: ['acc-3'], groupIds: ['root'] })
  })

  it('normalizes malformed storage entries safely', () => {
    localStorage.setItem(REMOTE_LOCK_STORAGE_KEY, '{bad json')
    expect(loadRemoteLock()).toEqual({ version: 2, accountIds: [], groupIds: [] })
  })
})

describe('localLock helpers (used by sidebar UI)', () => {
  it('expandLockedGroupIds includes descendants and excludes sibling groups', () => {
    const expanded = expandLockedGroupIds(groups, new Set(['root']))
    expect([...expanded].sort()).toEqual(['child', 'grandchild', 'root'])
    expect(expanded.has('other')).toBe(false)
  })

  it('effectiveLockedAccountIds unions explicit account locks with locked-group accounts', () => {
    const lock = { version: 2 as const, accountIds: ['acc-explicit'], groupIds: ['root'] }
    const effective = effectiveLockedAccountIds(lock, groups, bots)
    expect([...effective].sort()).toEqual(['acc-1', 'acc-1b', 'acc-2', 'acc-explicit'].sort())
    expect(effective.has('acc-3')).toBe(false)
  })

  it('isBotLocallyLocked matches menu checked-state semantics for group-only vs explicit locks', () => {
    const lock = { version: 2 as const, accountIds: ['acc-4'], groupIds: ['root'] }
    // b1 is in grandchild of root, not in explicit accountIds -> group-only lock
    expect(isBotLocallyLocked(bots[0]!, lock, groups)).toBe(true)
    expect(lock.accountIds.includes(bots[0]!.activeAccountId)).toBe(false)
    expect(isBotLocallyLocked(bots[1]!, lock, groups)).toBe(true)
    // explicit account lock outside a locked group
    expect(isBotLocallyLocked(bots[3]!, lock, groups)).toBe(true)
    expect(lock.accountIds.includes(bots[3]!.activeAccountId)).toBe(true)
    // unlocked bot in unlocked group
    expect(isBotLocallyLocked(bots[2]!, lock, groups)).toBe(false)
  })
})
