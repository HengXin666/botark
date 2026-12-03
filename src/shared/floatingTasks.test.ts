import { describe, expect, it } from 'vitest'
import { collectFloatingTasks } from './floatingTasks'

describe('collectFloatingTasks', () => {
  it('collects working and completed Hark projects plus generic busy bots', () => {
    const tasks = collectFloatingTasks({
      bots: [
        {
          id: 'hark-bot',
          name: 'Hark Bot',
          platformId: 'hark',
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
      activity: { m1: { busy: true, text: '正在整理资料' } }
    })
    expect(tasks.map((task) => [task.title, task.state])).toEqual([
      ['修复登录', 'working'],
      ['Muse Bot', 'working'],
      ['发布版本', 'completed']
    ])
    expect(tasks.find((task) => task.title === 'Muse Bot')?.subtitle).toBe('正在整理资料')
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
})
