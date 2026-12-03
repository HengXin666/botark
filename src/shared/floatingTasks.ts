import { harkProjectTitle, type HarkProjectSummary } from './harkProjects'

export const FLOATING_TASKS_KEY = 'botark:floating-tasks'
export const FLOATING_TASK_FOCUS_CHANNEL = 'bothub:floating:focus'
export const FLOATING_TASK_OPEN_CHANNEL = 'bothub:floating:open-task'

export type FloatingTaskState = 'working' | 'completed'

export interface FloatingTaskTarget {
  botId: string
  kind: 'hark' | 'bot'
  projectId?: string
  title?: string
}

export interface FloatingTask {
  id: string
  /** Project title for Hark, or the active conversation title for other bots. */
  title: string
  /** The name we gave the bot; rendered after the project title. */
  subtitle: string
  state: FloatingTaskState
  at: number
  /** Latest narration / activity line while the bot is working. */
  progress?: string
  botId: string
  kind: 'hark' | 'bot'
  projectId?: string
  avatar?: string
  avatarShape?: string
  avatarColor?: string
  emoji?: string
}

interface FloatingBotLike {
  id: string
  name: string
  platformId?: string
  activeAccountId?: string
  activeSessionId?: string
  activeSessionTitle?: string
  emoji?: string
  avatar?: string
  avatarShape?: string
  avatarColor?: string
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
    const workingProjects = projects.filter(
      (project) => project.kind === 'project' && projectStatus(project, bot.harkProjectStatuses) === 'working'
    )
    const activity = bot.activeAccountId ? state.activity?.[bot.activeAccountId] : undefined
    const progress = activity?.busy ? activity.text?.trim() || '' : ''
    // The account-level narration belongs to the active project. With a single
    // working project it is unambiguous; with several, only the active one gets it.
    const currentWorkingId =
      bot.activeSessionId && workingProjects.some((project) => project.id === bot.activeSessionId)
        ? bot.activeSessionId
        : workingProjects.length === 1
          ? workingProjects[0]!.id
          : ''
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
          at,
          progress: project.id === currentWorkingId && progress ? progress : '正在工作…',
          botId: bot.id,
          kind: 'hark',
          projectId: project.id,
          avatar: bot.avatar,
          avatarShape: bot.avatarShape,
          avatarColor: bot.avatarColor,
          emoji: bot.emoji
        })
      } else if (completedAt > 0 || isCompletedStatus(status)) {
        add({
          id: `hark:${bot.id}:${project.id}`,
          title: harkProjectTitle(project),
          subtitle: bot.name,
          state: 'completed',
          at: completedAt || at,
          botId: bot.id,
          kind: 'hark',
          projectId: project.id,
          avatar: bot.avatar,
          avatarShape: bot.avatarShape,
          avatarColor: bot.avatarColor,
          emoji: bot.emoji
        })
      }
    }
    if (hasWorkingProject) continue
    const busy = Boolean(state.typing?.[bot.id] || state.typing?.[bot.activeAccountId ?? ''] || activity?.busy)
    if (busy) {
      add({
        id: `bot:${bot.id}:working`,
        title: bot.activeSessionTitle?.trim() || bot.name,
        subtitle: bot.name,
        state: 'working',
        at: 0,
        progress: progress || '正在回复',
        botId: bot.id,
        kind: 'bot',
        avatar: bot.avatar,
        avatarShape: bot.avatarShape,
        avatarColor: bot.avatarColor,
        emoji: bot.emoji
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
