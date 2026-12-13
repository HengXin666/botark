import { describe, expect, it } from 'vitest'
import {
  HARK_BACKGROUND_PAGE_LIMIT,
  HARK_PAGE_REFRESH_MS,
  nextHarkPageDelay,
  selectHarkKeepAlivePages
} from './harkPageKeepAlive'
import { HARK_OPENED_IDLE_MS } from '@shared/harkLive'
import type { Bot, BotAccount, ChatMessage } from '@/types'

const NOW = 1_800_000_000_000

function seenNow(bots: Bot[]): Record<string, number> {
  return Object.fromEntries(bots.map((bot) => [bot.id, NOW]))
}

function makeBot(id: string, index: number, overrides: Partial<Bot> = {}): Bot {
  return {
    id,
    platformId: 'hark',
    name: id,
    description: '',
    emoji: 'H',
    accountIds: ['acc-' + id],
    activeAccountId: 'acc-' + id,
    activeSessionId: 'conv-' + id,
    activeSessionTitle: id,
    activeSessionKind: 'project',
    harkProjectsOpen: false,
    groupId: 'g1',
    unread: 0,
    notes: '',
    memory: [],
    createdAt: 1_700_000_000_000 + index,
    ...overrides
  }
}

function makeAccount(id: string, overrides: Partial<BotAccount> = {}): BotAccount {
  return {
    id,
    platformId: 'hark',
    displayName: id,
    handle: id,
    status: 'online',
    ...overrides
  }
}

function makeMessage(botId: string, createdAt: number): ChatMessage {
  return {
    id: botId + '-' + createdAt,
    botId,
    accountId: 'acc-' + botId,
    role: 'bot',
    text: 'ok',
    createdAt
  }
}

describe('Hark background page keep-alive', () => {
  it('keeps exactly the 30 newest eligible pages and excludes the active page', () => {
    const bots = Array.from({ length: 35 }, (_, index) => makeBot('b' + index, index))
    // Lower-index bots are older; make the newest messages point to the last 30.
    const messages: Record<string, ChatMessage[]> = {}
    for (let index = 0; index < bots.length; index += 1) {
      messages[bots[index]!.id] = [makeMessage(bots[index]!.id, 1_700_000_000_000 + index * 1_000)]
    }
    const accounts = Object.fromEntries(
      bots.map((bot) => [bot.activeAccountId, makeAccount(bot.activeAccountId)])
    )

    const selected = selectHarkKeepAlivePages({
      bots,
      accounts,
      messages,
      selectedBotId: 'b34',
      seenAt: seenNow(bots),
      now: NOW
    })

    expect(selected).toHaveLength(HARK_BACKGROUND_PAGE_LIMIT)
    expect(selected).not.toContain('b34')
    expect(selected[0]).toBe('b33')
    expect(selected).toEqual(expect.arrayContaining(['b4', 'b5', 'b33']))
  })

  it('only selects previously opened Hark chats with a reachable account', () => {
    const bots = [
      makeBot('ok', 1),
      makeBot('notOpen', 2, { activeSessionId: undefined }),
      makeBot('projectList', 3, { harkProjectsOpen: true }),
      makeBot('offline', 4),
      makeBot('otherPlatform', 5, { platformId: 'meta-muse' })
    ]
    const accounts = Object.fromEntries(
      bots.map((bot) => [
        bot.activeAccountId,
        makeAccount(bot.activeAccountId, bot.id === 'offline' ? { status: 'offline' } : {})
      ])
    )

    expect(
      selectHarkKeepAlivePages({
        bots,
        accounts,
        messages: {},
        selectedBotId: null,
        seenAt: seenNow(bots),
        now: NOW
      })
    ).toEqual(['ok'])
  })

  it('skips chats never opened in this run or unseen for the idle window', () => {
    const bots = [makeBot('recent', 1), makeBot('stale', 2), makeBot('never', 3)]
    const accounts = Object.fromEntries(bots.map((bot) => [bot.activeAccountId, makeAccount(bot.activeAccountId)]))

    expect(
      selectHarkKeepAlivePages({
        bots,
        accounts,
        messages: {},
        selectedBotId: null,
        seenAt: { recent: NOW - 60_000, stale: NOW - HARK_OPENED_IDLE_MS },
        now: NOW
      })
    ).toEqual(['recent'])
  })

  it('never refreshes background pages faster than 30 seconds and backs off failures', () => {
    expect(HARK_PAGE_REFRESH_MS).toBeGreaterThanOrEqual(30_000)
    expect(nextHarkPageDelay(0)).toBe(30_000)
    expect(nextHarkPageDelay(1)).toBe(30_000)
    expect(nextHarkPageDelay(2)).toBe(60_000)
    expect(nextHarkPageDelay(3)).toBe(120_000)
    expect(nextHarkPageDelay(4)).toBe(240_000)
    expect(nextHarkPageDelay(9)).toBe(300_000)
  })
})
