import { describe, expect, it } from 'vitest'
import {
  harkActivityTime,
  harkHasHistory,
  harkProjectAwaiting,
  harkProjectDone,
  harkProjectStatus,
  harkProjectTitle,
  harkProjectsByRecency,
  harkStatusUnread,
  harkWorkingProjects,
  parseHarkConversations,
  parseHarkStatuses,
  shouldAutoOpenHarkProject,
  splitAwaitingAction
} from './harkProjects'

describe('harkProject helpers', () => {
  it('parses conversations and keeps recency metadata', () => {
    const result = parseHarkConversations({
      conversations: [
        { id: 'p1', kind: 'project', title: ' 项目一 ', favorite: true, activityAt: '2026-11-24T12:00:00.000Z' },
        { id: 'main', kind: 'main', title: '', createdAt: '2026-11-20T10:00:00.000Z' },
        { id: '' }
      ]
    })
    expect(result).toHaveLength(2)
    expect(result[0]).toMatchObject({ id: 'p1', kind: 'project', title: ' 项目一 ', favorite: true })
    expect(result[1]).toMatchObject({ id: 'main', kind: 'main', title: null })
  })

  it('parses only string statuses', () => {
    expect(parseHarkStatuses({ statuses: { a: 'working', b: 2, c: '' } })).toEqual({ a: 'working' })
  })

  it('titles and times fall back safely', () => {
    expect(harkProjectTitle({ kind: 'main', title: null })).toBe('主对话')
    expect(harkProjectTitle({ kind: 'project', title: '   ' })).toBe('未命名项目')
    expect(harkActivityTime({ activityAt: 'bad' })).toBe(0)
    expect(harkActivityTime({ activityAt: '2026-11-24T12:00:00.000Z' })).toBe(Date.parse('2026-11-24T12:00:00.000Z'))
  })

  it('detects whether a project has task history', () => {
    expect(harkHasHistory({ createdAt: '2026-11-24T12:00:00.000Z', activityAt: '2026-11-24T12:00:00.000Z' })).toBe(false)
    expect(harkHasHistory({ createdAt: '2026-11-24T12:00:00.000Z', activityAt: '2026-11-24T12:01:00.000Z' })).toBe(true)
    expect(harkHasHistory({ activityAt: '2026-11-24T12:01:00.000Z' })).toBe(true)
    expect(harkHasHistory({ activityAt: 'bad' })).toBe(false)
  })

  it('sorts multiple active projects by recency and excludes main/archived', () => {
    const projects = parseHarkConversations({
      conversations: [
        { id: 'old', kind: 'project', title: '旧项目', activityAt: '2026-11-20T10:00:00.000Z' },
        { id: 'main', kind: 'main', title: '主对话', activityAt: '2026-11-25T10:00:00.000Z' },
        { id: 'new', kind: 'project', title: '新项目', activityAt: '2026-11-24T10:00:00.000Z' },
        { id: 'archived', kind: 'project', title: '已归档', archivedAt: '2026-11-24T00:00:00.000Z', activityAt: '2026-11-24T09:00:00.000Z' }
      ]
    })
    expect(harkProjectsByRecency(projects).map((project) => project.id)).toEqual(['new', 'old'])
  })

  it('resolves live and cached status for multiple projects', () => {
    const projects = parseHarkConversations({
      conversations: [
        { id: 'p1', kind: 'project', title: '项目一', status: 'working', activityAt: '2026-11-24T10:00:00.000Z' },
        { id: 'p2', kind: 'project', title: '项目二', status: 'unread', activityAt: '2026-11-24T09:00:00.000Z' },
        { id: 'p3', kind: 'project', title: '项目三', activityAt: '2026-11-24T08:00:00.000Z' }
      ]
    })
    expect(harkProjectStatus(projects[0]!, {})).toBe('working')
    expect(harkProjectStatus(projects[1]!, { p2: 'WORKING' })).toBe('working')
    expect(harkProjectStatus(projects[2]!, {})).toBe('')
    expect(harkWorkingProjects(projects, { p2: 'working' }).map((project) => project.id)).toEqual(['p1', 'p2'])
  })

  it('auto-opens only a single working project', () => {
    const projects = parseHarkConversations({
      conversations: [
        { id: 'p1', kind: 'project', title: '项目一', status: 'working', activityAt: '2026-11-24T10:00:00.000Z' },
        { id: 'p2', kind: 'project', title: '项目二', status: 'unread', activityAt: '2026-11-24T09:00:00.000Z' }
      ]
    })
    expect(shouldAutoOpenHarkProject({ resumeLast: true, projects, statuses: {} })?.id).toBe('p1')
    expect(shouldAutoOpenHarkProject({ activeSessionId: 'main', resumeLast: true, projects, statuses: {} })).toBeNull()
    expect(shouldAutoOpenHarkProject({ resumeLast: false, projects, statuses: {} })).toBeNull()
    expect(
      shouldAutoOpenHarkProject({ resumeLast: true, projects, statuses: { p2: 'working' } })
    ).toBeNull()
  })
})

