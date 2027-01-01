import { create } from 'zustand'
import { persist, type PersistStorage, type StorageValue } from 'zustand/middleware'
import { getPlatform } from '@adapters/platforms'
import { adapterRegistry } from '@adapters/registry'
import { AdapterError, type AttachmentMeta, type ConnectionStatus, type IncomingMessage, type PlatformId } from '@adapters/types'
import { createId } from '@shared/id'
import { moveById } from '@shared/groupOrder'
import { loadRemoteLock, saveRemoteLock, type RemoteLockState } from '@shared/localLock'
import { moveAmongSiblings, placeBeside, removeAndReparent, setParent } from '@shared/groupTree'
import { repairLegacyUsageGroups } from '@shared/groupTreeRepair'
import { createSeed } from '@/data/seed'
import type { AccountDraft, Bot, BotAccount, BotGroup, ChatMessage, ChatReplyTarget, NewBotInput } from '@/types'
import { parseHarkConversations, parseHarkStatuses, type HarkProjectSummary } from '@shared/harkProjects'
import type { HarkActiveWork } from '@shared/harkActivity'
import { harkToolView } from '@shared/harkSubagents'
import { clearNoReplyFlag, createSafeStorage, sanitizePersisted, SEND_HARD_TIMEOUT_MS, SendTimeoutError, toPersistedMessages, withTimeout, deliveryAfterError, createInFlightSet, hasLostAttachments, ATTACHMENTS_LOST_TEXT } from './delivery'
import { mergeOlderMessages, messageHistoryFromEdge, type MessageHistoryState } from '@/lib/messageHistory'
import { markSessionUiSent } from '@/lib/sessionOrigins'
import type { HarkPageSyncState } from '@/lib/harkPageKeepAlive'

let warnedStorage = false
const workspaceBacking = createSafeStorage(
  () => (typeof localStorage === 'undefined' ? undefined : localStorage),
  (error) => {
    if (warnedStorage) return
    warnedStorage = true
    console.warn('[bothub] could not save workspace:', error instanceof Error ? error.name : 'error')
  }
)

/**
 * Persist the workspace at most twice a second. zustand's createJSONStorage
 * stringifies on every set(), which means every streaming token paid a full
 * JSON.stringify + localStorage.setItem (the workspace is ~800KB). Debounce
 * first, then stringify, so a token burst produces one write instead of one
 * per token; flush on hide/unload so nothing is lost when the window closes.
 */
function createWorkspaceStorage(): PersistStorage<Record<string, unknown>> {
  const WRITE_DELAY_MS = 500
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending: { name: string; value: StorageValue<Record<string, unknown>> } | null = null

  const flush = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (!pending) return
    const { name, value } = pending
    pending = null
    const state = (value.state ?? {}) as Record<string, unknown>
    const messages = (state.messages ?? {}) as Record<string, ChatMessage[]>
    workspaceBacking.setItem(
      name,
      JSON.stringify({
        ...value,
        state: { ...state, messages: toPersistedMessages(messages) }
      })
    )
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', flush)
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush()
    })
  }

  return {
    getItem: (name) => {
      const raw = workspaceBacking.getItem(name)
      if (!raw) return null
      try {
        return JSON.parse(raw) as StorageValue<Record<string, unknown>>
      } catch {
        return null
      }
    },
    setItem: (name, value) => {
      pending = { name, value }
      if (timer) clearTimeout(timer)
      timer = setTimeout(flush, WRITE_DELAY_MS)
    },
    removeItem: (name) => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      pending = null
      workspaceBacking.removeItem(name)
    }
  }
}

const workspaceStorage = createWorkspaceStorage()

/** Handles whose group an older desktop wrote into the VPS sync base (pre-upgrade evidence). */
function legacySyncBaseGroups(): Map<string, string> {
  const out = new Map<string, string>()
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem('botark-vps-sync-base-v1')
    if (!raw) return out
    const bases = JSON.parse(raw) as Record<string, Record<string, unknown>>
    for (const base of Object.values(bases ?? {})) {
      if (!base || typeof base !== 'object') continue
      for (const [key, value] of Object.entries(base)) {
        if (!key.startsWith('bot-group:') || typeof value !== 'string' || !value) continue
        const handle = key.slice('bot-group:'.length)
        if (!out.has(handle)) out.set(handle, value)
      }
    }
  } catch {
    /* storage unavailable */
  }
  return out
}

const NO_REPLY_TEXT = '已送达，但没有收到回复'

function electronBridge() {
  if (typeof window === 'undefined') return undefined
  return window.electron
}

/** Native Android WebView host (see src/renderer/src/lib/androidBridge.ts). */
function androidBridge() {
  if (typeof window === 'undefined') return undefined
  return window.BotArkNative
}

export interface BotHubState {
  groups: BotGroup[]
  bots: Bot[]
  accounts: Record<string, BotAccount>
  /** Conversation per bot, keyed by bot id. */
  messages: Record<string, ChatMessage[]>
  /** Hark: incremental older-message pager per bot (transient, not persisted). */
  messageHistory: Record<string, MessageHistoryState>
  /** Hark: health of the low-frequency background refresh per bot (transient, not persisted). */
  harkPageSync: Record<string, HarkPageSyncState>
  /** When each bot was last on screen; only these pages stay warm (transient, not persisted). */
  harkSeenAt: Record<string, number>
  /** Bot ids whose reply is currently being generated. */
  typing: Record<string, boolean>
  /** Per-account Muse agent.status phrase. */
  activity: Record<string, import('@/types').BotActivity>
  selectedBotId: string | null
  collapsedGroups: Record<string, boolean>
  infoPanelOpen: boolean
  /** Sidebar collapsed into compact icon rail (Grok Bot style). */
  sidebarCollapsed: boolean
  /** Sidebar width in px (dragged by its right edge). */
  sidebarWidth: number
  addBotOpen: boolean
  /** Optional platform pre-highlighted when opening AddBotDialog from Onboarding. */
  addBotInitialPlatform: PlatformId | null
  /** Bumped on every open so each add-bot flow starts fresh. */
  addBotKey: number
  /** Interactive product & security onboarding tour modal. */
  onboardingOpen: boolean
  /** Command palette (⌘K); `paletteQuery` seeds it when typing opens it. */
  paletteOpen: boolean
  paletteQuery: string
  paletteKey: number
  /** Show the embedded platform web session instead of the chat (Electron only). */
  webSessionOpen: boolean
  /** Open the dedicated Grok Bot-style Settings view in the main pane. */
  settingsOpen: boolean
  /** Open the quota usage dashboard (shared by desktop and mobile). */
  quotaStatsOpen: boolean
  /** Open the collaboration rooms full-page view. */
  roomsOpen: boolean
  /** Selected collaboration room id. */
  selectedRoomId: string | null
  settingsTab:
    | 'overview'
    | 'general'
    | 'muse-accounts'
    | 'dot-accounts'
    | 'grok-accounts'
    | 'hark-accounts'
    | 'hermes-accounts'
    | 'antigravity-accounts'
    | 'mobile-sync'
    | 'api-keys'
    | 'proxy-pool'
  /** Active document/article opened in the right-side Split-Pane Document Canvas. */
  activeDocument: import('@/components/chat/NativeDocumentDialog').NativeDocumentTarget | null
  /** Per-bot pending quote-reply target shown in Composer. */
  replyingTo: Record<string, ChatReplyTarget | undefined>
  /** Temporary composer text per conversation/session, persisted with the workspace. */
  drafts: Record<string, string>
  /** Per-account Grok agentIds explicitly removed from sidebar so auto-sync respects user deletion until manual sync. */
  dismissedGrokAgents: Record<string, string[]>
  /** Hark: open the last active conversation on launch instead of the project list. */
  harkResumeLastConversation: boolean
  /** 「等待中」(已完成 · 待我处理) 分组是否展开; 默认折叠, 侧栏与项目页共用 */
  waitingGroupExpanded: boolean

  // Navigation & layout
  selectBot: (botId: string) => void
  setActiveDocument: (doc: import('@/components/chat/NativeDocumentDialog').NativeDocumentTarget | null) => void
  setReplyTarget: (botId: string, target: ChatReplyTarget | null) => void
  setDraft: (key: string, text: string) => void
  clearDraft: (key: string) => void
  deleteMessages: (botId: string, messageIds: string[]) => void
  toggleGroup: (groupId: string) => void
  /** Create a local sidebar section (Grok-like; not a host API). */
  addGroup: (name?: string) => string
  renameGroup: (groupId: string, name: string) => void
  /** Drop a section; its bots move to another section. Keeps at least one. */
  removeGroup: (groupId: string) => void
  /** Move a section to `toIndex` in the sidebar order (the order of `groups`). */
  moveGroup: (groupId: string, toIndex: number) => void
  /** Nest a section under `parentId` (null for top level); refused when it would form a cycle. */
  setGroupParent: (groupId: string, parentId: string | null) => void
  /** Move a section one step up (-1) or down (+1) among its siblings. */
  moveGroupAmongSiblings: (groupId: string, delta: number) => void
  /** Drop a section beside another one: it joins that row's sibling list there. */
  placeGroupBeside: (groupId: string, targetId: string, after?: boolean) => void
  moveBotToGroup: (botId: string, groupId: string) => void
  togglePinBot: (botId: string) => void
  /** Accounts and groups locked for local-only use (remote dispatch forbidden). Persisted in localStorage. */
  remoteLock: RemoteLockState
  toggleBotLocalLock: (botId: string) => void
  toggleGroupLocalLock: (groupId: string) => void
  /** Local drag-reorder: place `botId` before `beforeId` (or at end) inside `groupId`. */
  reorderBot: (botId: string, groupId: string, beforeId: string | null) => void
  toggleInfoPanel: () => void
  toggleSidebarCollapsed: () => void
  setSidebarWidth: (width: number) => void
  setAddBotOpen: (open: boolean, initialPlatform?: PlatformId | null) => void
  setOnboardingOpen: (open: boolean) => void
  toggleWebSession: () => void
  setQuotaStatsOpen: (open: boolean) => void
  setRoomsOpen: (open: boolean, roomId?: string | null) => void
  selectRoom: (roomId: string) => void
  setSettingsOpen: (
    open: boolean,
    tab?:
      | 'overview'
      | 'general'
      | 'muse-accounts'
      | 'dot-accounts'
      | 'grok-accounts'
      | 'hark-accounts'
      | 'hermes-accounts'
      | 'antigravity-accounts'
      | 'mobile-sync'
      | 'api-keys'
      | 'proxy-pool'
  ) => void
  openPalette: (query?: string) => void
  closePalette: () => void
  /** Select the bot `offset` rows away in sidebar order (wraps). */
  selectAdjacentBot: (offset: number) => void

  // Creation
  /** Create a bot (and any new accounts/group), select it, and connect its accounts. */
  addBot: (input: NewBotInput) => string
  addAccountsToBot: (botId: string, drafts: AccountDraft[]) => void
  renameBot: (botId: string, name: string) => void
  setBotAvatar: (botId: string, avatar: string | undefined) => void
  setBotCharacter: (botId: string, character: { shape?: string; color?: string }) => void
  /** Delete a bot; accounts no other bot uses are signed out and dropped. */
  removeBot: (botId: string) => Promise<void>

  // Conversation
  sendMessage: (botId: string, text: string, attachments?: AttachmentMeta[]) => Promise<void>
  retryMessage: (botId: string, messageId: string) => Promise<void>
  receiveMessage: (message: IncomingMessage) => void
  /** Upsert a streaming assistant bubble (same id updated as deltas arrive). */
  applyMessageDelta: (messageId: string, conversationId: string, accountId: string, text: string, widgets?: import('@/types').ChatOptionWidget[], tools?: import('@/types').ChatToolCall[], media?: import('@/types').ChatMediaPart[], richWidgets?: import('@/types').ChatRichWidget[], sessionId?: string) => void
  setTyping: (botId: string, isTyping: boolean) => void
  setActivity: (accountId: string, activity: import('@/types').BotActivity | null) => void
  setMessageWidgets: (botId: string, messageId: string, widgets: import('@/types').ChatOptionWidget[]) => void
  selectChatOption: (botId: string, messageId: string, widgetId: string, selectedText: string, optionIndex: number) => Promise<void>
  cancelGeneration: (botId: string) => Promise<void>
  switchMuseSession: (botId: string, sessionId: string) => Promise<void>
  startNewMuseSession: (botId: string) => Promise<void>
  switchHermesSession: (botId: string, sessionId: string) => Promise<void>
  startNewHermesSession: (botId: string) => Promise<void>
  switchAntigravitySession: (botId: string, sessionId: string) => Promise<void>
  startNewAntigravitySession: (botId: string) => void
  /** Hark: refresh one previously-opened background page without selecting it. */
  refreshHarkPage: (botId: string) => Promise<{ ok: boolean; added: number; error?: string }>
  /** Hark: publish the background-refresh health shown next to the bot row. */
  setHarkPageSync: (botId: string, patch: Partial<HarkPageSyncState>) => void
  /** Hark: load one project/main conversation and enter its chat. */
  openHarkConversation: (
    botId: string,
    conversationId: string,
    title: string,
    kind?: 'main' | 'project'
  ) => Promise<void>
  /** Hark: prepend the next older page of the active conversation. Returns how many bubbles were added. */
  loadOlderMessages: (botId: string) => Promise<number>
  /** Hark: leave the active chat and show the project list. */
  showHarkProjects: (botId: string) => void
  /** Hark: refresh conversations + statuses and mirror them into the mobile snapshot. */
  refreshHarkProjects: (botId: string) => Promise<void>
  /** Hark: delete a project conversation in the cloud and remove it locally. */
  deleteHarkConversation: (botId: string, conversationId: string) => Promise<void>
  /** Hark: cache the project list/statuses for mobile sync. */
  setHarkProjectData: (botId: string, projects: HarkProjectSummary[], statuses: Record<string, string>) => void
  /** Hark: remember when a project was last observed as finished. */
  markHarkProjectCompleted: (botId: string, projectId: string, at?: number) => void
  /** Hark: restore the last active conversation on launch (default true). */
  setHarkResumeLastConversation: (enabled: boolean) => void
  setWaitingGroupExpanded: (expanded: boolean) => void

  // Bot details
  updateNotes: (botId: string, notes: string) => void
  addMemory: (botId: string, text: string) => void
  removeMemory: (botId: string, memoryId: string) => void

