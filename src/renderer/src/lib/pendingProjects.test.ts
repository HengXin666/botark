import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '@/types'
import {
  collectPendingProjects,
  countPendingForBot,
  formatPendingAge,
  getProjectOpenedAt,
  markProjectOpened,
  openedAtByProject,
  pendingCountByBot,
  resetProjectReadAtCache,
  shouldShowPendingStrip
} from './pendingProjects'

function memoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => data.delete(key),
    setItem: (key: string, value: string) => data.set(key, value)
  } as Storage
}

function botFixture(overrides: Partial<Bot>): Bot {
  return {
    id: 'b1',
    name: 'Bot 1',
    platformId: 'hark',
    accountIds: ['a1'],
    activeAccountId: 'a1',
    createdAt: 1,
    ...overrides
  } as Bot
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
  resetProjectReadAtCache()
})

describe('local project read tracking', () => {
  it('stores lastOpenedAt per bot and project', () => {
    markProjectOpened('b1', 'p1', 1000)
    expect(getProjectOpenedAt('b1', 'p1')).toBe(1000)
    expect(getProjectOpenedAt('b1', 'p2')).toBe(0)
    expect(JSON.parse(localStorage.getItem('botark.hark.projectReadAt') ?? '{}')).toEqual({
      'b1::p1': 1000
    })
  })

  it('filters read times down to one bot', () => {
    const readAt = { 'b1::p1': 100, 'b1::p2': 200, 'b2::p1': 300 }
    expect(openedAtByProject('b1', readAt)).toEqual({ p1: 100, p2: 200 })
  })
})

describe('collectPendingProjects', () => {
  const bot = botFixture({
    harkProjects: [
      { id: 'done-new', kind: 'project', title: 'Done new', favorite: false, archivedAt: null, status: 'completed', activityAt: '2026-11-27T10:00:00.000Z' },
      { id: 'done-read', kind: 'project', title: 'Done read', favorite: false, archivedAt: null, status: 'completed', activityAt: '2026-11-27T09:00:00.000Z' },
      { id: 'working', kind: 'project', title: 'Working', favorite: false, archivedAt: null, status: 'working', activityAt: '2026-11-28T10:00:00.000Z' },
      { id: 'main', kind: 'main', title: 'Main', favorite: false, archivedAt: null, activityAt: '2026-11-28T11:00:00.000Z' }
    ]
  })

  it('keeps completed projects newer than the last open time', () => {
    const readAt = { 'b1::done-read': Date.parse('2026-11-27T10:00:00.000Z') }
    const items = collectPendingProjects([bot], readAt)
    expect(items.map((item) => item.projectId)).toEqual(['done-new'])
    expect(items[0]).toMatchObject({ botId: 'b1', botName: 'Bot 1', title: 'Done new', status: 'completed' })
  })

  it('does not treat working or read projects as pending', () => {
    const readAt = {
      'b1::done-new': Date.parse('2026-11-27T10:00:00.000Z'),
      'b1::done-read': Date.parse('2026-11-27T10:00:00.000Z')
    }
    expect(collectPendingProjects([bot], readAt)).toEqual([])
  })

  it('treats a project recorded by a completion event as pending until opened', () => {
    const completedAt = Date.parse('2026-11-27T10:00:02.000Z')
    const completedBot = botFixture({
      harkProjects: [
        {
          id: 'completed-event',
          kind: 'project',
          title: 'Completed event',
          favorite: false,
          archivedAt: null,
          activityAt: '2026-11-27T10:00:00.000Z'
        }
      ],
      harkProjectCompletedAt: { 'completed-event': completedAt }
    })
    const items = collectPendingProjects([completedBot], {})
    expect(items.map((item) => item.projectId)).toEqual(['completed-event'])
    expect(items[0]).toMatchObject({ completedAt })
    expect(collectPendingProjects([completedBot], { 'b1::completed-event': completedAt })).toEqual([])
  })

  it('aggregates counts across bots and hides an empty strip', () => {
    const second = botFixture({
      id: 'b2',
      name: 'Bot 2',
      harkProjects: [
        { id: 'done', kind: 'project', title: 'Done', favorite: false, archivedAt: null, status: 'ended', activityAt: '2026-11-26T10:00:00.000Z' }
      ]
    })
    const items = collectPendingProjects([bot, second], {})
    expect(items.map((item) => item.botId)).toEqual(['b1', 'b1', 'b2'])
    expect(pendingCountByBot(items)).toEqual({ b1: 2, b2: 1 })
    expect(countPendingForBot(bot, {})).toBe(2)
    expect(shouldShowPendingStrip([])).toBe(false)
    expect(shouldShowPendingStrip(items)).toBe(true)
    expect(collectPendingProjects([], {})).toEqual([])
  })
})

describe('formatPendingAge', () => {
  const now = Date.parse('2026-11-29T12:00:00.000Z')

  it('formats minutes, hours, days and dates', () => {
    expect(formatPendingAge('2026-11-29T11:59:30.000Z', now)).toBe('刚刚')
    expect(formatPendingAge('2026-11-29T11:30:00.000Z', now)).toBe('30 分钟前')
    expect(formatPendingAge('2026-11-29T07:00:00.000Z', now)).toBe('5 小时前')
    expect(formatPendingAge('2026-11-27T12:00:00.000Z', now)).toBe('2 天前')
    expect(formatPendingAge('2026-11-01T12:00:00.000Z', now)).toBe('11 月 1 日')
  })
})
