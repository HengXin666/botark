// Grok channels and RPC shapes

import type { MuseMediaPartView, MuseOptionWidgetView, MuseRichWidgetView, MuseToolCallView } from './museIpc'

export const GROK_CHANNELS = {
  openLogin: 'bothub:grok:open-login',
  cancelLogin: 'bothub:grok:cancel-login',
  setAccessToken: 'bothub:grok:set-access-token',
  clearAuth: 'bothub:grok:clear-auth',
  authStatus: 'bothub:grok:auth-status',
  getSession: 'bothub:grok:get-session',
  rpc: 'bothub:grok:rpc',
  event: 'bothub:grok:event'
} as const

export type GrokMainEvent =
  | {
      type: 'auth'
      accountId: string
      signedIn: true
      /** Kept optional for backward compatibility; main no longer needs to leak raw tokens to renderer. */
      accessToken?: string
      accountSlot?: string
      teamId?: string
      machineId?: string
    }
  | { type: 'auth'; accountId: string; signedIn: false; windowClosed?: boolean }
  | {
      type: 'stream'
      accountId: string
      conversationId?: string
      agentId: string
      sessionId?: string
      messageId: string
      text: string
      done: boolean
      widgets?: MuseOptionWidgetView[]
      tools?: MuseToolCallView[]
      media?: MuseMediaPartView[]
      richWidgets?: MuseRichWidgetView[]
    }
  | {
      type: 'activity'
      accountId: string
      agentId: string
      sessionId?: string
      busy: boolean
      isComposing?: boolean
      hasRunningSubagents?: boolean
      activityCode: string
      activityText?: string
      activityEmoji?: string
    }
  | {
      type: 'approvals'
      accountId: string
      agentId?: string
      pending: unknown[]
    }
  | {
      type: 'roster_changed'
      accountId: string
      kind: string
      agentId: string
      agent?: Record<string, unknown>
    }
  | {
      type: 'turn_failed'
      accountId: string
      agentId: string
      sessionId?: string
      turnId?: string
      code: string
      summary: string
    }
  | {
      type: 'box_state'
      accountId: string
      state: Record<string, unknown>
    }
  | {
      type: 'page_changed'
      accountId: string
      storeId: string
      canvasId?: string
      documentId: string
      title: string
      contentChanged?: boolean
    }
  | {
      type: 'message_deleted'
      accountId: string
      agentId: string
      sessionId?: string
      messageIds: string[]
    }

export interface GrokOpenLoginRequest {
  accountId: string
  /** When true, opens the PKCE authorization link in the OS default browser instead of an embedded window. */
  openInBrowser?: boolean
}

export interface GrokSetAccessTokenRequest {
  accountId: string
  /** Accepts Bearer accessToken, Cursor user API key (exchanged via /auth/exchange_user_api_key), or JSON {accessToken, refreshToken, xaiAccessToken, ...}. */
  accessToken: string
  refreshToken?: string
  accountSlot?: string
  teamId?: string
  machineId?: string
}

export interface GrokAuthStatus {
  accountId: string
  signedIn: boolean
  accountSlot?: string
  teamId?: string
  machineId?: string
  hasRefreshToken?: boolean
  authKind?: 'cursor' | 'xai' | 'web'
  hasProxy?: boolean
}

/** In-memory session hydrate for renderer (never needs raw Bearer token). */
export interface GrokAuthSessionPayload {
  accountId: string
  signedIn: boolean
  accessToken?: string
  accountSlot?: string
  teamId?: string
  machineId?: string
  hasRefreshToken?: boolean
  authKind?: 'cursor' | 'xai' | 'web'
}

export type GrokServiceId = 'grokbot' | 'sandbox' | 'agentstore' | 'dashboard' | 'ai'

