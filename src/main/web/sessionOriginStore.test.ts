import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SESSION_ORIGIN_MAX, SESSION_ORIGIN_TTL_MS, SessionOriginStore } from './sessionOriginStore'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'botark-origin-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('SessionOriginStore', () => {
  it('records an API session and keeps the first via and first time', () => {
    let now = 1000
    const store = new SessionOriginStore(null, { now: () => now })
    store.recordApi({ accountId: 'a', sessionId: 's', via: 'project', keyId: 'k1', keyName: 'Agent' })
    now = 2000
    const next = store.recordApi({ accountId: 'a', sessionId: 's', via: 'message', keyId: 'k2' })
    expect(next).toMatchObject({ via: 'project', keyId: 'k2', keyName: 'Agent', firstApiAt: 1000, lastApiAt: 2000, lastUiAt: 0 })
  })

  it('ignores blanks and loai_new_ placeholders', () => {
    const store = new SessionOriginStore()
    expect(store.recordApi({ accountId: '', sessionId: 's', via: 'message', keyId: 'k' })).toBeNull()
    expect(store.recordApi({ accountId: 'a', sessionId: ' ', via: 'message', keyId: 'k' })).toBeNull()
    expect(store.recordApi({ accountId: 'a', sessionId: 'loai_new_abc', via: 'project', keyId: 'k' })).toBeNull()
    expect(store.list()).toEqual([])
  })

  it('markUi only touches sessions already marked as API-driven', () => {
    const store = new SessionOriginStore(null, { now: () => 5 })
    expect(store.markUi('a', 'ui-only')).toBeNull()
    expect(store.list()).toEqual([])
    store.recordApi({ accountId: 'a', sessionId: 's', via: 'message', keyId: 'k' })
    expect(store.markUi('a', 's')).toMatchObject({ origin: 'api', lastUiAt: 5 })
  })

  it('persists to session-origins.json and reloads, dropping expired rows', () => {
    const dir = tempDir()
    let now = 10_000
    const store = new SessionOriginStore(dir, { now: () => now })
    store.recordApi({ accountId: 'a', sessionId: 'old', via: 'message', keyId: 'k' })
    now = 10_000 + SESSION_ORIGIN_TTL_MS
    store.recordApi({ accountId: 'a', sessionId: 'fresh', via: 'project', keyId: 'k', keyName: 'n' })
    const raw = JSON.parse(readFileSync(join(dir, 'session-origins.json'), 'utf8'))
    expect(raw.version).toBe(1)
    expect(raw.origins).toHaveLength(2)
    now += 1
    const reloaded = new SessionOriginStore(dir, { now: () => now })
    expect(reloaded.get('a', 'fresh')).toMatchObject({ via: 'project', keyName: 'n' })
    expect(reloaded.get('a', 'old')).toBeNull()
  })

  it('survives a corrupt file', () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'session-origins.json'), '{not json')
    const store = new SessionOriginStore(dir)
    expect(store.list()).toEqual([])
    store.recordApi({ accountId: 'a', sessionId: 's', via: 'message', keyId: 'k' })
    expect(new SessionOriginStore(dir).get('a', 's')).not.toBeNull()
  })

  it('caps the table and notifies listeners', () => {
    let now = 0
    const store = new SessionOriginStore(null, { now: () => ++now })
    const seen: number[] = []
    store.onChange((list) => seen.push(list.length))
    for (let i = 0; i < SESSION_ORIGIN_MAX + 3; i++) store.recordApi({ accountId: 'a', sessionId: 's' + i, via: 'message', keyId: 'k' })
    expect(store.list()).toHaveLength(SESSION_ORIGIN_MAX)
    expect(store.get('a', 's0')).toBeNull()
    expect(store.get('a', 's' + (SESSION_ORIGIN_MAX + 2))).not.toBeNull()
    expect(seen.at(-1)).toBe(SESSION_ORIGIN_MAX)
  })
})
