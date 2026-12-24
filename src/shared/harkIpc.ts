// Hark channels and RPC shapes

import type { HarkBrowserPreview } from './harkBrowserPreview'
import type { HarkConcurrencyEvent } from './harkConcurrency'
import type { MuseMediaPartView, MuseRichWidgetView, MuseToolCallView } from './museIpc'
import type { WorkspaceMetadataQuota } from './workspaceMetadata'

export const HARK_CHANNELS = {
  openLogin: 'bothub:hark:open-login',
  cancelLogin: 'bothub:hark:cancel-login',
  authStatus: 'bothub:hark:auth-status',
  importCredentials: 'bothub:hark:import-credentials',
  remoteImport: 'bothub:hark:remote-import',
  remoteList: 'bothub:hark:remote-list',
  mirrorWorkspace: 'bothub:hark:mirror-workspace',
  mirrorMetadata: 'bothub:hark:mirror-metadata',
  mirrorSettings: 'bothub:hark:mirror-settings',
  mirrorPull: 'bothub:hark:mirror-pull',
  mirrorRev: 'bothub:hark:mirror-rev',
  fleetPlan: 'bothub:hark:fleet-plan',
  fleetRun: 'bothub:hark:fleet-run',
  fleetStatus: 'bothub:hark:fleet-status',
  clearAuth: 'bothub:hark:clear-auth',
  rpc: 'bothub:hark:rpc',
  event: 'bothub:hark:event'
} as const

export type HarkMainEvent =
  | HarkConcurrencyEvent
  | {
      type: 'conversationStatus'
      accountId: string
      statuses: Record<string, string>
      previous: Record<string, string>
      completed: Array<{ conversationId: string; title: string }>
    }
  | {
      type: 'openConversation'
      accountId: string
      conversationId: string
    }
  | {
      type: 'login'
      accountId: string
      signedIn: true
      handle?: string
      displayName?: string
    }
  | {
      type: 'login'
      accountId: string
      signedIn: false
      windowClosed?: boolean
    }
  | {
      type: 'stream'
      accountId: string
      conversationId?: string
      /** Actual platform conversation id (Hark project), distinct from the bot id. */
      sessionId?: string
      messageId: string
      text: string
      done: boolean
      tools?: MuseToolCallView[]
      media?: MuseMediaPartView[]
      richWidgets?: MuseRichWidgetView[]
    }
  | {
      type: 'activity'
      accountId: string
      /** Actual Hark conversation the activity belongs to, for scoped typing/status. */
      conversationId?: string
      activityCode: string
      activityText?: string
      activityEmoji?: string
      busy: boolean
    }
  | {
      /** Incremental transcript/tool patch for the conversation currently open. */
      type: 'conversationPatch'
      accountId: string
      conversationId: string
      sessionId: string
      messageId: string
      text: string
      tools?: MuseToolCallView[]
      media?: MuseMediaPartView[]
      richWidgets?: MuseRichWidgetView[]
    }
  | {
      type: 'projectHistory'
      accountId: string
      conversationId: string
      /** Browser/screenshot preview carried by newer Hark snapshots. */
      browserPreview?: HarkBrowserPreview | null
    }
  | {
      type: 'remoteImport'
      account: HarkRemoteImportRecord
    }

export interface HarkOpenLoginRequest {
  accountId: string
}

export interface HarkImportCredentialsRequest {
  accountId: string
  rawInput: string
  skipProbe?: boolean
}

export interface HarkRemoteImportRequest {
  accountId?: string
  email: string
  sessionToken: string
  displayName?: string
}

export interface HarkRemoteImportRecord {
  accountId: string
  email: string
  displayName: string
  importedAt: number
}

export interface HarkMirrorGroup {
  id: string
  name: string
  /** Parent id; null for top level. Omit to leave the VPS tree alone (older callers). */
  parentId?: string | null
}

export interface HarkMirrorBot {
  email: string
  name: string
  groupId: string
}

