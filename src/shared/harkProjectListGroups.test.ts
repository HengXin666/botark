import { describe, expect, it } from 'vitest'
import { harkProjectListGroups, harkWaitingGroupLabel, type HarkProjectSummary } from './harkProjects'

const at = (iso: string) => Date.parse(iso)

function project(id: string, title: string, activityAt: string): HarkProjectSummary {
  return { id, kind: 'project', title, favorite: false, archivedAt: null, activityAt }
}

const projects = [
  project('done-new', '周报整理', '2027-01-01T10:00:00Z'),
  project('working', '官网改版', '2027-01-01T09:00:00Z'),
  project('done-read', '旧项目', '2027-01-01T08:00:00Z'),
  project('idle', '季度计划', '2027-01-01T07:00:00Z'),
  project('done-old', '周会纪要', '2027-01-01T06:00:00Z')
]
const statuses = { working: 'working', 'done-new': 'unread', 'done-old': 'unread', idle: 'unread' }
// 完成时间 >= 最后活动: 已完成; done-read 已在完成后打开过, 不再算待处理
const completedAt = {
  'done-new': at('2027-01-01T10:00:00Z'),
  'done-read': at('2027-01-01T08:00:00Z'),
  'done-old': at('2027-01-01T06:00:00Z')
}
const openedAt = { 'done-read': at('2027-01-01T08:30:00Z') }

describe('harkProjectListGroups', () => {
  it('moves finished-awaiting projects into the waiting group and keeps the rest on top', () => {
    const groups = harkProjectListGroups({ projects, statuses, openedAt, completedAt })
    expect(groups.waiting.map((item) => item.id)).toEqual(['done-new', 'done-old'])
    expect(groups.active.map((item) => item.id)).toEqual(['working', 'done-read', 'idle'])
  })

  it('never lists a project in both groups', () => {
    const groups = harkProjectListGroups({ projects, statuses, openedAt, completedAt })
    const ids = [...groups.active, ...groups.waiting].map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toHaveLength(projects.length)
  })

  it('applies the search keyword to both groups', () => {
    const groups = harkProjectListGroups({ projects, statuses, openedAt, completedAt, query: '  周 ' })
    expect(groups.waiting.map((item) => item.id)).toEqual(['done-new', 'done-old'])
    expect(groups.active).toEqual([])
    expect(harkProjectListGroups({ projects, statuses, openedAt, completedAt, query: '官网' }).waiting).toEqual([])
  })

  it('treats a project with newer activity than its completion as active again', () => {
    const groups = harkProjectListGroups({
      projects: [project('p', '再次追问', '2027-01-01T11:00:00Z')],
      completedAt: { p: at('2027-01-01T10:00:00Z') }
    })
    expect(groups.waiting).toEqual([])
    expect(groups.active.map((item) => item.id)).toEqual(['p'])
  })

  it('labels the folded group with its count', () => {
    expect(harkWaitingGroupLabel(3)).toBe('等待中 (3)')
  })
})
