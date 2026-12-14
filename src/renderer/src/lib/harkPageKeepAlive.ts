import { HARK_OPENED_IDLE_MS } from '@shared/harkLive'
import type { Bot, BotAccount, ChatMessage } from '@/types'

/** Keep at most this many recently seen Hark pages warm in the background. */
export const HARK_BACKGROUND_PAGE_LIMIT = 30
/** Background pages are refreshed no faster than once every 30 seconds. */
export const HARK_PAGE_REFRESH_MS = 30_000
/** After a good refresh the live sync stream carries the page; the snapshot only double-checks it. */
export const HARK_PAGE_VERIFY_MS = 5 * 60_000
/** After this many consecutive failures the page is shown as disconnected instead of pretending to be alive. */
export const HARK_PAGE_STALE_AFTER_FAILURES = 2
/** Back off failed pages up to five minutes so a dead session does not hammer Hark. */
export const HARK_PAGE_MAX_BACKOFF_MS = 5 * 60_000

export interface HarkPageSyncState {
  status: 'idle' | 'refreshing' | 'ok' | 'stale'
  failures: number
  lastSyncedAt?: number
  nextSyncAt?: number
  error?: string
}

function lastMessageAt(messages: ChatMessage[] | undefined): number {
  let newest = 0
  for (const message of messages ?? []) {
    if (message.createdAt > newest) newest = message.createdAt
  }
  return newest
}

/**
 * Pages worth keeping warm: Hark chats the user had on screen within
 * HARK_OPENED_IDLE_MS, whose account is reachable, excluding the page on screen
 * (that one keeps its full live watcher). Never-opened chats are never fetched.
 * Newest conversations get the limited slots first.
 */
export function selectHarkKeepAlivePages(args: {
  bots: Bot[]
  accounts: Record<string, BotAccount>
  messages: Record<string, ChatMessage[]>
  selectedBotId: string | null
  /** When each bot was last on screen. */
  seenAt: Record<string, number>
  now: number
  limit?: number
}): string[] {
  const limit = args.limit ?? HARK_BACKGROUND_PAGE_LIMIT
  if (limit <= 0) return []
  return args.bots
    .filter((bot) => {
      if (bot.platformId !== 'hark') return false
      if (bot.harkProjectsOpen !== false) return false
      if (!bot.activeSessionId) return false
      if (bot.id === args.selectedBotId) return false
      if (args.now - (args.seenAt[bot.id] ?? 0) >= HARK_OPENED_IDLE_MS) return false
      const account = args.accounts[bot.activeAccountId]
      return Boolean(account && (account.status === 'online' || account.status === 'busy'))
    })
    .sort((left, right) => {
      const byMessage = lastMessageAt(args.messages[right.id]) - lastMessageAt(args.messages[left.id])
      return byMessage !== 0 ? byMessage : right.createdAt - left.createdAt
    })
    .slice(0, limit)
    .map((bot) => bot.id)
}

/**
 * Delay before the next background refresh. Never below 30s; consecutive
 * failures double it up to five minutes so a dead page stops reconnecting in a
 * tight loop.
 */
export function nextHarkPageDelay(failures: number): number {
  if (failures <= 0) return HARK_PAGE_REFRESH_MS
  return Math.min(HARK_PAGE_REFRESH_MS * 2 ** (failures - 1), HARK_PAGE_MAX_BACKOFF_MS)
}
