/**
 * Derived sidebar categories (HX-AIOA #906 usage split). These are a view
 * over the workspace, never stored groups: real group trees stay as they are.
 */
export type UsageCategory = 'local' | 'vps' | 'pure'

/** Account handles the VPS HX-AIOA tree owns, persisted before the tree is stripped from sync views. */
export const VPS_AIOA_HANDLES_KEY = 'botark-vps-aioa-handles-v2'
const LEGACY_VPS_AIOA_HANDLES_KEY = 'botark-vps-aioa-handles-v1'

export interface UsageBotLike {
  id: string
  localLocked?: boolean
  activeAccountId?: string
  accountIds?: string[]
  activeSessionId?: string
  harkProjects?: unknown[]
  harkProjectStatuses?: Record<string, unknown>
}

export interface UsageAccountLike {
  handle?: string
  displayName?: string
}

export function loadVpsAioaHandles(): Set<string> {
  try {
    // One-time cleanup of the v1.13.9 key that wrongly held every VPS handle.
    localStorage.removeItem(LEGACY_VPS_AIOA_HANDLES_KEY)
    const raw = localStorage.getItem(VPS_AIOA_HANDLES_KEY)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw) as unknown
    return new Set(Array.isArray(parsed) ? parsed.flatMap((row) => (typeof row === 'string' && row.trim() ? [row.trim().toLowerCase()] : [])) : [])
  } catch {
    return new Set()
  }
}

export function saveVpsAioaHandles(handles: Iterable<string>): void {
  const clean = [...new Set([...handles].map((handle) => handle.trim().toLowerCase()).filter(Boolean))]
  try {
    localStorage.setItem(VPS_AIOA_HANDLES_KEY, JSON.stringify(clean.sort()))
  } catch {
    /* storage unavailable */
  }
}

export function usageHandleOf(bot: UsageBotLike, accounts: Record<string, UsageAccountLike>): string {
  const id = bot.activeAccountId || bot.accountIds?.[0] || ''
  const account = accounts[id]
  return (account?.handle || account?.displayName || '').trim().toLowerCase()
}

/**
 * Classify one bot: a VPS-owned AIOA handle is `vps` even when the desktop
 * also holds local messages for it; otherwise any local usage signal (message
 * history, an active session, Hark projects or their statuses) is `local`;
 * everything else is `pure`.
 */
export function classifyBot(
  bot: UsageBotLike,
  accounts: Record<string, UsageAccountLike>,
  messages: Record<string, unknown> | undefined,
  vpsHandles: ReadonlySet<string>,
  marks?: { botIds?: ReadonlySet<string>; accountIds?: ReadonlySet<string> }
): UsageCategory {
  const handle = usageHandleOf(bot, accounts)
  if (handle && vpsHandles.has(handle)) return 'vps'
  const list = messages?.[bot.id]
  const hasMessages = Array.isArray(list) ? list.length > 0 : Boolean(list && typeof list === 'object' && Object.keys(list as object).length > 0)
  const accountId = bot.activeAccountId || bot.accountIds?.[0] || ''
  const marked = Boolean(marks?.botIds?.has(bot.id) || (accountId && marks?.accountIds?.has(accountId)))
  const statuses = bot.harkProjectStatuses
  const hasStatuses = Boolean(statuses && typeof statuses === 'object' && Object.keys(statuses).length > 0)
  const usedLocally =
    bot.localLocked === true ||
    marked ||
    hasMessages ||
    Boolean(bot.activeSessionId) ||
    (Array.isArray(bot.harkProjects) && bot.harkProjects.length > 0) ||
    hasStatuses
  return usedLocally ? 'local' : 'pure'
}

export interface UsageCounts {
  local: number
  vps: number
  pure: number
  total: number
}

export function usageCounts(
  bots: ReadonlyArray<UsageBotLike>,
  accounts: Record<string, UsageAccountLike>,
  messages: Record<string, unknown> | undefined,
  vpsHandles: ReadonlySet<string>,
  marks?: { botIds?: ReadonlySet<string>; accountIds?: ReadonlySet<string> }
): UsageCounts {
  const counts: UsageCounts = { local: 0, vps: 0, pure: 0, total: bots.length }
  for (const bot of bots) counts[classifyBot(bot, accounts, messages, vpsHandles, marks)] += 1
  return counts
}
