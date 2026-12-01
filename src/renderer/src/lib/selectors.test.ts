import { describe, expect, it } from 'vitest'
import type { Bot } from '@/types'
import { botDisplayName, botProjectName } from './selectors'

function botFixture(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'b1',
    name: 'oa1',
    emoji: '',
    description: '',
    platformId: 'hark',
    groupId: 'g1',
    accountIds: ['a1'],
    activeAccountId: 'a1',
    memory: [],
    createdAt: 1,
    ...overrides
  } as Bot
}

describe('bot project display name', () => {
  it('prefixes the active Hark project title', () => {
    const bot = botFixture({
      activeSessionId: 'p1',
      activeSessionTitle: '电商',
      harkProjects: [
        { id: 'p1', kind: 'project', title: '电商', favorite: false, archivedAt: null, activityAt: '2026-11-30T10:00:00.000Z' }
      ]
    })
    expect(botProjectName(bot)).toBe('电商')
    expect(botDisplayName(bot)).toBe('[电商] oa1')
  })

  it('falls back to the working project when the conversation has no title', () => {
    const bot = botFixture({
      harkProjects: [
        { id: 'p2', kind: 'project', title: '空闲项目', favorite: false, archivedAt: null, activityAt: '2026-11-30T09:00:00.000Z' },
        { id: 'p1', kind: 'project', title: '正在工作的项目', favorite: false, archivedAt: null, status: 'working', activityAt: '2026-11-30T10:00:00.000Z' }
      ],
      harkProjectStatuses: { p1: 'working' }
    })
    expect(botProjectName(bot)).toBe('正在工作的项目')
  })

  it('leaves non-Hark bots unprefixed', () => {
    const bot = botFixture({ platformId: 'meta-muse', name: 'Muse 助手' })
    expect(botProjectName(bot)).toBe('')
    expect(botDisplayName(bot)).toBe('Muse 助手')
  })
})