describe('harkProjectDone', () => {
  const activityAt = '2026-11-27T09:00:00.000Z'

  it('never marks a working project done', () => {
    expect(harkProjectDone({ id: 'p1', status: 'working', activityAt })).toBe(false)
    expect(
      harkProjectDone({ id: 'p1', status: '', activityAt }, { p1: 'working' }, Date.parse('2026-11-27T10:00:00.000Z'))
    ).toBe(false)
  })

  it('recognises completed status but not a bare unread marker', () => {
    expect(harkStatusUnread('unread')).toBe(true)
    expect(harkStatusUnread('has_unread')).toBe(true)
    expect(harkStatusUnread('working')).toBe(false)
    expect(harkProjectDone({ id: 'p1', status: 'completed', activityAt })).toBe(true)
    // Hark returns `unread` for every project with history; it is not a
    // completion signal (otherwise every old project would be 'done').
    expect(harkProjectDone({ id: 'p1', status: 'UNREAD', activityAt })).toBe(false)
    expect(harkProjectDone({ id: 'p1', status: '', activityAt, unread: true })).toBe(false)
  })

  it('uses the recorded completion time only while activity is not newer', () => {
    const completedAt = Date.parse('2026-11-27T10:00:00.000Z')
    expect(
      harkProjectDone({ id: 'p1', status: '', activityAt: '2026-11-27T09:00:00.000Z' }, {}, completedAt)
    ).toBe(true)
    expect(
      harkProjectDone({ id: 'p1', status: '', activityAt: '2026-11-27T11:00:00.000Z' }, {}, completedAt)
    ).toBe(false)
    expect(harkProjectDone({ id: 'p1', status: '', activityAt }, {}, 0)).toBe(false)
  })

  it('keeps the backward-compatible openedAt check', () => {
    const completedAt = Date.parse('2026-11-27T10:00:00.000Z')
    const project = { id: 'p1', status: '', activityAt: '2026-11-27T09:30:00.000Z' }
    expect(harkProjectAwaiting(project, {}, 0, completedAt)).toBe(true)
    expect(harkProjectAwaiting(project, {}, Date.parse('2026-11-27T09:45:00.000Z'), completedAt)).toBe(false)
  })
})

describe('splitAwaitingAction', () => {
  const projects = parseHarkConversations({
    conversations: [
      { id: 'done-new', kind: 'project', title: 'Done new', status: 'completed', activityAt: '2026-11-27T10:00:00.000Z' },
      { id: 'done-read', kind: 'project', title: 'Done read', status: 'completed', activityAt: '2026-11-27T09:00:00.000Z' },
      { id: 'ended-new', kind: 'project', title: 'Ended new', status: 'ended', activityAt: '2026-11-26T09:00:00.000Z' },
      { id: 'working', kind: 'project', title: 'Working', status: 'working', activityAt: '2026-11-28T12:00:00.000Z' },
      { id: 'idle', kind: 'project', title: 'Idle', activityAt: '2026-11-25T09:00:00.000Z' }
    ]
  })

  it('treats finished projects newer than the local open time as awaiting', () => {
    const openedAt = {
      'done-read': Date.parse('2026-11-27T10:00:00.000Z'),
      'ended-new': Date.parse('2026-11-26T09:00:00.000Z')
    }
    const { awaiting, rest } = splitAwaitingAction(projects, {}, openedAt)
    expect(awaiting.map((project) => project.id)).toEqual(['done-new'])
    expect(rest.map((project) => project.id)).toEqual(['working', 'done-read', 'ended-new', 'idle'])
  })

  it('treats every finished project as awaiting when it was never opened', () => {
    const { awaiting } = splitAwaitingAction(projects)
    expect(awaiting.map((project) => project.id)).toEqual(['done-new', 'done-read', 'ended-new'])
  })

  it('uses the live status map over the cached project status', () => {
    const { awaiting, rest } = splitAwaitingAction(projects, { 'done-new': 'working', idle: 'completed' })
    expect(awaiting.map((project) => project.id)).toEqual(['done-read', 'ended-new', 'idle'])
    expect(rest.map((project) => project.id)).toEqual(['working', 'done-new'])
  })

  it('does not pin a bare unread project without a completion record', () => {
    const unread = parseHarkConversations({
      conversations: [
        {
          id: 'unread',
          kind: 'project',
          title: 'Unread',
          status: 'unread',
          activityAt: '2026-11-27T10:00:00.000Z'
        }
      ]
    })
    expect(splitAwaitingAction(unread).awaiting).toEqual([])
    // Only an observed completion record makes it actionable.
    expect(
      splitAwaitingAction(
        unread,
        {},
        {},
        { unread: Date.parse('2026-11-27T10:00:02.000Z') }
      ).awaiting.map((project) => project.id)
    ).toEqual(['unread'])
  })

  it('uses per-project completion records and pins them before newer non-done work', () => {
    const completed = parseHarkConversations({
      conversations: [
        {
          id: 'completed-event',
          kind: 'project',
          title: 'Completed event',
          activityAt: '2026-11-27T10:00:00.000Z'
        },
        { id: 'newer-idle', kind: 'project', title: 'Newer idle', activityAt: '2026-11-28T10:00:00.000Z' },
        {
          id: 'newer-activity',
          kind: 'project',
          title: 'Newer activity',
          activityAt: '2026-11-29T10:00:00.000Z'
        }
      ]
    })
    const completedAt = {
      'completed-event': Date.parse('2026-11-27T10:00:02.000Z'),
      'newer-activity': Date.parse('2026-11-28T10:00:00.000Z')
    }
    const { awaiting, rest } = splitAwaitingAction(completed, {}, {}, completedAt)
    expect(awaiting.map((project) => project.id)).toEqual(['completed-event'])
    expect(rest.map((project) => project.id)).toEqual(['newer-activity', 'newer-idle'])
    expect(
      splitAwaitingAction(
        completed,
        {},
        { 'completed-event': Date.parse('2026-11-27T10:00:02.000Z') },
        completedAt
      ).awaiting
    ).toEqual([])
  })

  it('returns empty groups when nothing needs action', () => {
    expect(splitAwaitingAction([])).toEqual({ awaiting: [], rest: [] })
    const idle = parseHarkConversations({
      conversations: [{ id: 'p1', kind: 'project', title: 'Idle', activityAt: '2026-11-27T10:00:00.000Z' }]
    })
    expect(splitAwaitingAction(idle)).toEqual({ awaiting: [], rest: idle })
  })
})
