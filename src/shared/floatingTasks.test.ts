import { describe, expect, it } from 'vitest'
import { collectFloatingTasks, formatAgo, parseFloatingTasks } from './floatingTasks'

describe('collectFloatingTasks', () => {
  it('collects working and completed Hark projects plus generic busy bots', () => {
    const tasks = collectFloatingTasks({
      bots: [
        {
          id: 'hark-bot',
          name: 'Hark Bot',
          platformId: 'hark',
          activeAccountId: 'h1',
          emoji: '🤖',
          avatarShape: 'blob',
          avatarColor: 'blue',
          harkProjects: [
            {
              id: 'p-working',
              kind: 'project',
              title: '修复登录',
              favorite: false,
              archivedAt: null,
              activityAt: '2026-12-04T00:00:00.000Z',
              status: 'working'
            },
            {
              id: 'p-done',
              kind: 'project',
              title: '发布版本',
              favorite: false,
              archivedAt: null,
              activityAt: '2026-12-03T00:00:00.000Z',
              status: 'completed'
            }
          ]
        },
        { id: 'muse-bot', name: 'Muse Bot', platformId: 'muse', activeAccountId: 'm1' }
      ],
      typing: { 'muse-bot': true },
      activity: {
        h1: { busy: true, text: '正在读取接口定义', subagents: 3 },
        m1: { busy: true, text: '正在整理资料' }
      }
    })
    expect(tasks.map((task) => [task.title, task.state])).toEqual([
      ['修复登录', 'working'],
      ['Muse Bot', 'working'],
      ['发布版本', 'completed']
    ])
    expect(tasks[0]).toMatchObject({
      subtitle: 'Hark Bot',
      progress: '正在读取接口定义',
      subagents: 3,
      botId: 'hark-bot',
      kind: 'hark',
      projectId: 'p-working',
      emoji: '🤖',
      avatarShape: 'blob',
      avatarColor: 'blue'
    })
    expect(tasks.find((task) => task.title === 'Muse Bot')).toMatchObject({
      subtitle: 'Muse Bot',
      progress: '正在整理资料',
      botId: 'muse-bot',
      kind: 'bot'
    })
  })

  it('does not treat an idle completed-status project as a working task', () => {
    const tasks = collectFloatingTasks({
      bots: [
        {
          id: 'b',
          name: 'B',
          platformId: 'hark',
          harkProjects: [
            {
              id: 'p',
              kind: 'project',
              title: '已完成',
              favorite: false,
              archivedAt: null,
              activityAt: '2026-12-03T00:00:00.000Z',
              status: 'completed'
            }
          ]
        }
      ]
    })
    expect(tasks).toHaveLength(1)
    expect(tasks[0]?.state).toBe('completed')
  })

  it('drops malformed rows that crossed the IPC boundary', () => {
    const valid = { id: 'a', title: 'A', subtitle: 'B', state: 'working', at: 0, botId: 'b', kind: 'bot' }
    expect(parseFloatingTasks([valid, { id: 1 }, null, { ...valid, id: 'c', state: 'odd' }])).toEqual([valid])
    expect(parseFloatingTasks('nope')).toEqual([])
  })
})

describe('formatAgo', () => {
  it('renders short relative times', () => {
    const now = 10 * 24 * 3600_000
    expect(formatAgo(0, now)).toBe('')
    expect(formatAgo(now - 10_000, now)).toBe('刚刚')
    expect(formatAgo(now - 5 * 60_000, now)).toBe('5 分钟前')
    expect(formatAgo(now - 3 * 3600_000, now)).toBe('3 小时前')
    expect(formatAgo(now - 2 * 24 * 3600_000, now)).toBe('2 天前')
  })
})
