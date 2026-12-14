// Dot channels and RPC shapes

import type { MuseMediaPartView, MuseRichWidgetView, MuseToolCallView } from './museIpc'

export const DOT_CHANNELS = {
  openLogin: 'bothub:dot:open-login',
  cancelLogin: 'bothub:dot:cancel-login',
  authStatus: 'bothub:dot:auth-status',
  importCredentials: 'bothub:dot:import-credentials',
  clearAuth: 'bothub:dot:clear-auth',
  rpc: 'bothub:dot:rpc',
  event: 'bothub:dot:event'
} as const

export type DotMainEvent =
  /** The room message of the send in flight was posted. */
  | { type: 'sent'; accountId: string }
  | {
      type: 'login'
      accountId: string
      signedIn: true
      handle?: string
      displayName?: string
      planType?: string
      chatgptAccountId?: string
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
      dotId?: string
      messageId: string
      text: string
      done: boolean
      stillBusy?: boolean
      tools?: MuseToolCallView[]
      media?: MuseMediaPartView[]
      richWidgets?: MuseRichWidgetView[]
    }
  | {
      type: 'activity'
      accountId: string
      activityCode: string
      activityText?: string
      activityEmoji?: string
      busy: boolean
    }

export interface DotOpenLoginRequest {
  accountId: string
}

export interface DotAuthStatus {
  accountId: string
  signedIn: boolean
  handle?: string
  displayName?: string
  planType?: string
  chatgptAccountId?: string
  activeDotId?: string
  roomId?: string
  threadId?: string
  mode?: 'dot' | 'native'
  model?: string
  effort?: string
  hasRefreshToken?: boolean
  expiresAtMs?: number
  updatedAt?: number
  hasProxy?: boolean
  migration?: {
    goalCopied: boolean
    memoriesCopied: number
  }
}

export interface DotImportCredentialsRequest {
  accountId: string
  /** Raw ChatGPT access_token (eyJ...), refresh_token (rt_...), or JSON (auth.json / session JSON). */
  rawInput: string
  refreshToken?: string
  chatgptAccountId?: string
  proxyUrl?: string
  /** Optional source accountId to migrate Dot goal & memory from when replacing credentials. */
  migrateDataFromAccountId?: string
}

export type DotRpcRequest =
  | { accountId: string; op: 'authStatus' }
  | { accountId: string; op: 'listStoredAccounts' }
  | { accountId: string; op: 'listDots'; ensureDefault?: boolean }
  | { accountId: string; op: 'createDot'; displayName?: string; color?: string }
  | { accountId: string; op: 'getDot'; dotId: string }
  | { accountId: string; op: 'deleteDot'; dotId: string }
  | { accountId: string; op: 'selectDot'; dotId: string; botId?: string }
  | { accountId: string; op: 'pauseRuntime'; dotId?: string }
  | { accountId: string; op: 'resumeRuntime'; dotId?: string }
  | { accountId: string; op: 'cancelTurn'; dotId?: string }
  | { accountId: string; op: 'listThreads'; dotId?: string }
  | {
      accountId: string
      op: 'listRoomMessages'
      roomId?: string
      dotId?: string
      limit?: number
      after?: string
    }
  | {
      accountId: string
      op: 'sendMessage'
      botId?: string
      dotId?: string
      roomId?: string
      text: string
      mode?: 'dot' | 'native'
      model?: string
      effort?: string
      attachments?: Array<{ name: string; mimeType: string; dataBase64: string }>
    }
  | {
      accountId: string
      op: 'setMode'
      mode: 'dot' | 'native'
      model?: string
      effort?: string
    }
  | { accountId: string; op: 'rateLimits' }
  | { accountId: string; op: 'listModels' }
  | { accountId: string; op: 'listLibrary'; limit?: number }
  | {
      accountId: string
      op: 'downloadFile'
      url?: string
      downloadUrl?: string
      fileId?: string
      roomId?: string
      name?: string
    }
  | { accountId: string; op: 'createPage'; title: string; layout?: 'document' | 'spatial' }
  | { accountId: string; op: 'deletePage'; pageId: string }
  | { accountId: string; op: 'getGoal'; threadId?: string }
  | { accountId: string; op: 'setGoal'; threadId?: string; goal: string }
  | { accountId: string; op: 'clearGoal'; threadId?: string }
  | {
      accountId: string
      op: 'exportMemory'
      mode?: 'fast' | 'deep'
      dotId?: string
      roomId?: string
    }
  | {
      accountId: string
      op: 'importMemory'
      markdown: string
      goal?: string
      botId?: string
      dotId?: string
      roomId?: string
    }
  | {
      accountId: string
      op: 'call'
      method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
      path: string
      query?: Record<string, string | undefined>
      body?: unknown
    }

export type DotRpcResponse =
  | { ok: true; data: unknown }
  | { ok: false; status: number; code?: string; message: string; body?: string }