export interface HarkMirrorRequest {
  url: string
  token: string
  groups: HarkMirrorGroup[]
  bots: HarkMirrorBot[]
  quotas?: WorkspaceMetadataQuota[]
  /** VPS group ids to delete once empty, chosen in the sync diff. */
  deleteGroupIds?: string[]
  /** One-click sync: import sessions only; the caller posts the metadata after its diff. */
  metadata?: boolean
  /** VPS groupsRev the plan read; a stale one is refused with a stale_rev error. */
  baseRev?: number
  /** Lowercase account handles locked for local-only use. */
  localLocks?: string[]
  replaceLocalUsage?: boolean
  /** Extra desktop-owned 本地使用中 marker groups to upsert on VPS. */
  localUsageGroups?: Array<{ id: string; name: string; parentId?: string | null; localUsage?: boolean; localLocked?: boolean; order?: number }>
  /** Extra bots to place into 本地使用中 groups on VPS (keyed by email handle). */
  localUsageBots?: Array<{ email: string; groupId: string }>
}

export interface HarkMirrorCounts {
  groupsCreated: number
  groupsRenamed: number
  botsMatched: number
  botsUpdated: number
  botsCreated: number
  botsUnmatched: number
}

export interface HarkMetadataResult {
  groups: number
  bots: number
  counts: HarkMirrorCounts | null
  /** VPS groupsRev after the patch, when it reports one. */
  groupsRev?: number
}

export interface HarkMirrorResult {
  accounts: number
  imported: number
  failed: number
  groups: number
  bots: number
  counts: HarkMirrorCounts | null
}

export interface HarkAuthStatus {
  accountId: string
  signedIn: boolean
  handle?: string
  displayName?: string
  hasProxy?: boolean
  /** The probe itself failed (network/proxy/timeout): says nothing about the session. */
  unavailable?: boolean
  /** Present when the session probe failed; carries the upstream status/code. */
  error?: { status?: number; code?: string; message: string }
}

export type HarkRpcRequest =
  | { accountId: string; op: 'authStatus' }
  | { accountId: string; op: 'getSession' }
  | { accountId: string; op: 'profile' }
  | { accountId: string; op: 'listConversations' }
  | { accountId: string; op: 'mainConversation'; timezone?: string }
  | { accountId: string; op: 'conversationStatus' }
  | { accountId: string; op: 'conversationMessages'; conversationId: string; before?: { id: string; createdAt: string } }
  | { accountId: string; op: 'createProject'; title?: string; timezone?: string }
  | { accountId: string; op: 'cancelReply'; conversationId: string }
  | { accountId: string; op: 'watchStatus'; intervalMs?: number; refreshTitles?: boolean; allowDowngrade?: boolean; hot?: boolean }
  | { accountId: string; op: 'unwatchStatus' }
  | { accountId: string; op: 'watchConversation'; conversationId: string }
  | { accountId: string; op: 'unwatchConversation'; conversationId?: string }
  | { accountId: string; op: 'concurrency' }
  | {
      accountId: string
      op: 'sendMessage'
      conversationId: string
      text: string
      timezone?: string
      attachments?: Array<{ name: string; mimeType: string; dataBase64: string }>
    }
  | {
      accountId: string
      op: 'pollReply'
      conversationId: string
      botId?: string
      responseMessageId?: string
      timezone?: string
      afterMessageCount?: number
      afterMessageIds?: string[]
      timeoutMs?: number
    }
  | {
      accountId: string
      op: 'downloadArtifact'
      url?: string
      fileId?: string
      name?: string
      requestId?: string
      preview?: boolean
    }
  | {
      accountId: string
      op: 'browserPreview'
      conversationId?: string
      requestId?: string
    }
  | {
      accountId: string
      op: 'call'
      method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
      path: string
      query?: Record<string, string | undefined>
      body?: unknown
    }

export type HarkRpcResponse =
  | { ok: true; data: unknown }
  | { ok: false; status: number; code?: string; message: string; body?: string }