  // Accounts
  removeAccountFromBot: (botId: string, accountId: string) => void
  setActiveAccount: (botId: string, accountId: string) => void
  setSelectedAgent: (botId: string, agentId: string) => void
  renameAccount: (accountId: string, displayName: string) => void
  /** Sign out: clear persist partition + mark offline. */
  signOutAccount: (accountId: string) => Promise<void>
  /** Remove from bot and wipe the partition (full delete). */
  removeAndClearAccount: (botId: string, accountId: string) => Promise<void>
  setAccountStatus: (accountId: string, status: ConnectionStatus, detail?: string) => void
  connectAccount: (accountId: string) => Promise<void>
  /** Muse: open same-partition login BrowserWindow. */
  openMuseLogin: (accountId: string) => Promise<void>
  /** Grok: open PKCE login (embedded window by default, or OS browser when `openInBrowser` is true). */
  openGrokLogin: (accountId: string, openInBrowser?: boolean) => Promise<void>
  /** Sync all Agents under a Grok account so each Agent appears as its own Bot in the left sidebar. */
  syncGrokAccountBots: (
    accountId: string,
    opts?: { includeDismissed?: boolean; selectFirst?: boolean; preferredGroupId?: string }
  ) => Promise<number>
  /** Hark: open Hark login window (Google / Apple / Email OTP). */
  openHarkLogin: (accountId: string) => Promise<void>
  /** Dot: open ChatGPT Dot login window (chatgpt.com/dots). */
  openDotLogin: (accountId: string) => Promise<void>
  /** Antigravity: open Google Antigravity login window (antigravity.google.com). */
  openAntigravityLogin: (accountId: string) => Promise<void>
  /** Inject Grok accessToken (or mark main-captured PKCE session active) in adapter. */
  setGrokAccessToken: (
    accountId: string,
    accessToken?: string,
    accountSlot?: string,
    machineId?: string,
    refreshToken?: string
  ) => Promise<void>
  disconnectAccount: (accountId: string) => Promise<void>
  /** Wipe all stored credentials, tokens, cookies, and proxy pool across all platforms. */
  clearAllCredentials: () => Promise<void>
  /** Wipe all credentials and reset workspace (bots, accounts, messages, groups) to factory defaults. */
  resetWorkspace: () => Promise<void>
}


function uniqueGroupName(groups: BotGroup[], base = 'New section'): string {
  const taken = new Set(groups.map((g) => g.name.toLowerCase()))
  if (!taken.has(base.toLowerCase())) return base
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
}

const seed = createSeed()

export const SIDEBAR_MIN = 240
export const SIDEBAR_MAX = 400
export const SIDEBAR_DEFAULT = 280

/** Turn form drafts into account ids, creating BotAccounts for new ones. */
function materializeAccounts(
  platformId: PlatformId,
  drafts: AccountDraft[],
  existing: Record<string, BotAccount>
): { ids: string[]; created: Record<string, BotAccount> } {
  const ids: string[] = []
  const created: Record<string, BotAccount> = {}
  for (const draft of drafts) {
    const displayName = draft.displayName.trim() || draft.handle.trim()
    // Keep drafts that already have a partition account id even if the name is empty.
    if (!displayName && !draft.accountId) continue
    if (draft.accountId && existing[draft.accountId]) {
      if (!ids.includes(draft.accountId)) ids.push(draft.accountId)
      continue
    }
    const id = draft.accountId ?? createId('acc')
    created[id] = {
      id,
      platformId,
      displayName: displayName || getPlatform(platformId).name,
      handle: draft.handle.trim(),
      status: 'offline',
      ...(draft.importKey ? { importKey: draft.importKey } : {})
    }
    ids.push(id)
  }
  return { ids, created }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.'
}

function prevMediaMerge(
  prev: import('@/types').ChatMediaPart[] | undefined,
  incoming: import('@/types').ChatMediaPart[] | undefined
): import('@/types').ChatMediaPart[] | undefined {
  if (!incoming?.length) return prev
  if (!prev?.length) return incoming
  const out = [...prev]
  const byPath = new Map<string, number>()
  for (let i = 0; i < out.length; i += 1) {
    byPath.set(out[i]!.path, i)
  }
  let changed = false
  for (const part of incoming) {
    const idx = byPath.get(part.path)
    if (idx === undefined) {
      byPath.set(part.path, out.length)
      out.push(part)
      changed = true
    } else {
      const cur = out[idx]!
      const nextKind = cur.kind === 'image' || part.kind === 'image' ? 'image' : cur.kind
      const nextName = cur.name || part.name
      const nextMime = cur.mimeType || part.mimeType
      const nextImgId = cur.imageId || part.imageId
      if (
        nextKind !== cur.kind ||
        nextName !== cur.name ||
        nextMime !== cur.mimeType ||
        nextImgId !== cur.imageId
      ) {
        out[idx] = {
          ...cur,
          kind: nextKind,
          name: nextName,
          mimeType: nextMime,
          imageId: nextImgId
        }
        changed = true
      }
    }
  }
  return changed ? out : prev
}

function normalizeDotMsgId(rawId: string, role: 'user' | 'bot'): string {
  const clean = rawId.replace(/^(dot_u_|dot_)+/, '')
  return role === 'user' ? `dot_u_${clean}` : `dot_${clean}`
}

function isOmittedPlaceholderText(text: string): boolean {
  return text.startsWith('[消息内容较大') || text.startsWith('[Message body omitted')
}

type HarkSnapshotRow = {
  id: string
  role: string
  content?: string | null
  thought?: string | null
  narration?: string | null
  lastNarration?: string | null
  createdAt?: string | number | null
  toolCalls?: Array<{
    dispatchId: string
    name: string
    status: string
    url?: string
    result?: string
    command?: string
    detail?: string
    handle?: string
    isChildAgent?: boolean
    work?: HarkActiveWork
    steps?: string[]
    stepAt?: number
  }>
  actions?: Array<{ kind: string; connector?: string; label: string }>
  media?: ChatMessage['media']
  richWidgets?: ChatMessage['richWidgets']
}

/** Map Hark sync-snapshot rows onto BotArk chat bubbles (shared by hydration paths). */
function harkRowsToMessages(
  accountId: string,
  botId: string,
  rows: HarkSnapshotRow[],
  sessionId?: string
): ChatMessage[] {
  return rows
    .filter(
      (m) =>
        (m.content && m.content.trim()) ||
        (m.actions && m.actions.length > 0) ||
        (m.media && m.media.length > 0) ||
        (m.richWidgets && m.richWidgets.length > 0) ||
        (m.toolCalls && m.toolCalls.length > 0)
    )
    .map((m) => {
      const isUser = /^user$/i.test(m.role)
      const ts =
        typeof m.createdAt === 'number'
          ? m.createdAt
          : typeof m.createdAt === 'string'
            ? Date.parse(m.createdAt) || Date.now()
            : Date.now()
      const combinedRich: NonNullable<ChatMessage['richWidgets']> = [...(m.richWidgets ?? [])]
      if (m.actions && m.actions.length > 0) {
        combinedRich.push({
          kind: 'text_with_button',
          widgetId: `hark_act_${m.id}`,
          text: '',
          buttons: m.actions.map((a) => ({
            label: a.label || `Connect ${a.connector ?? ''}`,
            actionText: a.connector ? `Connect ${a.connector}` : a.label
          }))
        })
      }
      const richWidgets = combinedRich.length > 0 ? combinedRich : undefined
      const messageNarration = m.narration?.trim() || m.lastNarration?.trim()
      const tools: ChatMessage['tools'] =
        m.toolCalls && m.toolCalls.length > 0
          ? m.toolCalls.map((tc) =>
              harkToolView(tc, { narration: m.narration, lastNarration: m.lastNarration, toolCount: m.toolCalls!.length })
            )
          : messageNarration || m.thought
            ? [
                {
                  id: `hark_thought_${m.id}`,
                  name: messageNarration ? 'Agent Activity' : 'Thinking',
                  status: 'completed' as const,
                  summary: (messageNarration || m.thought || '').slice(0, 140)
                }
              ]
            : undefined
      return {
        id: isUser ? `hark_u_${m.id}` : `hark_${m.id}`,
        botId,
        accountId,
        role: isUser ? ('user' as const) : ('bot' as const),
        text: m.content?.trim() || '',
        createdAt: ts,
        ...(sessionId ? { sessionId } : {}),
        delivery: isUser ? ('sent' as const) : undefined,
        richWidgets,
        tools,
        ...(m.media && m.media.length > 0 ? { media: m.media } : {})
      }
    })
}

function mergeHydratedMessages(existing: ChatMessage[], hydrated: ChatMessage[]): ChatMessage[] {
  if (hydrated.length === 0) return existing
  const targetAgentId = hydrated.find((m) => m.agentId)?.agentId
  const normalizedExisting = existing
    .filter((m) => !targetAgentId || !m.agentId || m.agentId === targetAgentId)
    .map((m) =>
      m.id.startsWith('dot_dot_') ? { ...m, id: m.id.replace(/^dot_dot_/, 'dot_') } : m
    )
  const hydratedById = new Map(hydrated.map((m) => [m.id, m]))
  const existingById = new Map(normalizedExisting.map((m) => [m.id, m]))
  const mergedHydrated = hydrated.map((h) => {
    const local = existingById.get(h.id)
    if (!local) return h
    const media = prevMediaMerge(local.media, h.media)
    if (media === h.media) return h
    return { ...h, media }
  })
  const keptLocal: ChatMessage[] = []
  const earliestHydratedTs = hydrated[0]?.createdAt ?? 0

  for (const localMsg of normalizedExisting) {
    if (hydratedById.has(localMsg.id)) continue
    // If this was a local user message (`msg_...`) that now exists in `hydrated` from the server, skip the duplicate
    if (
      localMsg.role === 'user' &&
      localMsg.id.startsWith('msg_') &&
      (localMsg.delivery === 'sent' || localMsg.delivery === 'no-reply' || localMsg.delivery === 'accepted') &&
      hydrated.some(
        (h) =>
          h.role === 'user' &&
          h.text.trim() === localMsg.text.trim() &&
          Math.abs(h.createdAt - localMsg.createdAt) < 120_000
      )
    ) {
      continue
    }
    // Keep older history before the hydrated window, or in-flight/failed local messages, or newer real-time messages
    if (
      localMsg.delivery === 'sending' ||
      localMsg.delivery === 'accepted' ||
      localMsg.delivery === 'failed' ||
      localMsg.createdAt < earliestHydratedTs - 1000 ||
      localMsg.createdAt > (hydrated[hydrated.length - 1]?.createdAt ?? 0) + 1000
    ) {
      keptLocal.push(localMsg)
    }
  }

  const combined = [...keptLocal, ...mergedHydrated]
  combined.sort((a, b) => a.createdAt - b.createdAt)
  const seen = new Set<string>()
  return combined.filter((m) => {
    if (seen.has(m.id)) return false
    seen.add(m.id)
    return true
  })
}

/** Pool bookkeeping lists: Muse, Grok & Dot accounts can receive pool assignments; Hark accounts keep their slot. */
export function poolAccountIds(accounts: Record<string, { id: string; platformId: string }>): {
  museIds: string[]
  grokIds: string[]
  dotIds: string[]
  harkIds: string[]
  assignableIds: string[]
} {
  const all = Object.values(accounts)
  const museIds = all.filter((a) => a.platformId === 'meta-muse').map((a) => a.id)
  const grokIds = all.filter((a) => a.platformId === 'grok').map((a) => a.id)
  const dotIds = all.filter((a) => a.platformId === 'dot').map((a) => a.id)
  const harkIds = all.filter((a) => a.platformId === 'hark').map((a) => a.id)
  return {
    museIds,
    grokIds,
    dotIds,
    harkIds,
    assignableIds: [...museIds, ...grokIds, ...dotIds]
  }
}