/** Renderer → main ConnectRPC unary & streaming orchestration (avoids api2 CORS). */
export type GrokRpcRequest =
  | {
      accountId: string
      timeZone?: string
      op: 'listAgents'
      role?: string
      includeTeamAgents?: boolean
    }
  | {
      accountId: string
      timeZone?: string
      op: 'listAgentStatuses'
      agentIds?: string[]
    }
  | {
      accountId: string
      timeZone?: string
      op: 'ensureWatch'
      agentIds?: string[]
      conversationMap?: Record<string, string | string[]>
    }
  | {
      accountId: string
      timeZone?: string
      op: 'stopWatch'
    }
  | {
      accountId: string
      timeZone?: string
      op: 'listApprovals'
      agentId?: string
    }
  | {
      accountId: string
      timeZone?: string
      op: 'sendUserMessage'
      agentId: string
      messageId: string
      text: string
      sessionId?: string
      machineId?: string
      sentAtMs?: number
      replyToId?: string
      replyQuote?: string
      attachmentPaths?: string[]
      attachmentNames?: string[]
      attachments?: Array<{ name: string; mimeType: string; dataBase64: string; size?: number }>
    }
  | {
      accountId: string
      timeZone?: string
      op: 'uploadAttachment'
      agentId: string
      sessionId?: string
      fileName: string
      mimeType?: string
      dataBase64: string
    }
  | {
      accountId: string
      timeZone?: string
      op: 'resolveAttachmentReads'
      agentId: string
      sessionId?: string
      paths: string[]
    }
  | {
      accountId: string
      timeZone?: string
      op: 'downloadAttachment'
      agentId?: string
      sessionId?: string
      path?: string
      url?: string
      storeId?: string
      documentId?: string
      groupChatId?: string
      name?: string
    }
  | {
      accountId: string
      timeZone?: string
      op: 'uploadAgentFile'
      agentId: string
      fileName: string
      contentType?: string
      dataBase64: string
    }
  | {
      accountId: string
      timeZone?: string
      op: 'respondWidget'
      agentId: string
      entryId: string
      value: string
      sessionId?: string
    }
  | {
      accountId: string
      timeZone?: string
      op: 'dismissWidget'
      agentId: string
      entryId: string
      sessionId?: string
    }
  | {
      accountId: string
      timeZone?: string
      op: 'answerMessagingCard'
      cardId: string
      version: number
      answer: 'APPROVE' | 'DENY' | 'CHOOSE' | 'SUBMIT' | 'ALWAYS' | 'ESCALATE' | number
      optionId?: string
      values?: Record<string, string>
    }
  | {
      accountId: string
      timeZone?: string
      op: 'submitUserForm'
      agentId: string
      entryId: string
      values: Record<string, string>
      sessionId?: string
      saveToVault?: boolean
    }
  | {
      accountId: string
      timeZone?: string
      op: 'submitSecret'
      agentId: string
      entryId: string
      value: string
      sessionId?: string
    }
  | {
      accountId: string
      timeZone?: string
      op: 'reactMessage'
      agentId: string
      entryId: string
      emoji: string
      sessionId?: string
    }
  | {
      accountId: string
      timeZone?: string
      op: 'searchTranscripts'
      query: string
      target?: 'MESSAGES' | 'FILES'
      agentId?: string
      limit?: number
      continuation?: string
    }
  | {
      accountId: string
      timeZone?: string
      op: 'exportRecipe'
      agentId: string
    }
  | {
      accountId: string
      timeZone?: string
      op: 'importRecipe'
      recipeJson: string
      nameOverride?: string
    }
  | {
      accountId: string
      timeZone?: string
      op: 'getSendStatus'
      agentId: string
      messageId: string
      sessionId?: string
    }
  | {
      accountId: string
      timeZone?: string
      op: 'listTranscriptEntries'
      agentId: string
      sessionId?: string
      limit?: number
      beforeSeq?: string
    }
  | {
      accountId: string
      timeZone?: string
      op: 'watchUntilReply'
      agentId: string
      conversationId?: string
      sessionId?: string
      afterUpdatedSeq?: string
      afterMessageId?: string
      timeoutMs?: number
    }
  | {
      accountId: string
      timeZone?: string
      op: 'call'
      service?: GrokServiceId
      method: string
      params?: Record<string, unknown>
    }
  | {
      accountId: string
      timeZone?: string
      op: 'resolveAutoReview'
      agentId: string
      requestId: string
      resolution: number
      sessionId?: string
      approvalPlatform?: string
      approvedCommand?: string
    }
  | {
      accountId: string
      timeZone?: string
      op: 'resolveLocalTool'
      agentId: string
      entryId?: string
      requestId: string
      resolution: number
      sessionId?: string
    }
  | {
      accountId: string
      timeZone?: string
      op: 'resolveConnectorGrant'
      agentId: string
      entryId?: string
      requestId: string
      resolution: number
      sessionId?: string
    }
  | {
      accountId: string
      timeZone?: string
      op: 'resolveVirtualCard'
      agentId: string
      entryId: string
      requestId: string
      resolution: number
      paymentMethodId?: string
    }

export type GrokRpcResponse =
  | { ok: true; data: unknown }
  | { ok: false; status: number; code?: string; message: string; body?: string }
