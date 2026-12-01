import type { ConnectionStatus } from '@adapters/types'
import { harkProjectTitle, harkProjectsByRecency, harkWorkingProjects } from '@shared/harkProjects'
import type { Bot, BotAccount, BotGroup, ChatMessage } from '@/types'

/** Hark project the bot is working in right now — the conversation's workspace name. */
export function botProjectName(bot: Bot): string {
  if (bot.platformId !== 'hark') return ''
  const activeTitle = bot.activeSessionTitle?.trim()
  if (activeTitle) return activeTitle
  const projects = bot.harkProjects ?? []
  const active = projects.find(
    (project) =>
      project.id === bot.activeSessionId && project.kind === 'project' && project.archivedAt === null
  )
  if (active) return harkProjectTitle(active)
  const working = harkWorkingProjects(projects, bot.harkProjectStatuses ?? {})
  const workingHere = working.find((project) => project.id === bot.activeSessionId)
  const workingRecent = workingHere ?? harkProjectsByRecency(working)[0]
  return workingRecent ? harkProjectTitle(workingRecent) : ''
}

/** Bot name prefixed with the Hark project it is currently working in, for distinguishing sessions. */
export function botDisplayName(bot: Bot): string {
  const project = botProjectName(bot)
  return project ? `[${project}] ${bot.name}` : bot.name
}

/** A bot's status is the status of the account it currently sends from. */
export function getBotStatus(bot: Bot, accounts: Record<string, BotAccount>): ConnectionStatus {
  return accounts[bot.activeAccountId]?.status ?? 'offline'
}

export function getBotAccounts(bot: Bot, accounts: Record<string, BotAccount>): BotAccount[] {
  return bot.accountIds.map((id) => accounts[id]).filter((a): a is BotAccount => a !== undefined)
}

export function lastMessage(messages: ChatMessage[] | undefined): ChatMessage | undefined {
  return messages && messages.length > 0 ? messages[messages.length - 1] : undefined
}

/** Case-insensitive match on bot name, description, group, and account names. */
export function botMatches(
  bot: Bot,
  query: string,
  accounts: Record<string, BotAccount>,
  group: BotGroup | undefined
): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const haystack = [
    bot.name,
    bot.description,
    group?.name ?? '',
    ...getBotAccounts(bot, accounts).flatMap((a) => [a.displayName, a.handle])
  ]
  return haystack.some((value) => value.toLowerCase().includes(q))
}
