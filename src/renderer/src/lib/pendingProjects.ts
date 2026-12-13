import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { Bot } from '@/types'
import { harkActivityTime, harkProjectAwaiting, harkProjectStatus, harkProjectTitle } from '@shared/harkProjects'
import { useBotStore } from '@/store/botStore'

const STORAGE_KEY = 'botark.hark.projectReadAt'
const REFRESH_INTERVAL_MS = 60_000

export interface PendingProjectItem {
  botId: string
  botName: string
  projectId: string
  title: string
  activityAt: string
  status: string
  openedAt: number
  completedAt?: number
}

let cachedReadAt: Record<string, number> | null = null
const listeners = new Set<() => void>()

function localStore(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage
    if (typeof localStorage !== 'undefined') return localStorage
    return null
  } catch {
    return null
  }
}

function readStorage(): Record<string, number> {
  try {
    const raw = localStore()?.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, number> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'number' && Number.isFinite(value)) out[key] = value
    }
    return out
  } catch {
    return {}
  }
}

export function projectReadKey(botId: string, projectId: string): string {
  return botId + '::' + projectId
}

export function getProjectReadAtSnapshot(): Record<string, number> {
  if (!cachedReadAt) cachedReadAt = readStorage()
  return cachedReadAt
}

export function resetProjectReadAtCache(): void {
  cachedReadAt = null
}

function emitProjectReadAt(): void {
  for (const listener of listeners) listener()
}

export function subscribeProjectReadAt(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getProjectOpenedAt(botId: string, projectId: string): number {
  return getProjectReadAtSnapshot()[projectReadKey(botId, projectId)] ?? 0
}

export function markProjectOpened(botId: string, projectId: string, at: number = Date.now()): void {
  const next = { ...getProjectReadAtSnapshot(), [projectReadKey(botId, projectId)]: at }
  cachedReadAt = next
  try {
    localStore()?.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {}
  emitProjectReadAt()
}

export function openedAtByProject(
  botId: string,
  readAt: Record<string, number> = getProjectReadAtSnapshot()
): Record<string, number> {
  const prefix = botId + '::'
  const out: Record<string, number> = {}
  for (const [key, value] of Object.entries(readAt)) {
    if (key.startsWith(prefix)) out[key.slice(prefix.length)] = value
  }
  return out
}

export function collectPendingProjects(
  bots: Bot[],
  readAt: Record<string, number> = getProjectReadAtSnapshot()
): PendingProjectItem[] {
  const items: PendingProjectItem[] = []
  for (const bot of bots) {
    if (bot.platformId !== 'hark' || !bot.harkProjects) continue
    const statuses = bot.harkProjectStatuses ?? {}
    const completedAtByProject = bot.harkProjectCompletedAt ?? {}
    for (const project of bot.harkProjects) {
      if (project.kind !== 'project' || project.archivedAt !== null) continue
      const openedAt = readAt[projectReadKey(bot.id, project.id)] ?? 0
      const completedAt = completedAtByProject[project.id] ?? 0
      if (!harkProjectAwaiting(project, statuses, openedAt, completedAt)) continue
      items.push({
        botId: bot.id,
        botName: bot.name,
        projectId: project.id,
        title: harkProjectTitle(project),
        activityAt: project.activityAt,
        status: harkProjectStatus(project, statuses),
        openedAt,
        completedAt
      })
    }
  }
  return items.sort((left, right) => harkActivityTime(right) - harkActivityTime(left))
}

export function countPendingForBot(bot: Bot, readAt: Record<string, number> = getProjectReadAtSnapshot()): number {
  if (bot.platformId !== 'hark' || !bot.harkProjects) return 0
  return collectPendingProjects([bot], readAt).length
}

export function shouldShowPendingStrip(items: PendingProjectItem[]): boolean {
  return items.length > 0
}

export function pendingCountByBot(items: PendingProjectItem[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const item of items) counts[item.botId] = (counts[item.botId] ?? 0) + 1
  return counts
}

export function formatPendingAge(activityAt: string, now: number = Date.now()): string {
  const time = Date.parse(activityAt)
  if (!Number.isFinite(time)) return ''
  const minutes = Math.floor(Math.max(0, now - time) / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟前'
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours + ' 小时前'
  const days = Math.floor(hours / 24)
  if (days < 7) return days + ' 天前'
  const date = new Date(time)
  return (date.getMonth() + 1) + ' 月 ' + date.getDate() + ' 日'
}

export function useProjectReadAt(): Record<string, number> {
  return useSyncExternalStore(subscribeProjectReadAt, getProjectReadAtSnapshot, getProjectReadAtSnapshot)
}

export function usePendingProjects(): PendingProjectItem[] {
  const bots = useBotStore((state) => state.bots)
  const selectedBotId = useBotStore((state) => state.selectedBotId)
  const readAt = useProjectReadAt()
  const harkBots = useMemo(() => bots.filter((bot) => bot.platformId === 'hark'), [bots])
  // Only the Hark bot on screen is refreshed; never-opened bots hold no connection.
  const refreshBotId = harkBots.find((bot) => bot.id === selectedBotId)?.id

  useEffect(() => {
    if (!refreshBotId) return
    const refresh = () => {
      void useBotStore.getState().refreshHarkProjects(refreshBotId).catch(() => undefined)
    }
    refresh()
    const timer = window.setInterval(refresh, REFRESH_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [refreshBotId])

  return useMemo(() => collectPendingProjects(harkBots, readAt), [harkBots, readAt])
}
