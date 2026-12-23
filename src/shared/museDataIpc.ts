// Muse events and renderer-safe account data views

import type { MuseMediaPartView, MuseOptionWidgetView, MuseRemoteImportRecord, MuseRichWidgetView, MuseSessionStatus, MuseToolCallView } from './museIpc'

export type MuseMainEvent =
  | { type: 'status'; status: MuseSessionStatus }
  /** The platform acknowledged the user message of the turn in flight. */
  | { type: 'sent'; accountId: string; conversationId?: string }
  | { type: 'approvals'; accountId: string; pending: unknown[] }
  | {
      type: 'stream'
      accountId: string
      conversationId?: string
      messageId: string
      text: string
      done: boolean
      widgets?: MuseOptionWidgetView[]
      richWidgets?: MuseRichWidgetView[]
      tools?: MuseToolCallView[]
      media?: MuseMediaPartView[]
    }
  | {
      type: 'activity'
      accountId: string
      activityCode: string
      activityText?: string
      activityEmoji?: string
      agentId?: string
      subagents?: number
      busy: boolean
      ctaLabel?: string
    }
  | {
      type: 'login'
      accountId: string
      signedIn: boolean
      handle?: string
      displayName?: string
      /** Set when the login window was closed before a session appeared. */
      windowClosed?: boolean
    }
  | { type: 'quota'; accountId: string; snapshot: MuseQuotaSnapshot }
  | { type: 'proxy-assign-progress'; probed: number; live: number; total: number; batch: number; removed: number; done: boolean }
  | { type: 'schedules'; accountId: string; schedules: MuseSchedule[] }
  | { type: 'invite'; accountId: string; snapshot: MuseInviteSnapshot }
  | { type: 'sessions'; accountId: string; sessions: MuseChatSessionView[] }
  | { type: 'files'; accountId: string; files: MuseFileEntryView[] }
  | { type: 'connectors'; accountId: string; connectors: MuseConnectorView[] }
  | { type: 'remoteImport'; account: MuseRemoteImportRecord }

export type MuseQuotaErrorCode = 'signed_out' | 'action_not_found' | 'parse' | 'http' | 'challenge' | 'timeout' | 'aborted'

/** Renderer-safe quota snapshot (no cookies/tokens). */
export interface MuseQuotaSnapshot {
  fetchedAt: number
  stale: boolean
  success: boolean
  subscription: MuseSubscriptionView | null
  error?: string
  errorCode?: MuseQuotaErrorCode
  errorStatus?: number
  inviteUsesRemaining?: number | null
}

export interface MuseSubscriptionView {
  tier: { tierId: string; name: string; tierCode: string; isPaid: boolean; rank: number }
  usage: { state: string; percentUsed: number; resetsAt: number | null; quotaStatus: string }
  statusSubtitle: string | null
  usageRowLabel: string | null
  usageRowValueLabel: string | null
  usageRowFooter: string | null
  billingSubtitle: string | null
  topupBalance: number | null
  topupTotal: number | null
  topupRowLabel: string | null
  topupRowValueLabel: string | null
  topupEligible: boolean | null
  entryPointCtaLabel: string | null
}

export interface MuseSchedule {
  id: string
  title: string
  scheduleKey: string
  timezone: string | null
  isHeartbeat: boolean
  mode: string | null
  enabled: boolean
  nextRunAtUtc: number | null
  cadenceLabel: string
}

export interface MuseTaskRun {
  id: string
  jobId: string
  status: string
  startedAtUtc: number | null
  finishedAtUtc: number | null
  title: string | null
}

/** Renderer-safe invite snapshot (may include code for copy — never log it). */
export interface MuseInviteSnapshot {
  fetchedAt: number
  inviteState: string
  title: string | null
  subtitle: string | null
  code: string | null
  inviteLink: string | null
  shareText: string | null
  maxUses: number | null
  useCount: number | null
  usesRemaining: number | null
  hasRedeemedInviteCode: boolean
  inviteCodeEntryAvailable: boolean
  reward: { title: string | null; body: string | null } | null
  redeemSubtitle: string | null
  redeemDisclaimer: string | null
  error?: string
}

export type MuseSessionMutation =
  | { op: 'archive' | 'unarchive' | 'pin' | 'unpin' | 'delete'; sessionId: string }
  | { op: 'rename'; sessionId: string; title: string }

export interface MuseHistoryMessageView {
  id: string
  role: 'user' | 'bot'
  text: string
  createdAt: number
  widgets?: MuseOptionWidgetView[]
  richWidgets?: MuseRichWidgetView[]
  tools?: MuseToolCallView[]
  media?: MuseMediaPartView[]
}

export interface MuseChatSessionView {
  id: string
  title: string
  pinned: boolean
  archived: boolean
  updatedAtMs: number | null
  createdAtMs: number | null
  preview: string | null
}

export interface MuseFileEntryView {
  id: string
  name: string
  kind: string
  path: string | null
  sizeBytes: number | null
  mimeType: string | null
  pinned: boolean
  updatedAtMs: number | null
  source: 'artifact' | 'library' | 'fs'
}

export interface MuseConnectorView {
  id: string
  name: string
  connected: boolean
  description?: string
}

export interface MuseConnectorConnectResult {
  ok: boolean
  /** Present when the user must finish OAuth in an external browser. */
  oauthUrl?: string
  message?: string
}
