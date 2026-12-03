import type { Bot } from '@/types'

/**
 * Stable key for a temporary composer draft. A bot may have several Hark
 * projects / platform sessions, so the session id is part of the key.
 */
export function composerDraftKey(
  bot: Pick<Bot, 'id' | 'activeSessionId' | 'activeSessionKind'>
): string {
  const sessionId = bot.activeSessionId?.trim()
  if (sessionId) return `bot:${bot.id}:session:${sessionId}`
  return `bot:${bot.id}:default`
}
