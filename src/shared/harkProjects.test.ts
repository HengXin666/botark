import { describe, expect, it } from 'vitest'
import {
  harkActivityTime,
  harkHasHistory,
  harkProjectStatus,
  harkProjectTitle,
  harkProjectsByRecency,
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

describe('splitAwaitingAction', () => {
  it('takes unread projects first and keeps both groups in recency order', () => {
    const projects = parseHarkConversations({
      conversations: [
        { id: 'working', kind: 'project', title: 'Working', status: 'working', activityAt: '2026-11-28T12:00:00.000Z' },
        { id: 'unread-old', kind: 'project', title: 'Unread old', status: 'unread', activityAt: '2026-11-24T09:00:00.000Z' },
        { id: 'idle', kind: 'project', title: 'Idle', activityAt: '2026-11-26T09:00:00.000Z' },
        { id: 'unread-new', kind: 'project', title: 'Unread new', status: 'UNREAD', activityAt: '2026-11-27T09:00:00.000Z' }
      ]
    })
    const { awaiting, rest } = splitAwaitingAction(projects)
    expect(awaiting.map((project) => project.id)).toEqual(['unread-new', 'unread-old'])
    expect(rest.map((project) => project.id)).toEqual(['working', 'idle'])
  })

  it('treats finished or ended projects as awaiting only while unread', () => {
    const projects = parseHarkConversations({
      conversations: [
        { id: 'done-unread', kind: 'project', title: 'Done unread', status: 'completed', unread: true, activityAt: '2026-11-27T10:00:00.000Z' },
        { id: 'done-read', kind: 'project', title: 'Done read', status: 'completed', unread: false, activityAt: '2026-11-27T09:00:00.000Z' },
        { id: 'ended-unread', kind: 'project', title: 'Ended unread', status: 'ended', hasUnread: true, activityAt: '2026-11-26T09:00:00.000Z' },
        { id: 'compound', kind: 'project', title: 'Compound', status: 'completed_unread', activityAt: '2026-11-25T09:00:00.000Z' }
      ]
    })
    const { awaiting, rest } = splitAwaitingAction(projects)
    expect(awaiting.map((project) => project.id)).toEqual(['done-unread', 'ended-unread', 'compound'])
    expect(rest.map((project) => project.id)).toEqual(['done-read'])
  })

  it('uses the live status map over the cached project status', () => {
    const projects = parseHarkConversations({
      conversations: [
        { id: 'p1', kind: 'project', title: 'Cached completed', status: 'completed', unread: true, activityAt: '2026-11-27T10:00:00.000Z' },
        { id: 'p2', kind: 'project', title: 'Cached unread', status: 'unread', activityAt: '2026-11-27T09:00:00.000Z' }
      ]
    })
    const { awaiting, rest } = splitAwaitingAction(projects, { p1: 'working', p2: 'working' })
    expect(awaiting).toEqual([])
    expect(rest.map((project) => project.id)).toEqual(['p1', 'p2'])
  })

  it('returns empty groups when nothing needs action', () => {
    expect(splitAwaitingAction([])).toEqual({ awaiting: [], rest: [] })
    const projects = parseHarkConversations({
      conversations: [{ id: 'p1', kind: 'project', title: 'Idle', activityAt: '2026-11-27T10:00:00.000Z' }]
    })
    expect(splitAwaitingAction(projects)).toEqual({ awaiting: [], rest: projects })
  })
})
