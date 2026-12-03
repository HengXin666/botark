import { harkProjectTitle, type HarkProjectSummary } from './harkProjects'

export const FLOATING_TASKS_KEY = 'botark:floating-tasks'

export type FloatingTaskState = 'working' | 'completed'

export interface FloatingTask {
  id: string
  title: string
  subtitle: string
  state: FloatingTaskState
  at: number
}

interface FloatingBotLike {
  id: string
  name: string
  platformId?: string
  activeAccountId?: string
  harkProjects?: HarkProjectSummary[]
  harkProjectStatuses?: Record<string, string>
  harkProjectCompletedAt?: Record<string, number>
}

export interface FloatingTaskSourceState {
  bots?: FloatingBotLike[]
  typing?: Record<string, boolean>
  activity?: Record<string, { busy?: boolean; text?: string | null }>
}

const COMPLETED = new Set(['complete', 'completed', 'done', 'ended', 'finished'])

function projectStatus(project: HarkProjectSummary, statuses: Record<string, string> | undefined): string {
  return (statuses?.[project.id] || project.status || '').toLowerCase()
}

function isCompletedStatus(status: string): boolean {
  return status
    .split(/[^a-z]+/)
    .filter(Boolean)
    .some((token) => COMPLETED.has(token))
}

/**
 * Compact task snapshot for the always-on-top window. It deliberately ignores
 * messages/history so the floating renderer never has to parse the full
 * workspace blob on every refresh.
 */
export function collectFloatingTasks(state: FloatingTaskSourceState): FloatingTask[] {
  const tasks: FloatingTask[] = []
  const seen = new Set<string>()
  const add = (task: FloatingTask): void => {
    if (seen.has(task.id)) return
    seen.add(task.id)
    tasks.push(task)
  }
  for (const bot of state.bots ?? []) {
    const projects = Array.isArray(bot.harkProjects) ? bot.harkProjects : []
    let hasWorkingProject = false
    for (const project of projects) {
      if (project.kind !== 'project') continue
      const status = projectStatus(project, bot.harkProjectStatuses)
      const completedAt = Number(bot.harkProjectCompletedAt?.[project.id] || 0)
      const at = Number.isFinite(Date.parse(project.activityAt)) ? Date.parse(project.activityAt) : completedAt
      if (status === 'working') {
        hasWorkingProject = true
        add({
          id: `hark:${bot.id}:${project.id}`,
          title: harkProjectTitle(project),
          subtitle: bot.name,
          state: 'working',
          at
        })
      } else if (completedAt > 0 || isCompletedStatus(status)) {
        add({
          id: `hark:${bot.id}:${project.id}`,
          title: harkProjectTitle(project),
          subtitle: bot.name,
          state: 'completed',
          at: completedAt || at
        })
      }
    }
    if (hasWorkingProject) continue
    const activity = bot.activeAccountId ? state.activity?.[bot.activeAccountId] : undefined
    const busy = Boolean(state.typing?.[bot.id] || state.typing?.[bot.activeAccountId ?? ''] || activity?.busy)
    if (busy) {
      add({
        id: `bot:${bot.id}:working`,
        title: bot.name,
        subtitle: activity?.text || '正在回复',
        state: 'working',
        at: 0
      })
    }
  }
  const working = tasks
    .filter((task) => task.state === 'working')
    .sort((left, right) => right.at - left.at)
  const completed = tasks
    .filter((task) => task.state === 'completed')
    .sort((left, right) => right.at - left.at)
    .slice(0, 24)
  return [...working, ...completed]
}
