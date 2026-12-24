// Muse channels, requests and widget views

import type { WebViewBounds } from './appIpc'

export const MUSE_CHANNELS = {
  ensure: 'bothub:muse:ensure',
  rpc: 'bothub:muse:rpc',
  status: 'bothub:muse:status',
  event: 'bothub:muse:event',
  signOut: 'bothub:muse:sign-out',
  /** Open a same-partition BrowserWindow for interactive muse.ai login. */
  openLogin: 'bothub:muse:open-login',
  /** Close an unfinished login window and wipe its partition. */
  cancelLogin: 'bothub:muse:cancel-login',
  /** Batch import: drive email one-time-code login in a hidden login window. */
  autoLogin: 'bothub:muse:auto-login',
  /** Registration service credential import. */
  remoteImport: 'bothub:muse:remote-import',
  remoteList: 'bothub:muse:remote-list',
  /** Reveal a hidden (auto) login window for a manual checkpoint. */
  showLogin: 'bothub:muse:show-login',
  getQuota: 'bothub:muse:quota:get',
  refreshQuota: 'bothub:muse:quota:refresh',
  getInvite: 'bothub:muse:invite:get',
  refreshInvite: 'bothub:muse:invite:refresh',
  redeemInvite: 'bothub:muse:invite:redeem',
  listSchedules: 'bothub:muse:schedules:list',
  listScheduleRuns: 'bothub:muse:schedules:runs',
  runSchedule: 'bothub:muse:schedules:run',
  deleteSchedule: 'bothub:muse:schedules:delete',
  listSessions: 'bothub:muse:sessions:list',
  mutateSession: 'bothub:muse:sessions:mutate',
  listFiles: 'bothub:muse:files:list',
  listConnectors: 'bothub:muse:connectors:list',
  connectConnector: 'bothub:muse:connectors:connect',
  disconnectConnector: 'bothub:muse:connectors:disconnect',
  /** Open https://muse.ai URL in the system browser (Upgrade CTA). */
  openExternal: 'bothub:muse:open-external',
  /** Open any https URL (connector OAuth). */
  openHttps: 'bothub:muse:open-https',
  /** Cancel generation (chat.cancel). */
  cancelChat: 'bothub:muse:chat:cancel',
  /** Start a new session (session.start) or load chat.history for a session. */
  startSession: 'bothub:muse:sessions:start',
  loadSessionHistory: 'bothub:muse:sessions:history',
  /** Tap Muse option widget (Kai/Juno). */
  selectOption: 'bothub:muse:select-option',
  /** fs.raw preview for workspace image/file paths. */
  previewWorkspaceFile: 'bothub:muse:files:preview',
  /** Chunked fs.write eager upload → file_ref path. */
  uploadWorkspaceFile: 'bothub:muse:files:upload',
  getProxy: 'bothub:muse:proxy:get',
  getForbidDirect: 'bothub:muse:proxy:forbid-direct:get',
  setForbidDirect: 'bothub:muse:proxy:forbid-direct:set',
  setProxy: 'bothub:muse:proxy:set',
  testProxy: 'bothub:muse:proxy:test',
  listProxyPool: 'bothub:muse:proxy-pool:list',
  importProxyPool: 'bothub:muse:proxy-pool:import',
  removeProxyPoolItem: 'bothub:muse:proxy-pool:remove',
  clearProxyPool: 'bothub:muse:proxy-pool:clear',
  assignProxyPool: 'bothub:muse:proxy-pool:assign',
  testProxyPool: 'bothub:muse:proxy-pool:test',
  assignNextAvailableProxy: 'bothub:muse:proxy-pool:assign-next',
  subscribeProxyPool: 'bothub:muse:proxy-pool:subscribe',
  listSubscriptionSources: 'bothub:muse:proxy-pool:subscription-sources',
  reimportProxyConfigs: 'bothub:muse:proxy-pool:reimport',
  getProxyPoolItemSecret: 'bothub:muse:proxy-pool:item-secret',
  syncNodeMaint: 'bothub:muse:proxy-pool:sync-node-maint',
  syncProtocol: 'bothub:muse:proxy-pool:sync-protocol',
  syncUrPool: 'bothub:muse:proxy-pool:sync-ur-pool'
} as const

export interface MuseEnsureRequest {
  botId: string
  accountId: string
  /** When true, attach/show the view for interactive login. */
  show?: boolean
  bounds?: WebViewBounds
}

export interface MuseRemoteCookie {
  name: string
  value: string
  domain?: string
  path?: string
  expires?: number
  secure?: boolean
  httpOnly?: boolean
  sameSite?: string
}

export interface MuseRemoteImportRequest {
  accountId?: string
  email: string
  inboxUrl: string
  displayName?: string
  status?: string
  jobId?: string
  cookies?: MuseRemoteCookie[]
}

export interface MuseRemoteImportRecord {
  accountId: string
  email: string
  inboxUrl: string
  displayName: string
  status: string
  importedAt: number
  jobId?: string
}

export interface MuseRpcRequest {
  accountId: string
  method: string
  params?: unknown
  /** BotHub conversation/bot id — used to emit progressive stream events for chat.stream. */
  conversationId?: string
}

export interface MuseSessionStatus {
  accountId: string
  signedIn: boolean
  ready: boolean
  hook: 'sendRequest' | 'dom' | 'none'
  url: string
  pendingApprovals: number
  /** Connection lifecycle for UI: connecting → waking-vm → ready. */
  phase?: MuseConnectionPhase
  /** Human-readable detail for the current phase. */
  phaseDetail?: string
}

export type MuseConnectionPhase = 'signed-out' | 'connecting' | 'hydrating' | 'waking-vm' | 'reloading' | 'ready'