export const useBotStore = create<BotHubState>()(
  persist((set, get) => {
  const updateMessage = (botId: string, messageId: string, patch: Partial<ChatMessage>) =>
    set((state) => ({
      messages: {
        ...state.messages,
        [botId]: (state.messages[botId] ?? []).map((m) => (m.id === messageId ? { ...m, ...patch } : m))
      }
    }))

  const patchBot = (botId: string, patch: (bot: Bot) => Partial<Bot>) =>
    set((state) => ({ bots: state.bots.map((b) => (b.id === botId ? { ...b, ...patch(b) } : b)) }))

  const patchAccount = (accountId: string, patch: Partial<BotAccount>) =>
    set((state) => {
      const account = state.accounts[accountId]
      if (!account) return state
      // Status polls repeat the same values; a new map would re-render every account subscriber
      const keys = Object.keys(patch) as Array<keyof BotAccount>
      if (keys.every((key) => Object.is(account[key], patch[key]))) return state
      return { accounts: { ...state.accounts, [accountId]: { ...account, ...patch } } }
    })

  const inFlight = createInFlightSet()

  /** Hand a stored user message to the bot's platform adapter. */
  const deliver = async (botId: string, messageId: string) => {
    if (!inFlight.enter(messageId)) return
    try {
      await deliverOnce(botId, messageId)
    } finally {
      inFlight.leave(messageId)
    }
  }

  const deliverOnce = async (botId: string, messageId: string) => {
    const state = get()
    const bot = state.bots.find((b) => b.id === botId)
    const message = state.messages[botId]?.find((m) => m.id === messageId)
    if (!bot || !message) return

    const adapter = adapterRegistry.get(bot.platformId)
    if (!adapter) {
      updateMessage(botId, messageId, { delivery: 'failed', error: 'This platform is not available yet.' })
      return
    }

    const applyReceipt = (receipt: import('@adapters/types').SendReceipt) => {
      const sameThread = !message.sessionId || message.sessionId === bot.activeSessionId
      if (receipt.sessionId && receipt.sessionId !== bot.activeSessionId && sameThread) {
        patchBot(botId, () => ({ activeSessionId: receipt.sessionId }))
      }
      updateMessage(
        botId,
        messageId,
        receipt.noReply ? { delivery: 'no-reply', error: NO_REPLY_TEXT } : { delivery: 'sent', error: undefined }
      )
    }

    let accepted = false
    const onAccepted = () => {
      if (accepted) return
      accepted = true
      const current = get().messages[botId]?.find((m) => m.id === messageId)
      if (current?.delivery === 'sending') updateMessage(botId, messageId, { delivery: 'accepted', error: undefined })
    }

    try {
      const receipt = await withTimeout(
        adapter.sendMessage({
          conversationId: botId,
          accountId: message.accountId,
          sessionId: message.sessionId ?? bot.activeSessionId,
          sessionKind: message.sessionKind ?? bot.activeSessionKind,
          text: message.text,
          attachments: message.attachments,
          replyToId: message.replyToId,
          replyQuote: message.replyQuote,
          onAccepted
        }),
        SEND_HARD_TIMEOUT_MS,
        // The adapter answered after we gave up: show what really happened.
        (late) => {
          if (late.ok) applyReceipt(late.value)
        }
      )
      applyReceipt(receipt)
    } catch (error) {
      if (error instanceof AdapterError && error.code === 'no-reply') {
        updateMessage(botId, messageId, deliveryAfterError(accepted, 'no-reply', error.message || NO_REPLY_TEXT))
      } else if (error instanceof SendTimeoutError) {
        updateMessage(botId, messageId, deliveryAfterError(accepted, 'timeout', error.message))
        get().setTyping(botId, false)
      } else {
        updateMessage(botId, messageId, deliveryAfterError(accepted, 'other', errorMessage(error)))
      }
    }
  }

  return {
    ...seed,
    typing: {},
    activity: {},
    messageHistory: {},
    harkPageSync: {},
    harkSeenAt: {},
    selectedBotId: seed.bots[0]?.id ?? null,
    collapsedGroups: {},
    infoPanelOpen: true,
    sidebarCollapsed: false,
    sidebarWidth: SIDEBAR_DEFAULT,
    remoteLock: loadRemoteLock(),
    addBotOpen: false,
    addBotInitialPlatform: null,
    addBotKey: 0,
    onboardingOpen: false,
    paletteOpen: false,
    paletteQuery: '',
    paletteKey: 0,
    webSessionOpen: false,
    settingsOpen: false,
    quotaStatsOpen: false,
    roomsOpen: false,
    selectedRoomId: null,
    settingsTab: 'overview',
    activeDocument: null,
    replyingTo: {},
    drafts: {},
    dismissedGrokAgents: {},
    harkResumeLastConversation: true,
    waitingGroupExpanded: false,

    setActiveDocument: (doc) => set({ activeDocument: doc }),

    setReplyTarget: (botId, target) =>
      set((state) => {
        if (!target) {
          if (!state.replyingTo[botId]) return state
          const { [botId]: _removed, ...rest } = state.replyingTo
          return { replyingTo: rest }
        }
        return { replyingTo: { ...state.replyingTo, [botId]: target } }
      }),

    setDraft: (key, text) =>
      set((state) => (state.drafts[key] === text ? state : { drafts: { ...state.drafts, [key]: text } })),

    clearDraft: (key) =>
      set((state) => {
        if (!(key in state.drafts)) return state
        const { [key]: _removed, ...drafts } = state.drafts
        return { drafts }
      }),

    deleteMessages: (botId, messageIds) =>
      set((state) => {
        const list = state.messages[botId]
        if (!list || messageIds.length === 0) return state
        const drop = new Set(messageIds)
        const nextList = list.filter((m) => !drop.has(m.id))
        if (nextList.length === list.length) return state
        return { messages: { ...state.messages, [botId]: nextList } }
      }),

    selectBot: (botId) => {
      const before = get()
      const targetBot = before.bots.find((b) => b.id === botId)
      set((state) => {
        let nextAccounts = state.accounts
        if (targetBot) {
          for (const accId of targetBot.accountIds) {
            const acc = nextAccounts[accId]
            if (acc && (acc.unread ?? 0) > 0) {
              nextAccounts = {
                ...nextAccounts,
                [accId]: { ...acc, unread: 0 }
              }
            }
          }
        }
        return {
          selectedBotId: botId,
          roomsOpen: false,
          selectedRoomId: null,
          settingsOpen: false,
          quotaStatsOpen: false,
          activeDocument:
            state.activeDocument && targetBot?.accountIds.includes(state.activeDocument.accountId)
              ? state.activeDocument
              : null,
          accounts: nextAccounts,
          harkSeenAt: {
            ...state.harkSeenAt,
            ...(state.selectedBotId ? { [state.selectedBotId]: Date.now() } : {}),
            [botId]: Date.now()
          },
          bots: state.bots.map((b) => (b.id === botId && b.unread > 0 ? { ...b, unread: 0 } : b))
        }
      })
      const harkRpc = electronBridge()?.hark?.rpc
      if (targetBot?.platformId === 'hark') {
        const accountId = targetBot.activeAccountId ?? targetBot.accountIds[0]
        if (accountId) {
          // Re-hydrate the selected Hark bot only (connect is cheap now that
          // HarkAdapter no longer fetches every account's main conversation).
          void get().connectAccount(accountId)
          if (harkRpc) {
            // Opening an account puts it in the 10-slot live pool. The previous
            // account is deliberately NOT downgraded or unwatched here: it stays
            // live until its task completes and a newer account needs the slot.
            void harkRpc({
              accountId,
              op: 'watchStatus',
              hot: true,
              refreshTitles: true
            }).catch(() => undefined)
          }
        }
      }
    },

    toggleGroup: (groupId) =>
      set((state) => ({
        collapsedGroups: { ...state.collapsedGroups, [groupId]: !state.collapsedGroups[groupId] }
      })),

    addGroup: (name) => {
      const id = createId('grp')
      set((state) => {
        const requested = name?.trim()
        const finalName = requested
          ? (
              state.groups.some((g) => g.name.toLowerCase() === requested.toLowerCase())
                ? uniqueGroupName(state.groups, requested)
                : requested
            )
          : uniqueGroupName(state.groups)
        return {
          groups: [...state.groups, { id, name: finalName }],
          collapsedGroups: { ...state.collapsedGroups, [id]: false }
        }
      })
      return id
    },

    renameGroup: (groupId, name) => {
      const next = name.trim()
      if (!next) return
      set((state) => ({
        groups: state.groups.map((g) => (g.id === groupId ? { ...g, name: next } : g))
      }))
    },

    removeGroup: (groupId) =>
      set((state) => {
        if (state.groups.length <= 1) return state
        if (!state.groups.some((g) => g.id === groupId)) return state
        const gone = state.groups.find((g) => g.id === groupId)
        // Bots go to the parent section when there is one, else to another section.
        const parent = gone?.parentId ? state.groups.find((g) => g.id === gone.parentId) : undefined
        const fallback = parent ?? state.groups.find((g) => g.id !== groupId)
        if (!fallback) return state
        const { [groupId]: _collapsed, ...collapsedGroups } = state.collapsedGroups
        return {
          // Child sections move up to the deleted section's parent.
          groups: removeAndReparent(state.groups, groupId),
          bots: state.bots.map((b) => (b.groupId === groupId ? { ...b, groupId: fallback.id } : b)),
          collapsedGroups
        }
      }),

    moveGroup: (groupId, toIndex) =>
      set((state) => {
        const groups = moveById(state.groups, groupId, toIndex)
        return groups === state.groups ? state : { groups }
      }),

    setGroupParent: (groupId, parentId) =>
      set((state) => {
        const groups = setParent(state.groups, groupId, parentId)
        if (groups === state.groups) return state
        return parentId
          ? { groups, collapsedGroups: { ...state.collapsedGroups, [parentId]: false } }
          : { groups }
      }),

    moveGroupAmongSiblings: (groupId, delta) =>
      set((state) => {
        const groups = moveAmongSiblings(state.groups, groupId, delta)
        return groups === state.groups ? state : { groups }
      }),

    placeGroupBeside: (groupId, targetId, after) =>
      set((state) => {
        const groups = placeBeside(state.groups, groupId, targetId, after)
        return groups === state.groups ? state : { groups }
      }),

    moveBotToGroup: (botId, groupId) =>
      set((state) => {
        if (!state.groups.some((g) => g.id === groupId)) return state
        return {
          bots: state.bots.map((b) => (b.id === botId ? { ...b, groupId } : b)),
          collapsedGroups: { ...state.collapsedGroups, [groupId]: false }
        }
      }),

    togglePinBot: (botId) =>
      set((state) => ({ bots: state.bots.map((b) => (b.id === botId ? { ...b, pinned: !b.pinned } : b)) })),

    toggleBotLocalLock: (botId) =>
      set((state) => {
        const bot = state.bots.find((b) => b.id === botId)
        const accountId = bot?.activeAccountId || bot?.accountIds?.[0]
        if (!bot || !accountId) return state
        const locked = state.remoteLock.accountIds.includes(accountId)
        const accountIds = locked
          ? state.remoteLock.accountIds.filter((id) => id !== accountId)
          : [...state.remoteLock.accountIds, accountId]
        const remoteLock: RemoteLockState = { ...state.remoteLock, accountIds }
        saveRemoteLock(remoteLock)
        return { remoteLock }
      }),

    toggleGroupLocalLock: (groupId) =>
      set((state) => {
        if (!state.groups.some((g) => g.id === groupId)) return state
        const locked = state.remoteLock.groupIds.includes(groupId)
        const groupIds = locked
          ? state.remoteLock.groupIds.filter((id) => id !== groupId)
          : [...state.remoteLock.groupIds, groupId]
        const remoteLock: RemoteLockState = { ...state.remoteLock, groupIds }
        saveRemoteLock(remoteLock)
        return { remoteLock }
      }),

    reorderBot: (botId, groupId, beforeId) =>
      set((state) => {
        if (botId === beforeId) return state
        const bot = state.bots.find((b) => b.id === botId)
        if (!bot || !state.groups.some((g) => g.id === groupId)) return state
        const rest = state.bots.filter((b) => b.id !== botId)
        const moved = { ...bot, groupId }
        let at = beforeId ? rest.findIndex((b) => b.id === beforeId) : -1
        if (at < 0) {
          const lastInGroup = rest.map((b) => b.groupId).lastIndexOf(groupId)
          at = lastInGroup < 0 ? rest.length : lastInGroup + 1
        }
        rest.splice(at, 0, moved)
        return { bots: rest }
      }),

    toggleInfoPanel: () => set((state) => ({ infoPanelOpen: !state.infoPanelOpen })),

    toggleSidebarCollapsed: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),

    setSidebarWidth: (width) =>
      set({ sidebarWidth: Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width))) }),

    setAddBotOpen: (open, initialPlatform = null) =>
      set((state) =>
        open
          ? {
              addBotOpen: true,
              addBotInitialPlatform: initialPlatform,
              addBotKey: state.addBotKey + 1,
              onboardingOpen: false
            }
          : { addBotOpen: false, addBotInitialPlatform: null }
      ),

    setOnboardingOpen: (open) => set({ onboardingOpen: open }),

    toggleWebSession: () => set((state) => ({ webSessionOpen: !state.webSessionOpen })),

    setQuotaStatsOpen: (open) =>
      set({
        quotaStatsOpen: open,
        ...(open ? { settingsOpen: false, infoPanelOpen: false } : {})
      }),
    setRoomsOpen: (open, roomId) =>
      set((state) => ({
        roomsOpen: open,
        selectedRoomId: roomId === undefined ? state.selectedRoomId : roomId,
        ...(open ? { settingsOpen: false, quotaStatsOpen: false, infoPanelOpen: true } : {})
      })),
    selectRoom: (roomId) =>
      set({
        roomsOpen: true,
        selectedRoomId: roomId,
        settingsOpen: false,
        quotaStatsOpen: false,
        infoPanelOpen: true
      }),
    setSettingsOpen: (open, tab) =>
      set((state) => ({
        settingsOpen: open,
        ...(open ? { quotaStatsOpen: false } : {}),
        settingsTab: tab ?? state.settingsTab
      })),

    openPalette: (query = '') =>
      set((state) => ({ paletteOpen: true, paletteQuery: query, paletteKey: state.paletteKey + 1 })),

    closePalette: () => set({ paletteOpen: false }),

    selectAdjacentBot: (offset) => {
      const state = get()
      const ordered = state.groups.flatMap((g) => state.bots.filter((b) => b.groupId === g.id))
      if (ordered.length === 0) return
      const index = ordered.findIndex((b) => b.id === state.selectedBotId)
      const next = ordered[(index + offset + ordered.length) % ordered.length]
      if (next) get().selectBot(next.id)
    },

    addBot: (input) => {
      const state = get()
      const { ids, created } = materializeAccounts(input.platformId, input.accounts, state.accounts)
      if (ids.length === 0) throw new Error('A bot needs at least one account.')

      let groups = state.groups
      let groupId: string
      const choice = input.group
      if (choice?.kind === 'existing' && groups.some((g) => g.id === choice.groupId)) {
        groupId = choice.groupId
      } else if (choice?.kind === 'new' && choice.name.trim()) {
        const name = choice.name.trim()
        const match = groups.find((g) => g.name.toLowerCase() === name.toLowerCase())
        groupId = match?.id ?? createId('grp')
        if (!match) groups = [...groups, { id: groupId, name }]
      } else {
        const selectedGroup = state.bots.find((b) => b.id === state.selectedBotId)?.groupId
        groupId = selectedGroup ?? groups[0]?.id ?? createId('grp')
        if (!groups.some((g) => g.id === groupId)) groups = [...groups, { id: groupId, name: 'Workspace' }]
      }

      const bot: Bot = {
        id: input.id ?? createId('bot'),
        name: input.name.trim() || getPlatform(input.platformId).name,
        emoji: input.emoji ?? '🤖',
        avatar: input.avatar,
        ...(input.avatarShape ? { avatarShape: input.avatarShape } : {}),
        ...(input.avatarColor ? { avatarColor: input.avatarColor } : {}),
        ...(input.selectedAgentId ? { selectedAgentId: input.selectedAgentId } : {}),
        description: input.description?.trim() ?? '',
        platformId: input.platformId,
        groupId,
        accountIds: ids,
        activeAccountId: ids[0]!,
        memory: [],
        notes: input.notes?.trim() ?? '',
        createdAt: Date.now(),
        unread: 0
      }

      set((s) => ({
        groups,
        bots: [...s.bots, bot],
        accounts: { ...s.accounts, ...created },
        messages: { ...s.messages, [bot.id]: [] },
        selectedBotId: input.background ? s.selectedBotId ?? bot.id : bot.id,
        collapsedGroups: { ...s.collapsedGroups, [groupId]: false },
        addBotOpen: input.background ? s.addBotOpen : false
      }))

      const accounts = get().accounts
      const bridge = electronBridge()
      if (input.platformId === 'meta-muse' && bridge?.muse?.assignProxyPool) {
        // Hark accounts share the pool: keep their slots, but only Muse gets new ones.
        const { museIds, harkIds } = poolAccountIds(accounts)
        void bridge.muse.assignProxyPool(museIds, harkIds).catch(() => undefined)
      }
      if (!input.skipConnect) for (const id of ids) if (accounts[id]?.status === 'offline') void get().connectAccount(id)
      return bot.id
    },

    addAccountsToBot: (botId, drafts) => {
      const state = get()
      const bot = state.bots.find((b) => b.id === botId)
      if (!bot) return
      const { ids, created } = materializeAccounts(bot.platformId, drafts, state.accounts)
      const newIds = ids.filter((id) => !bot.accountIds.includes(id))
      if (newIds.length === 0) return

      set((s) => ({
        accounts: { ...s.accounts, ...created },
        bots: s.bots.map((b) => (b.id === botId ? { ...b, accountIds: [...b.accountIds, ...newIds] } : b))
      }))

      const accounts = get().accounts
      const bridge = electronBridge()
      if (bot.platformId === 'meta-muse' && bridge?.muse?.assignProxyPool) {
        // Hark accounts share the pool: keep their slots, but only Muse gets new ones.
        const { museIds, harkIds } = poolAccountIds(accounts)
        void bridge.muse.assignProxyPool(museIds, harkIds).catch(() => undefined)
      }
      for (const id of newIds) if (accounts[id]?.status === 'offline') void get().connectAccount(id)
    },

    renameBot: (botId, name) => {
      const trimmed = name.trim()
      if (trimmed) patchBot(botId, () => ({ name: trimmed }))
    },

    setBotAvatar: (botId, avatar) => patchBot(botId, () => ({ avatar })),

    setBotCharacter: (botId, character) =>
      patchBot(botId, (b) => ({
        avatarShape: character.shape ?? b.avatarShape,
        avatarColor: character.color ?? b.avatarColor
      })),

    removeBot: async (botId) => {
      const state = get()
      const bot = state.bots.find((b) => b.id === botId)
      if (!bot) return
      const orphaned = bot.accountIds.filter((id) => !state.bots.some((b) => b.id !== botId && b.accountIds.includes(id)))
      const ordered = state.groups.flatMap((g) => state.bots.filter((b) => b.groupId === g.id))
      const index = ordered.findIndex((b) => b.id === botId)
      const neighbour = ordered[index + 1] ?? ordered[index - 1]
      set((s) => {
        const { [botId]: _messages, ...messages } = s.messages
        const { [botId]: _typing, ...typing } = s.typing
        let dismissedGrokAgents = s.dismissedGrokAgents
        if (
          bot.platformId === 'grok' &&
          bot.selectedAgentId &&
          bot.activeAccountId &&
          !orphaned.includes(bot.activeAccountId)
        ) {
          const prev = s.dismissedGrokAgents[bot.activeAccountId] ?? []
          if (!prev.includes(bot.selectedAgentId)) {
            dismissedGrokAgents = {
              ...s.dismissedGrokAgents,
              [bot.activeAccountId]: [...prev, bot.selectedAgentId]
            }
          }
        }
        return {
          bots: s.bots.filter((b) => b.id !== botId),
          messages,
          typing,
          dismissedGrokAgents,
          selectedBotId: s.selectedBotId === botId ? (neighbour?.id ?? null) : s.selectedBotId
        }
      })
      for (const accountId of orphaned) {
        await get().signOutAccount(accountId)
        set((s) => {
          const { [accountId]: _removed, ...accounts } = s.accounts
          return { accounts }
        })
      }
    },

    sendMessage: async (botId, text, attachments) => {
      // Android shell: the native viewmodel owns message delivery and pushes
      // the resulting snapshot back through androidBridge; adding an optimistic
      // bubble here would duplicate the user message.
      const native = androidBridge()
      if (native && !attachments?.length) {
        native.command('send', JSON.stringify({ botId, text: text.trim() }))
        return
      }
      const stateBefore = get()
      const bot = stateBefore.bots.find((b) => b.id === botId)
      const trimmed = text.trim()
      if (!bot || (!trimmed && !attachments?.length)) return
      const replyTarget = stateBefore.replyingTo[botId]

      const message: ChatMessage = {
        id: createId('msg'),
        botId,
        accountId: bot.activeAccountId,
        ...(bot.selectedAgentId ? { agentId: bot.selectedAgentId } : {}),
        role: 'user',
        text: trimmed,
        createdAt: Date.now(),
        sessionId: bot.activeSessionId,
        sessionKind: bot.activeSessionKind,
        delivery: 'sending',
        ...(replyTarget
          ? { replyToId: replyTarget.entryId, replyQuote: replyTarget.quote }
          : {}),
        attachments: attachments?.length ? attachments : undefined
      }
      set((state) => {
        const { [botId]: _clearedReply, ...restReplies } = state.replyingTo
        return {
          replyingTo: restReplies,
          messages: { ...state.messages, [botId]: [...(state.messages[botId] ?? []), message] }
        }
      })
      // 这条会话若由 Agent 经 API 驱动, 记下用户也在界面里发过 (标记显示两者都有)
      markSessionUiSent(bot.activeAccountId, bot.activeSessionId)
      await deliver(botId, message.id)
    },

    retryMessage: async (botId, messageId) => {
      const message = get().messages[botId]?.find((m) => m.id === messageId)
      // Retrying would silently drop the files (or send an empty message).
      if (message && hasLostAttachments(message)) {
        // Keep "delivered" messages delivered: looking unsent invites a duplicate.
        updateMessage(botId, messageId, {
          delivery: message.delivery === 'no-reply' ? 'no-reply' : 'failed',
          error: ATTACHMENTS_LOST_TEXT
        })
        return
      }
      updateMessage(botId, messageId, { delivery: 'sending', error: undefined })
      await deliver(botId, messageId)
    },

    receiveMessage: (incoming) =>
      set((state) => {
        if (incoming.conversationId.startsWith('room-turn-')) return state
        const botId = state.bots.some((b) => b.id === incoming.conversationId)
          ? incoming.conversationId
          : state.bots.find((b) => b.accountIds.includes(incoming.accountId))?.id
        if (!botId) return state
        const targetBot = state.bots.find((b) => b.id === botId)
        // A reply for a project the user already left must not leak into the
        // currently visible project chat. Re-opening the old project reloads
        // its snapshot, including this reply.
        if (incoming.sessionId && targetBot?.activeSessionId && targetBot.activeSessionId !== incoming.sessionId) {
          return state
        }
        const list = state.messages[botId] ?? []
        const existingIdx = list.findIndex((m) => m.id === incoming.id)
        const prevText = existingIdx >= 0 ? list[existingIdx]!.text : ''
        const incomingText = incoming.text
        const mergedText =
          existingIdx < 0
            ? incomingText
            : !incomingText
              ? prevText
              : isOmittedPlaceholderText(prevText) && !isOmittedPlaceholderText(incomingText)
                ? incomingText
                : incomingText.length < prevText.length
                  ? prevText
                  : incomingText.startsWith(prevText) || prevText.length === 0
                    ? incomingText
                    : incomingText.length > prevText.length
                      ? incomingText
                      : prevText
        const prevWidgets = existingIdx >= 0 ? list[existingIdx]!.widgets : undefined
        const incomingWidgets = (incoming as { widgets?: ChatMessage['widgets'] }).widgets
        const prevTools = existingIdx >= 0 ? list[existingIdx]!.tools : undefined
        const incomingTools = (incoming as { tools?: ChatMessage['tools'] }).tools
        const prevMedia = existingIdx >= 0 ? list[existingIdx]!.media : undefined
        const incomingMedia = (incoming as { media?: ChatMessage['media'] }).media
        const prevRich = existingIdx >= 0 ? list[existingIdx]!.richWidgets : undefined
        const incomingRich = (incoming as { richWidgets?: ChatMessage['richWidgets'] }).richWidgets
        const message: ChatMessage = {
          id: incoming.id,
          botId,
          accountId: incoming.accountId,
          ...(targetBot?.selectedAgentId ? { agentId: targetBot.selectedAgentId } : {}),
          role: 'bot',
          text: mergedText,
          createdAt: existingIdx >= 0 ? list[existingIdx]!.createdAt : incoming.createdAt,
          ...(incoming.sessionId ? { sessionId: incoming.sessionId } : {}),
          widgets: incomingWidgets?.length ? incomingWidgets : prevWidgets,
          tools: incomingTools?.length ? incomingTools : prevTools,
          media: prevMediaMerge(prevMedia, incomingMedia),
          richWidgets: incomingRich?.length ? incomingRich : prevRich
        }
        const selected = state.selectedBotId === botId
        const isNew = existingIdx < 0
        const account = state.accounts[incoming.accountId]
        const accounts =
          account && isNew
            ? {
                ...state.accounts,
                [incoming.accountId]: {
                  ...account,
                  unread: selected ? 0 : (account.unread ?? 0) + 1
                }
              }
            : state.accounts
        const nextList =
          existingIdx >= 0
            ? list.map((m, i) => (i === existingIdx ? message : m))
            : clearNoReplyFlag([...list, message])
        return {
          messages: { ...state.messages, [botId]: nextList },
          accounts,
          bots:
            selected || !isNew
              ? state.bots
              : state.bots.map((b) => (b.id === botId ? { ...b, unread: b.unread + 1 } : b))
        }
      }),

    applyMessageDelta: (messageId, conversationId, accountId, text, widgets, tools, media, richWidgets, sessionId) =>
      set((state) => {
        if (conversationId.startsWith('room-turn-')) return state
        const botId = state.bots.some((b) => b.id === conversationId)
          ? conversationId
          : state.bots.find((b) => b.accountIds.includes(accountId))?.id
        if (!botId) return state
        const activeBot = state.bots.find((b) => b.id === botId)
        if (sessionId && activeBot?.activeSessionId && activeBot.activeSessionId !== sessionId) {
          return state
        }
        const list = state.messages[botId] ?? []
        const existingIdx = list.findIndex((m) => m.id === messageId)
        if (existingIdx >= 0) {
          const prev = list[existingIdx]!.text
          // Reconnect/backfill can briefly send a shorter snapshot — never shrink,
          // unless replacing an omitted-body placeholder with hydrated real text.
          const next =
            !text
              ? prev
              : isOmittedPlaceholderText(prev) && !isOmittedPlaceholderText(text)
                ? text
                : text.length < prev.length
                  ? prev
                  : text.startsWith(prev) || prev.length === 0
                    ? text
                    : text.length > prev.length
                      ? text
                      : prev
          const prevMsg = list[existingIdx]!
          const nextWidgets = widgets?.length ? widgets : prevMsg.widgets
          const nextTools = tools?.length ? tools : prevMsg.tools
          const nextMedia = prevMediaMerge(prevMsg.media, media)
          const nextRich = richWidgets?.length ? richWidgets : prevMsg.richWidgets
          if (
            next === prev &&
            nextWidgets === prevMsg.widgets &&
            nextTools === prevMsg.tools &&
            nextMedia === prevMsg.media &&
            nextRich === prevMsg.richWidgets
          )
            return state
          return {
            messages: {
              ...state.messages,
              [botId]: list.map((m, i) =>
                i === existingIdx
                  ? {
                      ...m,
                      text: next,
                      widgets: nextWidgets,
                      tools: nextTools,
                      media: nextMedia,
                      richWidgets: nextRich
                    }
                  : m
              )
            }
          }
        }
        const targetBot = state.bots.find((b) => b.id === botId)
        const message: ChatMessage = {
          id: messageId,
          botId,
          accountId,
          ...(targetBot?.selectedAgentId ? { agentId: targetBot.selectedAgentId } : {}),
          role: 'bot',
          text,
          createdAt: Date.now(),
          ...(sessionId ? { sessionId } : {}),
          widgets: widgets?.length ? widgets : undefined,
          tools: tools?.length ? tools : undefined,
          media: media?.length ? media : undefined,
          richWidgets: richWidgets?.length ? richWidgets : undefined
        }
        return { messages: { ...state.messages, [botId]: clearNoReplyFlag([...list, message]) } }
      }),

    setTyping: (botIdOrAccountId, isTyping) =>
      set((state) => {
        const bot =
          state.bots.find((b) => b.id === botIdOrAccountId) ??
          state.bots.find((b) => b.activeSessionId === botIdOrAccountId) ??
          state.bots.find((b) => b.accountIds.includes(botIdOrAccountId))
        if (!bot) return state
        const botId = bot.id
        if ((state.typing[botId] === true) === isTyping) return state
        const typing = { ...state.typing }
        if (isTyping) typing[botId] = true
        else delete typing[botId]
        return { typing }
      }),

    setActivity: (accountId, activity) =>
      set((state) => {
        if (!activity || !activity.busy || activity.code === 'idle') {
          if (!(accountId in state.activity)) return state
          const { [accountId]: _removed, ...rest } = state.activity
          return { activity: rest }
        }
        const prev = state.activity[accountId]
        if (
          prev &&
          prev.code === activity.code &&
          prev.text === activity.text &&
          prev.emoji === activity.emoji &&
          prev.busy === activity.busy &&
          prev.subagents === activity.subagents
        ) {
          return state
        }
        return { activity: { ...state.activity, [accountId]: activity } }
      }),

    setMessageWidgets: (botId, messageId, widgets) =>
      set((state) => {
        const list = state.messages[botId] ?? []
        const idx = list.findIndex((m) => m.id === messageId)
        if (idx < 0) return state
        return {
          messages: {
            ...state.messages,
            [botId]: list.map((m, i) => (i === idx ? { ...m, widgets } : m))
          }
        }
      }),

    selectChatOption: async (botId, messageId, widgetId, selectedText, optionIndex) => {
      const state = get()
      const bot = state.bots.find((b) => b.id === botId)
      if (!bot) return
      const list = state.messages[botId] ?? []
      const host = list.find((m) => m.id === messageId)
      const widget = host?.widgets?.find((w) => w.widgetId === widgetId)
      if (!host || !widget) return
      const adapter = adapterRegistry.get(bot.platformId) as {
        selectOptionWidget?: (a: {
          accountId: string
          conversationId: string
          hostMessageId: string
          widget: NonNullable<ChatMessage['widgets']>[number]
          selectedText: string
          optionIndex: number
        }) => Promise<void>
      }
      const markChosen = (selected: string | undefined) =>
        set((s) => ({
          messages: {
            ...s.messages,
            [botId]: (s.messages[botId] ?? []).map((m) =>
              m.id !== messageId || !m.widgets
                ? m
                : { ...m, widgets: m.widgets.map((w) => (w.widgetId === widgetId ? { ...w, selectedText: selected } : w)) }
            )
          }
        }))
      if (!adapter?.selectOptionWidget) {
        // Platforms without a native option call (Grok, Hark, Dot): the chip
        // is just a reply, so send it as a normal message. Before, the chip
        // showed a "sent" bubble while nothing was sent at all.
        markChosen(selectedText)
        await get().sendMessage(botId, selectedText)
        return
      }
      const optId = createId('opt')
      set((s) => {
        const msgs = s.messages[botId] ?? []
        const nextMsgs = msgs.map((m) => {
          if (m.id !== messageId || !m.widgets) return m
          return {
            ...m,
            widgets: m.widgets.map((w) =>
              w.widgetId === widgetId ? { ...w, selectedText } : w
            )
          }
        })
        const userMsg: ChatMessage = {
          id: optId,
          botId,
          accountId: bot.activeAccountId,
          role: 'user',
          text: selectedText,
          createdAt: Date.now(),
          delivery: 'sending'
        }
        return { messages: { ...s.messages, [botId]: [...nextMsgs, userMsg] } }
      })
      try {
        await adapter.selectOptionWidget({
          accountId: bot.activeAccountId,
          conversationId: botId,
          hostMessageId: messageId,
          widget,
          selectedText,
          optionIndex
        })
        updateMessage(botId, optId, { delivery: 'sent', error: undefined })
      } catch (error) {
        // Unlock the chips so the user can pick again; keep the reason visible.
        markChosen(undefined)
        updateMessage(botId, optId, { delivery: 'failed', error: errorMessage(error) })
      }
    },

    cancelGeneration: async (botId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot) return
      const native = androidBridge()
      if (native) {
        native.command('stop', JSON.stringify({ botId }))
        get().setTyping(botId, false)
        get().setActivity(bot.activeAccountId, null)
        return
      }
      get().setTyping(botId, false)
      get().setActivity(bot.activeAccountId, null)
      get().setAccountStatus(bot.activeAccountId, 'online')
      const bridge = electronBridge()
      if (bot.platformId === 'meta-muse' && bridge?.muse?.cancelChat) {
        await bridge.muse.cancelChat(bot.activeAccountId, bot.activeSessionId)
      } else if (bot.platformId === 'grok' && bot.selectedAgentId && bridge?.grok?.rpc) {
        await bridge.grok
          .rpc({
            accountId: bot.activeAccountId,
            op: 'call',
            method: 'InterruptGrokBotAgentRun',
            params: {
              agent_id: bot.selectedAgentId,
              reason: 'user_interrupt',
              ...(bot.activeSessionId ? { session_id: bot.activeSessionId } : {})
            }
          })
          .catch(() => undefined)
      } else if (bot.platformId === 'hark' && bridge?.hark?.rpc) {
        await Promise.all([
          bridge.hark
            .rpc({
              accountId: bot.activeAccountId,
              op: 'call',
              method: 'POST',
              path: '/messages/pause-agent',
              body: bot.activeSessionId ? { conversationId: bot.activeSessionId } : {}
            })
            .catch(() => undefined),
          bridge.hark
            .rpc({
              accountId: bot.activeAccountId,
              op: 'call',
              method: 'POST',
              path: '/messages/stop-tool',
              body: bot.activeSessionId ? { conversationId: bot.activeSessionId } : {}
            })
            .catch(() => undefined)
        ])
      } else if (bot.platformId === 'dot' && bridge?.dot?.rpc) {
        await bridge.dot
          .rpc({
            accountId: bot.activeAccountId,
            op: 'cancelTurn'
          })
          .catch(() => undefined)
      } else if (bot.platformId === 'hermes' && bridge?.hermes?.rpc) {
        await bridge.hermes
          .rpc({
            accountId: bot.activeAccountId,
            op: 'stopRun'
          })
          .catch(() => undefined)
      } else if (bot.platformId === 'antigravity' && bridge?.antigravity?.cancelRun) {
        await bridge.antigravity.cancelRun(bot.activeAccountId).catch(() => undefined)
      }
    },

    switchMuseSession: async (botId, sessionId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'meta-muse') return
      patchBot(botId, () => ({ activeSessionId: sessionId }))
      const bridge = electronBridge()
      if (!bridge?.muse?.loadSessionHistory) return
      const rows = await bridge.muse.loadSessionHistory(bot.activeAccountId, sessionId)
      // Guard against stale async response if user switched sessions again
      const latestBot = get().bots.find((b) => b.id === botId)
      if (!latestBot || latestBot.activeSessionId !== sessionId) return
      const hydrated: ChatMessage[] = rows.map((r) => ({
        id: r.id,
        botId,
        accountId: bot.activeAccountId,
        role: r.role,
        text: r.text,
        createdAt: r.createdAt,
        delivery: r.role === 'user' ? 'sent' : undefined,
        widgets: r.widgets,
        richWidgets: r.richWidgets,
        tools: r.tools,
        media: r.media
      }))
      set((s) => ({
        messages: { ...s.messages, [botId]: hydrated }
      }))
    },

    startNewMuseSession: async (botId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'meta-muse') return
      const native = androidBridge()
      if (native) {
        native.command('newSession', JSON.stringify({ botId }))
        patchBot(botId, () => ({ activeSessionId: undefined }))
        set((s) => ({ messages: { ...s.messages, [botId]: [] } }))
        return
      }
      const bridge = electronBridge()
      let newSessionId: string | undefined
      if (bridge?.muse?.startSession) {
        try {
          const res = await bridge.muse.startSession(bot.activeAccountId)
          if (res.sessionId) newSessionId = res.sessionId
        } catch {
          /* ignore */
        }
      }
      patchBot(botId, () => ({ activeSessionId: newSessionId }))
      set((s) => ({
        messages: { ...s.messages, [botId]: [] }
      }))
    },

    switchHermesSession: async (botId, sessionId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'hermes') return
      patchBot(botId, () => ({ activeSessionId: sessionId }))
      const bridge = electronBridge()
      if (!bridge?.hermes?.rpc) return
      const res = await bridge.hermes.rpc({
        accountId: bot.activeAccountId,
        op: 'getSessionMessages',
        sessionId
      })
      if (!res.ok || !Array.isArray(res.data)) return
      const rows = res.data as Array<{
        id: string
        role: 'user' | 'assistant'
        text: string
        createdAt: number
        tools?: import('@/types').ChatToolCall[]
        media?: import('@/types').ChatMediaPart[]
      }>
      const hydrated: ChatMessage[] = rows.map((r) => ({
        id: r.id,
        botId,
        accountId: bot.activeAccountId,
        role: r.role === 'user' ? 'user' : 'bot',
        text: r.text,
        createdAt: r.createdAt,
        delivery: r.role === 'user' ? 'sent' : undefined,
        ...(r.tools?.length ? { tools: r.tools } : {}),
        ...(r.media?.length ? { media: r.media } : {})
      }))
      set((s) => ({
        messages: { ...s.messages, [botId]: hydrated }
      }))
    },

    startNewHermesSession: async (botId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'hermes') return
      const native = androidBridge()
      if (native) {
        native.command('newSession', JSON.stringify({ botId }))
        patchBot(botId, () => ({ activeSessionId: undefined }))
        set((s) => ({ messages: { ...s.messages, [botId]: [] } }))
        return
      }
      const bridge = electronBridge()
      let newSessionId: string | undefined
      if (bridge?.hermes?.rpc) {
        try {
          const res = await bridge.hermes.rpc({
            accountId: bot.activeAccountId,
            op: 'createSession',
            title: bot.name
          })
          if (res.ok && res.data && typeof res.data === 'object') {
            const id = (res.data as { id?: string }).id
            if (typeof id === 'string' && id) newSessionId = id
          }
        } catch {
          /* ignore — adapter creates session lazily on first message if unsupported */
        }
      }
      patchBot(botId, () => ({ activeSessionId: newSessionId }))
      set((s) => ({
        messages: { ...s.messages, [botId]: [] }
      }))
    },

    switchAntigravitySession: async (botId, sessionId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'antigravity') return
      patchBot(botId, () => ({ activeSessionId: sessionId }))
      const bridge = electronBridge()
      if (!bridge?.antigravity?.rpc) return
      const res = await bridge.antigravity.rpc({
        accountId: bot.activeAccountId,
        action: 'getConversation',
        conversationId: sessionId
      })
      if (!res.ok || !res.data || typeof res.data !== 'object') return
      const rows = (
        res.data as {
          messages?: Array<{
            id: string
            role: 'user' | 'assistant'
            text: string
            createdAt: number
            tools?: import('@/types').ChatToolCall[]
          }>
        }
      ).messages
      if (!Array.isArray(rows)) return
      const hydrated: ChatMessage[] = rows.map((r) => ({
        id: r.id,
        botId,
        accountId: bot.activeAccountId,
        role: r.role === 'user' ? 'user' : 'bot',
        text: r.text,
        createdAt: r.createdAt,
        delivery: r.role === 'user' ? 'sent' : undefined,
        ...(r.tools?.length ? { tools: r.tools } : {})
      }))
      set((s) => ({
        messages: { ...s.messages, [botId]: hydrated }
      }))
    },

    startNewAntigravitySession: (botId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'antigravity') return
      const native = androidBridge()
      if (native) {
        native.command('newSession', JSON.stringify({ botId }))
      }
      patchBot(botId, () => ({ activeSessionId: undefined }))
      set((s) => ({
        messages: { ...s.messages, [botId]: [] }
      }))
    },

    openHarkConversation: async (botId, conversationId, title, kind = 'project') => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'hark') return
      const bridge = electronBridge()
      const previousSessionId = bot.activeSessionId
      const previousMessages = get().messages[botId] ?? []
      const previousHistory = get().messageHistory[botId]
      if (previousSessionId && previousSessionId !== conversationId) {
        // Do not let an in-flight reply or the old project's narration land in the new chat.
        void bridge?.hark
          ?.rpc({
            accountId: bot.activeAccountId,
            op: 'cancelReply',
            conversationId: previousSessionId
          })
          .catch(() => undefined)
        void bridge?.hark
          ?.rpc({
            accountId: bot.activeAccountId,
            op: 'unwatchConversation',
            conversationId: previousSessionId
          })
          .catch(() => undefined)
        get().setActivity(bot.activeAccountId, null)
      }
      let hydrated: ChatMessage[] = []
      let nextHistory: MessageHistoryState = messageHistoryFromEdge(undefined)
      let snapshotActivity = ''
      let snapshotWorking = false
      if (bridge?.hark?.rpc) {
        const res = await bridge.hark.rpc({
          accountId: bot.activeAccountId,
          op: 'conversationMessages',
          conversationId
        })
        if (!res.ok) throw new Error(res.message || '加载 Hark 项目失败')
        const data = res.data as {
          messages?: HarkSnapshotRow[]
          loaded?: boolean
          activeActivity?: string | null
          narration?: string | null
          working?: boolean
          older?: unknown
        }
        if (data?.loaded === false) throw new Error('加载 Hark 项目失败：无法读取会话快照')
        snapshotActivity = String(data?.narration ?? data?.activeActivity ?? '').trim()
        snapshotWorking = Boolean(data?.working || snapshotActivity)
        hydrated = harkRowsToMessages(bot.activeAccountId, botId, data?.messages ?? [], conversationId)
        const sameConversation = previousSessionId === conversationId && previousMessages.length > 0
        hydrated = sameConversation ? mergeHydratedMessages(previousMessages, hydrated) : hydrated
        nextHistory =
          sameConversation && previousHistory ? previousHistory : messageHistoryFromEdge(data?.older)
        void bridge.hark
          .rpc({
            accountId: bot.activeAccountId,
            op: 'call',
            method: 'POST',
            path: `/conversations/${encodeURIComponent(conversationId)}/viewed`
          })
          .catch(() => undefined)
      }
      set((s) => {
        const typing = { ...s.typing }
        if (snapshotWorking) typing[botId] = true
        else delete typing[botId]
        const activity = { ...s.activity }
        if (snapshotActivity) {
          activity[bot.activeAccountId] = {
            code: 'working',
            text: snapshotActivity,
            emoji: null,
            busy: true,
            subagents: 0
          }
        } else if (!snapshotWorking) {
          delete activity[bot.activeAccountId]
        }
        return {
          messages: { ...s.messages, [botId]: hydrated },
          messageHistory: { ...s.messageHistory, [botId]: nextHistory },
          typing,
          activity
        }
      })
      patchBot(botId, () => ({
        activeSessionId: conversationId,
        activeSessionTitle: title,
        activeSessionKind: kind,
        harkProjectsOpen: false
      }))
      const native = androidBridge()
      if (native) {
        native.command(
          'selectHarkConversation',
          JSON.stringify({ botId, sessionId: conversationId, title, kind })
        )
      }
      if (bridge?.hark?.rpc) {
        // Keep the conversation sync stream open so narration keeps updating while
        // the user watches this project, not only while a send is in flight.
        void bridge.hark
          .rpc({ accountId: bot.activeAccountId, op: 'watchConversation', conversationId })
          .catch(() => undefined)
      }
    },

    refreshHarkPage: async (botId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'hark' || !bot.activeSessionId) {
        return { ok: false, added: 0, error: '页面未打开' }
      }
      if (get().selectedBotId === botId) return { ok: true, added: 0 }
      const bridge = electronBridge()
      if (!bridge?.hark?.rpc) return { ok: false, added: 0, error: 'Hark IPC 不可用' }
      const conversationId = bot.activeSessionId
      set((state) => ({
        harkPageSync: {
          ...state.harkPageSync,
          [botId]: {
            ...(state.harkPageSync[botId] ?? { failures: 0 }),
            status: 'refreshing'
          }
        }
      }))
      try {
        const res = await bridge.hark.rpc({
          accountId: bot.activeAccountId,
          op: 'conversationMessages',
          conversationId
        })
        if (!res.ok) throw new Error(res.message || `刷新后台页面失败（HTTP ${res.status}）`)
        const data = res.data as {
          messages?: HarkSnapshotRow[]
          loaded?: boolean
          activeActivity?: string | null
          narration?: string | null
          working?: boolean
          older?: unknown
        }
        if (data?.loaded === false) throw new Error('刷新后台页面失败：无法读取会话快照')
        const hydrated = harkRowsToMessages(
          bot.activeAccountId,
          botId,
          data?.messages ?? [],
          conversationId
        )
        const snapshotActivity = String(data?.narration ?? data?.activeActivity ?? '').trim()
        const snapshotWorking = Boolean(data?.working || snapshotActivity)
        let added = 0
        set((state) => {
          const target = state.bots.find((b) => b.id === botId)
          if (!target || target.activeSessionId !== conversationId) return state
          const current = state.messages[botId] ?? []
          const currentIds = new Set(current.map((m) => m.id))
          // Only messages newer than the local tail can be genuinely unread;
          // the first background hydration of a page establishes a baseline.
          const newestLocalAt = current.reduce((max, m) => Math.max(max, m.createdAt), 0)
          const newBotMessages = hydrated.filter(
            (m) => m.role === 'bot' && !currentIds.has(m.id) && m.createdAt > newestLocalAt
          )
          const merged = mergeHydratedMessages(current, hydrated)
          added = merged.length - current.length
          const selectedNow = state.selectedBotId === botId
          // The first hydration only establishes a baseline; without local history
          // we cannot know which old messages the user has already read.
          const unread = selectedNow || newestLocalAt === 0 ? 0 : newBotMessages.length
          const account = state.accounts[target.activeAccountId]
          const accounts =
            account && unread > 0
              ? {
                  ...state.accounts,
                  [target.activeAccountId]: {
                    ...account,
                    unread: (account.unread ?? 0) + unread
                  }
                }
              : state.accounts
          const bots =
            unread > 0
              ? state.bots.map((b) =>
                  b.id === botId ? { ...b, unread: b.unread + unread } : b
                )
              : state.bots
          const typing = { ...state.typing }
          if (snapshotWorking) typing[botId] = true
          else delete typing[botId]
          const activity = { ...state.activity }
          if (snapshotWorking) {
            activity[target.activeAccountId] = {
              code: 'working',
              text: snapshotActivity || null,
              emoji: null,
              busy: true,
              subagents: 0
            }
          } else {
            delete activity[target.activeAccountId]
          }
          return {
            messages: { ...state.messages, [botId]: merged },
            messageHistory: {
              ...state.messageHistory,
              [botId]: state.messageHistory[botId] ?? messageHistoryFromEdge(data?.older)
            },
            harkPageSync: {
              ...state.harkPageSync,
              [botId]: { status: 'ok', failures: 0, lastSyncedAt: Date.now() }
            },
            typing,
            activity,
            bots,
            accounts
          }
        })
        return { ok: true, added }
      } catch (error) {
        return { ok: false, added: 0, error: errorMessage(error) }
      }
    },

    setHarkPageSync: (botId, patch) =>
      set((state) => ({
        harkPageSync: {
          ...state.harkPageSync,
          [botId]: {
            ...(state.harkPageSync[botId] ?? { status: 'idle', failures: 0 }),
            ...patch
          }
        }
      })),

    loadOlderMessages: async (botId) => {
      const bot = get().bots.find((b) => b.id === botId)
      const history = get().messageHistory[botId]
      if (!bot || bot.platformId !== 'hark' || !bot.activeSessionId) return 0
      if (!history?.hasMore || history.loading || !history.cursor) return 0
      const bridge = electronBridge()
      if (!bridge?.hark?.rpc) return 0
      const conversationId = bot.activeSessionId
      const cursor = history.cursor
      set((state) => ({
        messageHistory: {
          ...state.messageHistory,
          [botId]: { ...(state.messageHistory[botId] ?? history), loading: true, error: undefined }
        }
      }))
      try {
        const res = await bridge.hark.rpc({
          accountId: bot.activeAccountId,
          op: 'conversationMessages',
          conversationId,
          before: { id: cursor.id, createdAt: cursor.createdAt }
        })
        if (!res.ok) throw new Error(res.message || '加载更早消息失败')
        const data = res.data as { messages?: HarkSnapshotRow[]; older?: unknown }
        const olderMessages = harkRowsToMessages(
          bot.activeAccountId,
          botId,
          data?.messages ?? [],
          conversationId
        )
        const latest = get().bots.find((b) => b.id === botId)
        if (!latest || latest.activeSessionId !== conversationId) return 0
        const next = messageHistoryFromEdge(data?.older)
        let added = 0
        set((state) => {
          const current = state.messages[botId] ?? []
          const merged = mergeOlderMessages(current, olderMessages)
          added = merged.length - current.length
          return {
            messages: { ...state.messages, [botId]: merged },
            messageHistory: {
              ...state.messageHistory,
              [botId]: {
                ...next,
                // Hark can return an empty page while still flagging a cursor;
                // never leave the scroll loader able to spin forever.
                hasMore: next.hasMore && added > 0
              }
            }
          }
        })
        return added
      } catch (error) {
        set((state) => {
          const current = state.messageHistory[botId]
          if (!current) return state
          return {
            messageHistory: {
              ...state.messageHistory,
              [botId]: { ...current, loading: false, error: errorMessage(error) }
            }
          }
        })
        return 0
      }
    },

    showHarkProjects: (botId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'hark') return
      if (bot.activeSessionId) {
        void electronBridge()
          ?.hark?.rpc({
            accountId: bot.activeAccountId,
            op: 'unwatchConversation',
            conversationId: bot.activeSessionId
          })
          .catch(() => undefined)
      }
      get().setActivity(bot.activeAccountId, null)
      set((s) => {
        const typing = { ...s.typing }
        delete typing[botId]
        return { typing }
      })
      patchBot(botId, () => ({ harkProjectsOpen: true }))
      androidBridge()?.command('showHarkProjects', JSON.stringify({ botId }))
    },

    setHarkProjectData: (botId, projects, statuses) =>
      patchBot(botId, () => ({
        harkProjects: projects,
        harkProjectStatuses: statuses,
        harkProjectsUpdatedAt: Date.now()
      })),

    markHarkProjectCompleted: (botId, projectId, at = Date.now()) =>
      patchBot(botId, (bot) => ({
        harkProjectCompletedAt: {
          ...(bot.harkProjectCompletedAt ?? {}),
          [projectId]: at
        }
      })),

    setHarkResumeLastConversation: (enabled) => {
      set({ harkResumeLastConversation: enabled })
      androidBridge()?.command('setHarkResumeLast', JSON.stringify({ enabled }))
    },

    setWaitingGroupExpanded: (expanded) => set({ waitingGroupExpanded: expanded }),

    refreshHarkProjects: async (botId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'hark') return
      const bridge = electronBridge()
      if (!bridge?.hark?.rpc) throw new Error('Hark IPC 不可用，请在桌面客户端中使用')
      const [conversations, statuses] = await Promise.all([
        bridge.hark.rpc({ accountId: bot.activeAccountId, op: 'listConversations' }),
        bridge.hark.rpc({ accountId: bot.activeAccountId, op: 'conversationStatus' }).catch(() => null)
      ])
      if (!conversations.ok) {
        throw new Error(conversations.message || `加载项目失败（HTTP ${conversations.status}）`)
      }
      const projects = parseHarkConversations(conversations.data)
      const statusMap = statuses?.ok ? parseHarkStatuses(statuses.data) : {}
      patchBot(botId, () => ({
        harkProjects: projects,
        harkProjectStatuses: statusMap,
        harkProjectsUpdatedAt: Date.now()
      }))
    },

    deleteHarkConversation: async (botId, conversationId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'hark') return
      const bridge = electronBridge()
      if (!bridge?.hark?.rpc) throw new Error('Hark IPC 不可用，请在桌面客户端中使用')
      const result = await bridge.hark.rpc({
        accountId: bot.activeAccountId,
        op: 'call',
        method: 'DELETE',
        path: `/conversations/${encodeURIComponent(conversationId)}`
      })
      if (!result.ok && result.status !== 404) {
        throw new Error(result.message || `删除项目失败（HTTP ${result.status}）`)
      }
      const deletingActive = bot.activeSessionId === conversationId
      if (deletingActive) {
        void bridge.hark
          .rpc({
            accountId: bot.activeAccountId,
            op: 'unwatchConversation',
            conversationId
          })
          .catch(() => undefined)
        get().setActivity(bot.activeAccountId, null)
      }
      set((state) => ({
        bots: state.bots.map((item) => {
          if (item.id !== botId) return item
          const nextStatuses = { ...(item.harkProjectStatuses ?? {}) }
          delete nextStatuses[conversationId]
          const nextCompletedAt = { ...(item.harkProjectCompletedAt ?? {}) }
          delete nextCompletedAt[conversationId]
          return {
            ...item,
            harkProjects: (item.harkProjects ?? []).filter((project) => project.id !== conversationId),
            harkProjectStatuses: nextStatuses,
            harkProjectCompletedAt: nextCompletedAt,
            ...(deletingActive
              ? {
                  activeSessionId: undefined,
                  activeSessionTitle: undefined,
                  activeSessionKind: undefined,
                  harkProjectsOpen: true
                }
              : {})
          }
        }),
        messages: {
          ...state.messages,
          [botId]: deletingActive
            ? []
            : (state.messages[botId] ?? []).filter((message) => message.sessionId !== conversationId)
        }
      }))
    },

    updateNotes: (botId, notes) => patchBot(botId, () => ({ notes })),

    addMemory: (botId, text) => {
      const trimmed = text.trim()
      if (!trimmed) return
      patchBot(botId, (bot) => ({
        memory: [...bot.memory, { id: createId('mem'), text: trimmed, createdAt: Date.now() }]
      }))
    },

    removeMemory: (botId, memoryId) =>
      patchBot(botId, (bot) => ({ memory: bot.memory.filter((m) => m.id !== memoryId) })),

    removeAccountFromBot: (botId, accountId) =>
      patchBot(botId, (bot) => {
        // A bot always keeps at least one account.
        if (bot.accountIds.length <= 1 || !bot.accountIds.includes(accountId)) return {}
        const accountIds = bot.accountIds.filter((id) => id !== accountId)
        return {
          accountIds,
          activeAccountId: bot.activeAccountId === accountId ? accountIds[0]! : bot.activeAccountId
        }
      }),

    setActiveAccount: (botId, accountId) => {
      set((state) => {
        if (!state.bots.some((b) => b.id === botId && b.accountIds.includes(accountId))) return state
        const account = state.accounts[accountId]
        return {
          bots: state.bots.map((b) =>
            b.id === botId && b.accountIds.includes(accountId) ? { ...b, activeAccountId: accountId } : b
          ),
          accounts: account
            ? { ...state.accounts, [accountId]: { ...account, unread: 0 } }
            : state.accounts
        }
      })
      const acc = get().accounts[accountId]
      if (acc && acc.status === 'offline') {
        void get().connectAccount(accountId)
      }
    },

    setSelectedAgent: (botId, agentId) => {
      const trimmed = agentId.trim()
      if (!trimmed) return
      const botBefore = get().bots.find((b) => b.id === botId)
      const adapterBefore = botBefore ? adapterRegistry.get(botBefore.platformId) : undefined
      const grokAdapter = adapterBefore as
        | {
            listCachedAgents?: (accId: string) => Array<{
              id: string
              name: string
              avatarShape?: string
              avatarColor?: string
            }>
            bindConversationAgent?: (c: string, a: string, accId?: string) => void
          }
        | undefined
      const matchedAgent = botBefore
        ? grokAdapter?.listCachedAgents?.(botBefore.activeAccountId)?.find((a) => a.id === trimmed)
        : undefined
      const prevAgentId = botBefore?.selectedAgentId
      patchBot(botId, (b) => ({
        selectedAgentId: trimmed,
        ...(matchedAgent?.avatarShape ? { avatarShape: matchedAgent.avatarShape } : {}),
        ...(matchedAgent?.avatarColor ? { avatarColor: matchedAgent.avatarColor } : {}),
        ...(b.name === 'Grok Bot' && matchedAgent?.name ? { name: matchedAgent.name } : {})
      }))
      // Switching to a different agent clears the old agent's bubbles immediately
      if (prevAgentId && prevAgentId !== trimmed) {
        set((s) => ({
          messages: {
            ...s.messages,
            [botId]: (s.messages[botId] ?? []).filter((m) => m.agentId === trimmed)
          }
        }))
      }
      try {
        const bot = get().bots.find((b) => b.id === botId)
        if (!bot) return
        grokAdapter?.bindConversationAgent?.(botId, trimmed, bot.activeAccountId)
        const bridge = electronBridge()
        if (bot.platformId === 'grok' && bridge?.grok?.rpc) {
          void bridge.grok
            .rpc({
              accountId: bot.activeAccountId,
              op: 'listTranscriptEntries',
              agentId: trimmed,
              sessionId: bot.activeSessionId ?? '',
              limit: 60
            })
            .then((res) => {
              // Guard against stale response if user switched agents again before RPC resolved
              const latestBot = get().bots.find((b) => b.id === botId)
              if (!latestBot || latestBot.selectedAgentId !== trimmed) return
              if (!res.ok || !res.data || typeof res.data !== 'object') return
              const root = res.data as Record<string, unknown>
              // Prefer pre-decoded, chronological `hydrated` array with presigned media URLs from main
              if (Array.isArray(root['hydrated'])) {
                const hydrated: ChatMessage[] = (
                  root['hydrated'] as Array<Record<string, unknown>>
                ).map((item, idx) => ({
                  id: String(item['id'] ?? `grok_h_${idx}`),
                  botId,
                  accountId: bot.activeAccountId,
                  agentId: trimmed,
                  role: item['role'] === 'user' ? 'user' : 'bot',
                  text: String(item['text'] ?? ''),
                  createdAt: Number(item['createdAt'] ?? Date.now()) || Date.now(),
                  delivery: item['role'] === 'user' ? 'sent' : undefined,
                  ...(Array.isArray(item['widgets'])
                    ? { widgets: item['widgets'] as ChatMessage['widgets'] }
                    : {}),
                  ...(Array.isArray(item['richWidgets'])
                    ? { richWidgets: item['richWidgets'] as ChatMessage['richWidgets'] }
                    : {}),
                  ...(Array.isArray(item['media'])
                    ? { media: item['media'] as ChatMessage['media'] }
                    : {}),
                  ...(Array.isArray(item['tools'])
                    ? { tools: item['tools'] as ChatMessage['tools'] }
                    : {})
                }))
                set((s) => ({
                  messages: {
                    ...s.messages,
                    [botId]:
                      hydrated.length === 0
                        ? (s.messages[botId] ?? []).filter(
                            (m) => !m.agentId || m.agentId === trimmed
                          )
                        : prevAgentId && prevAgentId !== trimmed
                          ? hydrated
                          : mergeHydratedMessages(s.messages[botId] ?? [], hydrated)
                  }
                }))
              }
            })
            .catch(() => undefined)
        }
      } catch {
        /* ignore */
      }
    },

    renameAccount: (accountId, displayName) => {
      const trimmed = displayName.trim()
      if (!trimmed) return
      patchAccount(accountId, { displayName: trimmed, label: trimmed })
    },

    signOutAccount: async (accountId) => {
      const account = get().accounts[accountId]
      if (!account || account.pending) return
      patchAccount(accountId, { pending: true })
      try {
        const bridge = electronBridge()
        if (account.platformId === 'meta-muse' && bridge?.muse?.signOut) {
          await bridge.muse.signOut(accountId)
        } else if (account.platformId === 'grok' && bridge?.grok?.clearAuth) {
          await bridge.grok.clearAuth(accountId)
          await bridge.webViews?.clearPartition?.(accountId)
          const adapter = adapterRegistry.get('grok') as { clearAuth?: (id: string) => void }
          adapter?.clearAuth?.(accountId)
        } else if (account.platformId === 'dot' && bridge?.dot?.clearAuth) {
          await bridge.dot.clearAuth(accountId)
          await bridge.webViews?.clearPartition?.(accountId)
        } else if (account.platformId === 'hark' && bridge?.hark?.clearAuth) {
          await bridge.hark.clearAuth(accountId)
          await bridge.webViews?.clearPartition?.(accountId)
        } else if (account.platformId === 'hermes' && bridge?.hermes?.clearAuth) {
          await bridge.hermes.clearAuth(accountId)
        } else if (account.platformId === 'heymomo' && bridge?.heymomo?.clearAuth) {
          await bridge.heymomo.clearAuth(accountId)
        } else if (account.platformId === 'antigravity' && bridge?.antigravity?.clearAuth) {
          await bridge.antigravity.clearAuth(accountId)
          await bridge.webViews?.clearPartition?.(accountId)
        } else if (bridge?.webViews?.clearPartition) {
          await bridge.webViews.clearPartition(accountId)
        }
        const adapter = adapterRegistry.get(account.platformId)
        try {
          await adapter?.disconnect(accountId)
        } catch {
          /* ignore */
        }
        patchAccount(accountId, { status: 'offline', statusDetail: 'Signed out', unread: 0, manualOffline: true })
      } catch (error) {
        patchAccount(accountId, { statusDetail: errorMessage(error) })
      } finally {
        patchAccount(accountId, { pending: false })
      }
    },

    removeAndClearAccount: async (botId, accountId) => {
      await get().signOutAccount(accountId)
      get().removeAccountFromBot(botId, accountId)
      set((state) => {
        const { [accountId]: _removed, ...rest } = state.accounts
        return { accounts: rest }
      })
    },

    setAccountStatus: (accountId, status, detail) => patchAccount(accountId, { status, statusDetail: detail }),

    connectAccount: async (accountId) => {
      const account = get().accounts[accountId]
      const adapter = account && adapterRegistry.get(account.platformId)
      if (!account || !adapter || account.pending) return
      const native = androidBridge()
      if (native) {
        native.command('reconnect', JSON.stringify({ accountId }))
        return
      }
      patchAccount(accountId, { pending: true, manualOffline: false })
      try {
        const status = await adapter.connect(accountId)
        // Keep the reason the adapter gave (e.g. 需要重新登录, 换 IP 失败) when it ends offline.
        patchAccount(
          accountId,
          status === 'online' || status === 'busy'
            ? { status, statusDetail: undefined }
            : { status, statusDetail: get().accounts[accountId]?.statusDetail }
        )
        if (account.platformId === 'hark' && (status === 'online' || status === 'busy')) {
          const bridge = electronBridge()
          const ownerBot = get().bots.find((b) => b.accountIds.includes(accountId))
          // Project-list mode has no chat to hydrate; when a project chat is
          // restored, reload that exact conversation instead of the main one.
          // Only the selected bot needs its conversation at startup; hydrating
          // all 80 Hark bots blocks the app and floods IPC.
          if (ownerBot && ownerBot.id === get().selectedBotId && bridge?.hark?.rpc && ownerBot.harkProjectsOpen === false) {
            void bridge.hark
              .rpc(
                ownerBot.activeSessionId
                  ? { accountId, op: 'conversationMessages', conversationId: ownerBot.activeSessionId }
                  : { accountId, op: 'mainConversation' }
              )
              .then((res) => {
                if (!res.ok || !res.data || typeof res.data !== 'object') return
                const d = res.data as {
                  conversationId?: string
                  messages?: Array<{
                    id: string
                    role: string
                    content: string
                    thought?: string | null
                    narration?: string | null
                    createdAt?: string | number | null
                    toolCalls?: Array<{ dispatchId: string; name: string; status: string; url?: string }>
                    actions?: Array<{ kind: string; connector?: string; label: string }>
                    media?: ChatMessage['media']
                    richWidgets?: ChatMessage['richWidgets']
                  }>
                  older?: unknown
                }
                if (d.conversationId && !ownerBot.activeSessionId) {
                  patchBot(ownerBot.id, () => ({ activeSessionId: d.conversationId }))
                }
                if (Array.isArray(d.messages)) {
                  const conversationId = ownerBot.activeSessionId ?? d.conversationId
                  const hydrated = harkRowsToMessages(accountId, ownerBot.id, d.messages, conversationId)
                  set((s) => {
                    const current = (s.messages[ownerBot.id] ?? []).filter(
                      (message) => !message.sessionId || message.sessionId === conversationId
                    )
                    return {
                      messages: {
                        ...s.messages,
                        [ownerBot.id]: current.length > 0 ? mergeHydratedMessages(current, hydrated) : hydrated
                      },
                      ...(conversationId
                        ? {
                            messageHistory: {
                              ...s.messageHistory,
                              [ownerBot.id]: messageHistoryFromEdge(d.older)
                            }
                          }
                        : {})
                    }
                  })
                }
              })
              .catch(() => undefined)
          }
        } else if (account.platformId === 'dot' && status === 'online') {
          const bridge = electronBridge()
          const ownerBot =
            get().bots.find((b) => b.activeAccountId === accountId) ??
            get().bots.find((b) => b.accountIds.includes(accountId))
          if (ownerBot && bridge?.dot?.rpc) {
            void bridge.dot
              .authStatus(accountId)
              .then((st) => {
                if (st.handle || st.displayName) {
                  patchAccount(accountId, {
                    handle: st.handle || account.handle,
                    displayName: st.displayName || account.displayName
                  })
                }
              })
              .catch(() => undefined)
            void bridge.dot
              .rpc({ accountId, op: 'listRoomMessages', limit: 32 })
              .then((res) => {
                if (!res.ok || !res.data || typeof res.data !== 'object') return
                const d = res.data as {
                  roomId?: string
                  dotId?: string
                  messages?: Array<{
                    id: string
                    role: 'user' | 'bot'
                    text: string
                    createdAtMs: number
                    media?: ChatMessage['media']
                  }>
                }
                if (d.roomId) {
                  patchBot(ownerBot.id, () => ({ activeSessionId: d.roomId }))
                }
                if (Array.isArray(d.messages) && d.messages.length > 0) {
                  const hydrated: ChatMessage[] = d.messages
                    .filter((m) => (m.text && m.text.trim()) || (m.media && m.media.length > 0))
                    .map((m) => ({
                      id: normalizeDotMsgId(m.id, m.role),
                      botId: ownerBot.id,
                      accountId,
                      role: m.role,
                      text: (m.text || '').trim(),
                      createdAt: m.createdAtMs || Date.now(),
                      delivery: m.role === 'user' ? 'sent' : undefined,
                      ...(m.media && m.media.length > 0 ? { media: m.media } : {})
                    }))
                  if (hydrated.length > 0) {
                    set((s) => ({
                      messages: {
                        ...s.messages,
                        [ownerBot.id]: mergeHydratedMessages(s.messages[ownerBot.id] ?? [], hydrated)
                      }
                    }))
                  }
                }
              })
              .catch(() => undefined)
          }
        } else if (account.platformId === 'grok' && (status === 'online' || status === 'busy')) {
          const bridge = electronBridge()
          void bridge?.grok
            ?.authStatus(accountId)
            .then((st) => {
              if (st.accountSlot) {
                const latestAcc = get().accounts[accountId]
                patchAccount(accountId, {
                  handle: st.accountSlot,
                  displayName: latestAcc?.label || st.accountSlot
                })
              }
            })
            .catch(() => undefined)
          await get().syncGrokAccountBots(accountId)
        }
      } catch (error) {
        patchAccount(accountId, { status: 'error', statusDetail: errorMessage(error) })
      } finally {
        patchAccount(accountId, { pending: false })
      }
    },

    openMuseLogin: async (accountId) => {
      const account = get().accounts[accountId]
      const adapter = account && adapterRegistry.get(account.platformId)
      if (!account || !adapter || account.pending) return
      if (account.platformId !== 'meta-muse' || !adapter.openLogin) {
        await get().connectAccount(accountId)
        return
      }
      const bot = get().bots.find((b) => b.accountIds.includes(accountId))
      patchAccount(accountId, { pending: true, statusDetail: '等待在登录窗口完成…' })
      try {
        const status = await adapter.openLogin(accountId, bot?.id)
        patchAccount(accountId, {
          status,
          statusDetail: status === 'offline' ? '在弹出的窗口里完成 Muse 登录' : undefined
        })
      } catch (error) {
        patchAccount(accountId, { status: 'error', statusDetail: errorMessage(error) })
      } finally {
        patchAccount(accountId, { pending: false })
      }
    },

    openGrokLogin: async (accountId, openInBrowser = false) => {
      const account = get().accounts[accountId]
      const adapter = account && adapterRegistry.get(account.platformId)
      if (!account || !adapter || account.pending) return
      if (account.platformId !== 'grok') {
        await get().connectAccount(accountId)
        return
      }
      const bot = get().bots.find((b) => b.accountIds.includes(accountId))
      patchAccount(accountId, {
        pending: true,
        statusDetail: openInBrowser ? '请在浏览器完成 Grok Bot 授权确认…' : '请在弹出的窗口完成 Grok Bot 登录…'
      })
      try {
        const bridge = electronBridge()
        if (bridge?.grok?.openLogin) {
          await bridge.grok.openLogin({ accountId, openInBrowser })
        } else if (adapter.openLogin) {
          await adapter.openLogin(accountId, bot?.id)
        }
        patchAccount(accountId, {
          status: account.status === 'online' ? 'online' : 'offline',
          statusDetail: openInBrowser
            ? '已在默认浏览器打开授权页，点击确认后自动同步全部 Bot'
            : '在弹出的窗口完成登录，成功后自动同步账号下全部 Bot'
        })
      } catch (error) {
        patchAccount(accountId, { status: 'error', statusDetail: errorMessage(error) })
      } finally {
        patchAccount(accountId, { pending: false })
      }
    },

    syncGrokAccountBots: async (accountId, opts) => {
      const adapter = adapterRegistry.get('grok') as
        | {
            connect?: (id: string) => Promise<ConnectionStatus>
            refreshAgents?: (id: string) => Promise<
              Array<{
                id: string
                name: string
                description?: string
                avatarShape?: string
                avatarColor?: string
              }>
            >
            listCachedAgents?: (id: string) => Array<{
              id: string
              name: string
              description?: string
              avatarShape?: string
              avatarColor?: string
            }>
            bindConversationAgent?: (convId: string, agentId: string, accId?: string) => void
          }
        | undefined
      if (!adapter) return 0

      // Materialize account if syncing straight from AddBotDialog before `addBot` ran
      if (!get().accounts[accountId]) {
        const bridge = electronBridge()
        const authSt = await bridge?.grok?.authStatus?.(accountId).catch(() => null)
        const slot = authSt?.accountSlot || ''
        set((s) => ({
          accounts: {
            ...s.accounts,
            [accountId]: {
              id: accountId,
              platformId: 'grok',
              displayName: slot || 'Grok Bot',
              handle: slot,
              status: authSt?.signedIn ? 'online' : 'offline'
            }
          }
        }))
        await adapter.connect?.(accountId).catch(() => undefined)
      }

      if (opts?.includeDismissed) {
        set((s) => {
          if (!s.dismissedGrokAgents[accountId]) return s
          const { [accountId]: _cleared, ...rest } = s.dismissedGrokAgents
          return { dismissedGrokAgents: rest }
        })
      }

      let agents = adapter.listCachedAgents?.(accountId) ?? []
      if (agents.length === 0 && adapter.refreshAgents) {
        agents = await adapter.refreshAgents(accountId).catch(() => [])
      }

      const state = get()
      const dismissed = new Set(
        opts?.includeDismissed ? [] : (state.dismissedGrokAgents[accountId] ?? [])
      )
      const visibleAgents = agents.filter((a) => !dismissed.has(a.id))
      const allAgentIds = new Set(agents.map((a) => a.id))

      let groups = state.groups
      const existingForAccount = state.bots.filter(
        (b) => b.platformId === 'grok' && b.accountIds.includes(accountId)
      )
      const selectedGroup = state.bots.find((b) => b.id === state.selectedBotId)?.groupId
      let targetGroupId =
        opts?.preferredGroupId ??
        existingForAccount[0]?.groupId ??
        selectedGroup ??
        groups[0]?.id ??
        createId('grp')
      if (!groups.some((g) => g.id === targetGroupId)) {
        groups = [...groups, { id: targetGroupId, name: 'Workspace' }]
      }

      // Brand-new Grok account with 0 server agents yet: ensure at least 1 placeholder Bot row
      if (visibleAgents.length === 0) {
        if (existingForAccount.length === 0 && agents.length === 0) {
          const placeholderId = createId('bot')
          const acc = get().accounts[accountId]
          const bot: Bot = {
            id: placeholderId,
            name: acc?.handle ? `Grok · ${acc.handle}` : 'Grok Bot',
            emoji: '🤖',
            description: '',
            platformId: 'grok',
            groupId: targetGroupId,
            accountIds: [accountId],
            activeAccountId: accountId,
            memory: [],
            notes: '',
            createdAt: Date.now(),
            unread: 0
          }
          set((s) => ({
            groups,
            bots: [...s.bots, bot],
            messages: { ...s.messages, [bot.id]: s.messages[bot.id] ?? [] },
            selectedBotId: opts?.selectFirst || !s.selectedBotId ? bot.id : s.selectedBotId,
            collapsedGroups: { ...s.collapsedGroups, [targetGroupId]: false }
          }))
          return 1
        }
        return existingForAccount.length
      }

      // Match or create one sidebar Bot per Grok Agent
      const claimedBotIds = new Set<string>()
      const botsToHydrate: Array<{ botId: string; agentId: string }> = []
      let nextBots = [...state.bots]
      const nextMessages = { ...state.messages }

      const isGenericGrokName = (name: string) =>
        /^Grok(?:\s+Bot)?(?:\s+\d+)?$/i.test(name.trim())

      // Pass 1: exact selectedAgentId matches
      const unmatchedAgents: typeof visibleAgents = []
      for (const agent of visibleAgents) {
        const exactIdx = nextBots.findIndex(
          (b) =>
            b.platformId === 'grok' &&
            b.accountIds.includes(accountId) &&
            b.selectedAgentId === agent.id &&
            !claimedBotIds.has(b.id)
        )
        if (exactIdx >= 0) {
          const prev = nextBots[exactIdx]!
          claimedBotIds.add(prev.id)
          nextBots[exactIdx] = {
            ...prev,
            name: isGenericGrokName(prev.name) && agent.name ? agent.name : prev.name,
            description: agent.description ?? prev.description,
            ...(agent.avatarShape ? { avatarShape: agent.avatarShape } : {}),
            ...(agent.avatarColor ? { avatarColor: agent.avatarColor } : {})
          }
          adapter.bindConversationAgent?.(prev.id, agent.id, accountId)
        } else {
          unmatchedAgents.push(agent)
        }
      }

      // Pass 2: bind unbound/stale placeholder bots first, then create dedicated Bots for remaining agents
      for (const agent of unmatchedAgents) {
        const placeholderIdx = nextBots.findIndex(
          (b) =>
            b.platformId === 'grok' &&
            b.accountIds.includes(accountId) &&
            !claimedBotIds.has(b.id) &&
            (!b.selectedAgentId || !allAgentIds.has(b.selectedAgentId))
        )
        if (placeholderIdx >= 0) {
          const prev = nextBots[placeholderIdx]!
          claimedBotIds.add(prev.id)
          nextBots[placeholderIdx] = {
            ...prev,
            name: agent.name || prev.name,
            selectedAgentId: agent.id,
            description: agent.description ?? prev.description,
            ...(agent.avatarShape ? { avatarShape: agent.avatarShape } : {}),
            ...(agent.avatarColor ? { avatarColor: agent.avatarColor } : {})
          }
          botsToHydrate.push({ botId: prev.id, agentId: agent.id })
        } else {
          const newBotId = createId('bot')
          claimedBotIds.add(newBotId)
          const newBot: Bot = {
            id: newBotId,
            name: agent.name || 'Grok Bot',
            emoji: '🤖',
            ...(agent.avatarShape ? { avatarShape: agent.avatarShape } : {}),
            ...(agent.avatarColor ? { avatarColor: agent.avatarColor } : {}),
            selectedAgentId: agent.id,
            description: agent.description ?? '',
            platformId: 'grok',
            groupId: targetGroupId,
            accountIds: [accountId],
            activeAccountId: accountId,
            memory: [],
            notes: '',
            createdAt: Date.now(),
            unread: 0
          }
          nextBots.push(newBot)
          nextMessages[newBotId] = nextMessages[newBotId] ?? []
          botsToHydrate.push({ botId: newBotId, agentId: agent.id })
        }
      }

      const accountBots = nextBots.filter(
        (b) => b.platformId === 'grok' && b.accountIds.includes(accountId)
      )
      const firstAccountBot = accountBots[0]
      const nextSelectedId =
        opts?.selectFirst && firstAccountBot
          ? firstAccountBot.id
          : state.selectedBotId ?? firstAccountBot?.id ?? null

      set((s) => ({
        groups,
        bots: nextBots,
        messages: nextMessages,
        selectedBotId: nextSelectedId,
        collapsedGroups: { ...s.collapsedGroups, [targetGroupId]: false }
      }))

      // Hydrate newly bound bots + the currently selected Grok bot
      const hydrateSet = new Map<string, string>()
      for (const item of botsToHydrate) hydrateSet.set(item.botId, item.agentId)
      const activeSelected = get().bots.find((b) => b.id === get().selectedBotId)
      if (
        activeSelected &&
        activeSelected.platformId === 'grok' &&
        activeSelected.accountIds.includes(accountId) &&
        activeSelected.selectedAgentId
      ) {
        hydrateSet.set(activeSelected.id, activeSelected.selectedAgentId)
      }
      for (const [bId, agId] of hydrateSet.entries()) {
        get().setSelectedAgent(bId, agId)
      }

      return accountBots.length
    },

    openHarkLogin: async (accountId) => {
      const account = get().accounts[accountId]
      const adapter = account && adapterRegistry.get(account.platformId)
      if (!account || !adapter || account.pending) return
      if (account.platformId !== 'hark' || !adapter.openLogin) {
        await get().connectAccount(accountId)
        return
      }
      const bot = get().bots.find((b) => b.accountIds.includes(accountId))
      patchAccount(accountId, { pending: true, statusDetail: '在弹出的窗口完成 Hark 登录…' })
      try {
        const status = await adapter.openLogin(accountId, bot?.id)
        patchAccount(accountId, {
          status,
          statusDetail: status === 'offline' ? '在弹出的窗口完成 Hark 登录' : undefined
        })
      } catch (error) {
        patchAccount(accountId, { status: 'error', statusDetail: errorMessage(error) })
      } finally {
        patchAccount(accountId, { pending: false })
      }
    },

    openDotLogin: async (accountId) => {
      const account = get().accounts[accountId]
      const adapter = account && adapterRegistry.get(account.platformId)
      if (!account || !adapter || account.pending) return
      if (account.platformId !== 'dot' || !adapter.openLogin) {
        await get().connectAccount(accountId)
        return
      }
      const bot = get().bots.find((b) => b.accountIds.includes(accountId))
      patchAccount(accountId, { pending: true, statusDetail: '在弹出的窗口完成 ChatGPT Dot 登录…' })
      try {
        const status = await adapter.openLogin(accountId, bot?.id)
        patchAccount(accountId, {
          status,
          statusDetail: status === 'offline' ? '在弹出的窗口完成 ChatGPT 登录或导入凭据' : undefined
        })
      } catch (error) {
        patchAccount(accountId, { status: 'error', statusDetail: errorMessage(error) })
      } finally {
        patchAccount(accountId, { pending: false })
      }
    },

    openAntigravityLogin: async (accountId) => {
      const account = get().accounts[accountId]
      const adapter = account && adapterRegistry.get(account.platformId)
      if (!account || !adapter || account.pending) return
      if (account.platformId !== 'antigravity' || !adapter.openLogin) {
        await get().connectAccount(accountId)
        return
      }
      const bot = get().bots.find((b) => b.accountIds.includes(accountId))
      patchAccount(accountId, { pending: true, statusDetail: '在弹出的窗口完成 Google Antigravity 登录…' })
      try {
        const status = await adapter.openLogin(accountId, bot?.id)
        patchAccount(accountId, {
          status,
          statusDetail: status === 'offline' ? '在弹出的窗口完成 Google Antigravity 登录' : undefined
        })
      } catch (error) {
        patchAccount(accountId, { status: 'error', statusDetail: errorMessage(error) })
      } finally {
        patchAccount(accountId, { pending: false })
      }
    },

    setGrokAccessToken: async (accountId, accessToken, accountSlot, machineId, refreshToken) => {
      const existingAcc = get().accounts[accountId]
      if (existingAcc && existingAcc.platformId !== 'grok') return
      const adapter = adapterRegistry.get('grok')
      if (!adapter) return
      if (existingAcc) patchAccount(accountId, { pending: true })
      try {
        const bridge = electronBridge()
        let resolvedSlot = accountSlot
        if (accessToken?.trim() && bridge?.grok?.setAccessToken) {
          const st = await bridge.grok.setAccessToken({
            accountId,
            accessToken: accessToken.trim(),
            refreshToken,
            accountSlot,
            machineId
          })
          resolvedSlot = st.accountSlot ?? resolvedSlot
        }
        if (!get().accounts[accountId]) {
          // Only auto-materialize if explicitly importing a raw token (not during AddBotDialog waiting step)
          if (!accessToken?.trim()) return
          set((s) => ({
            accounts: {
              ...s.accounts,
              [accountId]: {
                id: accountId,
                platformId: 'grok',
                displayName: resolvedSlot || 'Grok Bot',
                handle: resolvedSlot || '',
                status: 'offline'
              }
            }
          }))
        } else if (resolvedSlot) {
          patchAccount(accountId, {
            handle: resolvedSlot,
            displayName: get().accounts[accountId]?.label || resolvedSlot
          })
        }
        const grok = adapter as {
          setAuth?: (s: {
            accountId: string
            signedIn?: boolean
            accountSlot?: string
            machineId?: string
          }) => void
        }
        grok.setAuth?.({ accountId, signedIn: true, accountSlot: resolvedSlot, machineId })
        patchAccount(accountId, { pending: false })
        await get().connectAccount(accountId)
      } catch (error) {
        if (get().accounts[accountId]) {
          patchAccount(accountId, { status: 'error', statusDetail: errorMessage(error), pending: false })
        }
        throw error
      }
    },

    disconnectAccount: async (accountId) => {
      const account = get().accounts[accountId]
      const adapter = account && adapterRegistry.get(account.platformId)
      if (!account || !adapter || account.pending) return
      patchAccount(accountId, { pending: true })
      try {
        await adapter.disconnect(accountId)
        patchAccount(accountId, { status: 'offline', statusDetail: undefined, manualOffline: true })
      } catch (error) {
        patchAccount(accountId, { statusDetail: errorMessage(error) })
      } finally {
        patchAccount(accountId, { pending: false })
      }
    },

    clearAllCredentials: async () => {
      const bridge = electronBridge()
      const allAccounts = Object.values(get().accounts)
      for (const acc of allAccounts) {
        await get().signOutAccount(acc.id).catch(() => undefined)
      }
      await bridge?.dot?.clearAuth?.('*').catch(() => undefined)
      await bridge?.grok?.clearAuth?.('*').catch(() => undefined)
      await bridge?.hermes?.clearAuth?.('*').catch(() => undefined)
      await bridge?.muse?.clearProxyPool?.().catch(() => undefined)
      await bridge?.vault?.clearAll?.().catch(() => undefined)
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.removeItem('bothub.dot.memorySnapshot')
        }
      } catch {
        /* ignore */
      }
    },

    resetWorkspace: async () => {
      await get().clearAllCredentials()
      const fresh = createSeed()
      set({
        groups: fresh.groups,
        bots: fresh.bots,
        accounts: fresh.accounts,
        messages: fresh.messages,
        messageHistory: {},
        harkPageSync: {},
        harkSeenAt: {},
        typing: {},
        activity: {},
        drafts: {},
        selectedBotId: null,
        roomsOpen: false,
        selectedRoomId: null,
        collapsedGroups: {}
      })
    }
  }
  },
  {
    name: 'bothub-workspace-v1',
    storage: workspaceStorage,
    // Android shell hydrates from the native workspace snapshot; reusing a
    // desktop browser's localStorage would show a second, stale workspace.
    skipHydration: typeof window !== 'undefined' && Boolean(window.BotArkNative),
    // Nothing is in flight after a restart; drop stale `sending`/`pending`.
    merge: (persisted, current) => {
      const restored = sanitizePersisted((persisted ?? {}) as Partial<BotHubState>)
      const resumeLast = restored.harkResumeLastConversation !== false
      const repairedGroups = repairLegacyUsageGroups(
        restored.groups ?? current.groups,
        restored.bots ?? current.bots,
        restored.accounts ?? current.accounts,
        { baseGroupByHandle: legacySyncBaseGroups() }
      )
      const repairedCollapsed = { ...(restored.collapsedGroups ?? current.collapsedGroups) }
      for (const id of repairedGroups.removedGroupIds) delete repairedCollapsed[id]
      return {
        ...current,
        ...restored,
        remoteLock: loadRemoteLock(),
        groups: repairedGroups.groups,
        collapsedGroups: repairedCollapsed,
        // Hark restores the last active project when the user opted in (default).
        // If there is no project chat yet, the project page opens instead.
        bots: repairedGroups.bots.map((bot) => {
          if (bot.platformId !== 'hark') return bot
          const canResume = resumeLast && Boolean(bot.activeSessionId)
          return {
            ...bot,
            harkProjectsOpen: !canResume,
            ...(canResume
              ? {}
              : { activeSessionTitle: undefined, activeSessionKind: undefined })
          }
        })
      }
    },
    partialize: (state) => ({
      groups: state.groups,
      bots: state.bots,
      accounts: state.accounts,
      // Keep raw messages here; the debounced storage trims them at write time.
      messages: state.messages,
      selectedBotId: state.selectedBotId,
      collapsedGroups: state.collapsedGroups,
      drafts: state.drafts,
      dismissedGrokAgents: state.dismissedGrokAgents,
      harkResumeLastConversation: state.harkResumeLastConversation,
      waitingGroupExpanded: state.waitingGroupExpanded,
      infoPanelOpen: state.infoPanelOpen,
      sidebarCollapsed: state.sidebarCollapsed,
      sidebarWidth: state.sidebarWidth,
      remoteLock: state.remoteLock
    })
  }
)
)
