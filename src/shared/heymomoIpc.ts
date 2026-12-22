// Hey Momo channels and RPC shapes

export const HEYMOMO_CHANNELS = {
  configure: 'bothub:heymomo:configure',
  authStatus: 'bothub:heymomo:auth-status',
  listAccounts: 'bothub:heymomo:list-accounts',
  clearAuth: 'bothub:heymomo:clear-auth',
  rpc: 'bothub:heymomo:rpc',
  event: 'bothub:heymomo:event'
} as const

export interface HeyMomoConfigureRequest {
  accountId: string
  /** Browser cookie header: momo_session=...; neo_session=... */
  cookie: string
  displayName?: string
}

export interface HeyMomoAuthStatus {
  accountId: string
  signedIn: boolean
  handle?: string
  displayName?: string
  setup?: string
  aiConsent?: boolean
  betaGate?: boolean
  error?: string
}

export type HeyMomoMainEvent =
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
    }
  | {
      type: 'stream'
      accountId: string
      conversationId?: string
      messageId: string
      text: string
      done: boolean
    }
  | {
      type: 'activity'
      accountId: string
      activityCode: string
      activityText?: string
      busy: boolean
    }

export type HeyMomoRpcRequest =
  | { accountId: string; op: 'tokens' }
  | { accountId: string; op: 'joinBeta' }
  | { accountId: string; op: 'sendMessage'; botId?: string; text: string }

export type HeyMomoRpcResponse =
  | { ok: true; data: unknown }
  | { ok: false; status: number; code?: string; message: string }