/** Renderer-safe option chip widget (onboarding Kai/Juno, etc.). */
export interface MuseToolCallView {
  id: string
  name: string
  toolType?: string
  status: 'running' | 'completed' | 'errored'
  summary?: string
  /** Latest specific step when the summary is a generic line. */
  lastStep?: string
  /** Lines shown when the chip is expanded (recent steps, status, result). */
  details?: string[]
  /** Time of the last progress line, epoch ms. */
  stepAt?: number
}

export interface MuseMediaPartView {
  kind: 'image' | 'file'
  path: string
  name?: string
  imageId?: string
  mimeType?: string
}

export type MuseRichWidgetView =
  | {
      kind: 'shopping_results' | 'shopping_results_v2'
      widgetId: string
      products: Array<{ name: string; url?: string; imageUrl?: string; price?: string; retailer?: string }>
    }
  | {
      kind: 'shopping_cart'
      widgetId: string
      retailerName?: string
      subtotal?: string
      items: Array<{ id: string; name: string; quantity: number; imageUrl?: string; linePrice?: string }>
    }
  | {
      kind: 'local_map'
      widgetId: string
      html?: string
      places: Array<{ id: string; name: string; latitude: number; longitude: number; category?: string }>
    }
  | {
      kind: 'marketplace_map'
      widgetId: string
      listings: Array<{
        id: string
        name: string
        url?: string
        price?: string
        imageUrl?: string
        latitude?: number
        longitude?: number
      }>
    }
  | { kind: 'html'; widgetId: string; html: string; downloadable?: boolean }
  | { kind: 'slides'; widgetId: string; label: string; path?: string; slug: string }
  | {
      kind: 'image_options'
      widgetId: string
      images: Array<{ path: string; imageId?: string }>
      multiSelect?: boolean
      selectedPath?: string | null
      selectedIndices?: number[]
      baseVersion: number
    }
  | {
      kind: 'text_with_button'
      widgetId: string
      text: string
      buttons: Array<{ label: string; actionText?: string; url?: string; command?: string }>
    }
  | {
      kind: 'generic_list'
      widgetId: string
      title?: string
      items: Array<{ id: string; title: string; subtitle?: string; sendText?: string; url?: string }>
    }
  | {
      kind: 'voice_options'
      widgetId: string
      voices: Array<{ id: string; name: string; description?: string; selected?: boolean }>
    }
  | {
      kind: 'markdown'
      widgetId: string
      title?: string
      markdown: string
      path?: string
    }
  | {
      kind: 'hotel_results'
      widgetId: string
      hotels: Array<{ name: string; price?: string; rating?: string; url?: string; imageUrl?: string; location?: string }>
    }
  | {
      kind: 'idea_cards'
      widgetId: string
      cards: Array<{ id: string; title: string; subtitle?: string; prompt?: string }>
    }
  | {
      kind: 'grok_form'
      widgetId: string
      formKind: 'user-form' | 'secret-request' | 'messaging-card'
      entryId: string
      cardVersion?: number
      title?: string
      subtitle?: string
      fields: Array<{
        id: string
        label: string
        type?: string
        required?: boolean
        placeholder?: string
        secret?: boolean
        options?: Array<{ id: string; label: string }>
      }>
      submitted?: boolean
    }

export interface MuseOptionWidgetView {
  kind: 'option'
  widgetId: string
  options: string[]
  /** Parallel wire values when option value differs from display label (e.g. Grok RespondGrokBotWidget). */
  optionValues?: string[]
  /** Transcript entry id or card id backing this widget. */
  entryId?: string
  /** Optional card version for GrokBotMessagingCard (AnswerGrokBotMessagingCard). */
  cardVersion?: number
  /** Subtype hint ('widget' | 'messaging-card'). */
  widgetSource?: 'muse' | 'grok-widget' | 'grok-card'
  buttonStyle: 'dotted_lines' | 'center_aligned_filled'
  customInputPlaceholder?: string
  selectedText?: string | null
  baseVersion: number
}


export type MuseProxyMode = 'direct' | 'http' | 'https' | 'socks5' | 'socks5h'

/** Renderer-safe proxy view (password never returned). */
export interface MuseProxyView {
  mode: MuseProxyMode
  host?: string
  port?: number
  username?: string
  hasPassword: boolean
}

export interface MuseProxyConfigInput {
  mode: MuseProxyMode
  host?: string
  port?: number
  username?: string
  /** Empty string keeps previous password when hasPassword. */
  password?: string
}

export interface MuseProxyTestResult {
  ok: boolean
  /** Round-trip latency in milliseconds when reachable. */
  latencyMs?: number
  /** HTTP status received from the probe endpoint. */
  statusCode?: number
  /** Detected egress IP when returned by the probe endpoint. */
  exitIp?: string
  /** Detected 2-letter country/region code (e.g. US, JP, SG). */
  country?: string
  /** Concise error reason when `ok === false`. */
  error?: string
  /** Timestamp (epoch ms) when the check finished. */
  checkedAt: number
}

export interface MuseProxyPoolItemView {
  id: string
  mode: Exclude<MuseProxyMode, 'direct'>
  host: string
  port: number
  username?: string
  hasPassword: boolean
  assignedAccountId?: string
  /** Shared load-balance endpoint: many accounts may use it at the same time. */
  shared?: boolean
}

/** Outcome of a single-account "assign next available proxy" action. */
export type AssignNextProxyResult =
  | {
      assigned: true
      view: MuseProxyView
      probed: number
      removed: number
      blocked?: number
      /** Account whose idle slot was reclaimed to satisfy this assignment. */
      reclaimedFrom?: string
    }
  | { assigned: false; probed: number; removed: number; blocked?: number }

export interface UrPoolSyncResult {
  configured: boolean
  url: string
  imported: number
  total: number
  selected: number
  errors: string[]
}
