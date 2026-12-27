import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { ChatLogStore, type ChatLogRecord } from './chatLogStore'

const dir = mkdtempSync(join(tmpdir(), 'botark-chatlog-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const now = Date.parse('2026-12-27T12:00:00.000Z')
function rec(id: string, accountId: string, createdAt: number, text = 'x'): ChatLogRecord {
  return { id, accountId, platformId: 'hark', botId: 'bot1', role: 'user', text, createdAt }
}

describe('ChatLogStore', () => {
  it('ingests, dedupes, persists and queries by range/account with cursor', () => {
    const store = new ChatLogStore(dir)
    expect(store.ingest([rec('m1', 'a1', now - 1000), rec('m2', 'a2', now - 500), rec('m3', 'a1', now)], now)).toBe(3)
    expect(store.ingest([rec('m1', 'a1', now - 1000)], now)).toBe(0)
    // Partial streaming text must not shrink a settled record.
    expect(store.ingest([rec('m3', 'a1', now, '')], now)).toBe(0)

    const page1 = store.query({ limit: 2 })
    expect(page1.total).toBe(3)
    expect(page1.messages.map((m) => m.id)).toEqual(['m1', 'm2'])
    expect(page1.hasMore).toBe(true)
    const page2 = store.query({ limit: 2, cursor: page1.nextCursor ?? undefined })
    expect(page2.messages.map((m) => m.id)).toEqual(['m3'])
    expect(page2.hasMore).toBe(false)

    expect(store.query({ limit: 10, accountIds: ['a1'] }).messages.map((m) => m.id)).toEqual(['m1', 'm3'])
    expect(store.query({ limit: 10, fromMs: now - 600, toMs: now - 100 }).messages.map((m) => m.id)).toEqual(['m2'])
    expect(store.query({ limit: 10, order: 'desc' }).messages.map((m) => m.id)).toEqual(['m3', 'm2', 'm1'])

    const reopened = new ChatLogStore(dir)
    expect(reopened.stats()).toMatchObject({ total: 3, retentionDays: 7, accounts: { a1: 2, a2: 1 } })
  })

  it('prunes records older than 7 days on ingest and load', () => {
    const old = now - 8 * 24 * 60 * 60 * 1000
    const store = new ChatLogStore(dir)
    expect(store.ingest([rec('old1', 'a1', old)], now)).toBe(0)
    expect(store.query({ limit: 10 }).total).toBe(3)
    const later = now + 8 * 24 * 60 * 60 * 1000
    expect(store.prune(later)).toBe(3)
    expect(store.stats().total).toBe(0)
  })

  it('ingests a workspace snapshot with bot/group context', () => {
    const store = new ChatLogStore(dir)
    const added = store.ingestSnapshot({
      version: 1,
      updatedAtMs: now,
      hostName: 'test',
      selectedBotId: null,
      groups: [{ id: 'g1', name: '组一', collapsed: false }],
      bots: [
        {
          id: 'bot9',
          platformId: 'meta-loai',
          name: 'Bot Nine',
          emoji: 'x',
          groupId: 'g1',
          activeAccountId: 'a9',
          activeSessionId: 's9',
          lastActivityAt: now
        }
      ],
      accounts: { a9: { id: 'a9', platformId: 'meta-loai', displayName: 'A9', handle: 'a9@x', status: 'online' } },
      messages: {
        bot9: [{ id: 'mm1', botId: 'bot9', accountId: 'a9', role: 'bot', text: 'hi', createdAt: now }]
      },
      approvals: {}
    })
    expect(added).toBe(1)
    const rows = store.query({ limit: 10, accountIds: ['a9'] }).messages
    expect(rows[0]).toMatchObject({ platformId: 'meta-loai', botName: 'Bot Nine', groupName: '组一', role: 'assistant' })
  })
})
