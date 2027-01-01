import type { MuseAutoLoginRequest, MuseAutoLoginResult } from './museBatch'
import type {
  AccountExportRequest,
  AccountExportResult,
  AccountImportRequest,
  AccountImportResult
} from './accountExport'
import type {
  CreateWebViewRequest,
  MuseChatSessionView,
  MuseConnectorConnectResult,
  MuseConnectorView,
  MuseEnsureRequest,
  MuseFileEntryView,
  MuseHistoryMessageView,
  MuseInviteSnapshot,
  MuseMainEvent,
  MuseQuotaSnapshot,
  MuseRemoteImportRecord,
  MuseRemoteImportRequest,
  MuseRpcRequest,
  MuseSchedule,
  MuseSessionMutation,
  MuseSessionStatus,
  MuseTaskRun,
  MuseProxyView,
  MuseProxyConfigInput,
  MuseProxyPoolItemView,
  UpdateStatusEvent,
  WebViewBounds,
  WebViewInfo,
  GrokMainEvent,
  GrokOpenLoginRequest,
  GrokSetAccessTokenRequest,
  GrokAuthStatus,
  GrokAuthSessionPayload,
  GrokRpcRequest,
  GrokRpcResponse,
  HarkMainEvent,
  HarkOpenLoginRequest,
  HarkImportCredentialsRequest,
  HarkRemoteImportRequest,
  HarkRemoteImportRecord,
  HarkMirrorRequest,
  HarkMirrorResult,
  HarkMetadataResult,
  HarkAuthStatus,
  HarkRpcRequest,
  HarkRpcResponse,
  DotMainEvent,
  DotOpenLoginRequest,
  DotAuthStatus,
  DotImportCredentialsRequest,
  DotRpcRequest,
  DotRpcResponse,
  HermesAuthStatus,
  HermesConfigureRequest,
  HermesLocalDetection,
  HermesMainEvent,
  HermesRpcRequest,
  HermesRpcResponse,
  HeyMomoAuthStatus,
  HeyMomoConfigureRequest,
  HeyMomoMainEvent,
  HeyMomoRpcRequest,
  HeyMomoRpcResponse,
  AntigravityAuthStatus,
  AntigravityMainEvent,
  AntigravityOpenLoginRequest,
  AntigravityRpcRequest,
  AntigravityRpcResponse,
  AntigravitySendRequest,
  AntigravitySendResponse,
  SecurityVaultStatus,
  VaultStatusRequest
} from './ipc'
import type {
  MobileBridgeLiveEvent,
  MobileRelayCommand,
  MobileSyncStateView,
  MobileWorkspaceSnapshot
} from './mobileSync'
import type { ApiKeysBridge } from './apiKeys'
import type { SessionOriginsBridge } from './sessionOrigin'
import type { WorkspaceBridge } from './workspace'
import type { WorkspaceMetadataBridge } from './workspaceMetadata'
import type { AccountOpsBridge } from './accountOps'
import type { PortalBridge } from './workspacePortal'
import type {
  FleetPlan,
  FleetPlanRequest,
  FleetPullRequest,
  FleetRunReply,
  FleetRunRequest,
  FleetStatus,
  RemoteWorkspaceSnapshot
} from './fleet'

/** Controls embedded platform web sessions (Electron WebContentsView). */
export interface WebViewBridge {
  /** Create (or reuse) the view for a bot + account. Does not show it. */
  create(request: CreateWebViewRequest): Promise<WebViewInfo>
  /** Show the view over the given region; hides any other attached view. */
  attach(viewId: string, bounds: WebViewBounds): Promise<WebViewInfo>
  /** Update the attached view's bounds (fire-and-forget, safe to call often). */
  resize(viewId: string, bounds: WebViewBounds): void
  /** Hide the view but keep its page and session alive. */
  detach(viewId: string): Promise<void>
  /** Close the view's page and free its resources. */
  destroy(viewId: string): Promise<void>
  /** Wipe cookies/storage for an account partition (sign out). */
  clearPartition(accountId: string): Promise<void>
}

/**
 * Contract for the API the preload script exposes on `window.electron`.
 *
 * The renderer must treat it as optional: when it runs in a plain browser
 * (`npm run dev:web`) there is no preload and `window.electron` is undefined.
 */
export interface MuseBridge {
  getForbidDirect(): Promise<{ forbidDirect: boolean }>
  setForbidDirect(enabled: boolean): Promise<{ forbidDirect: boolean }>
  ensure(request: MuseEnsureRequest): Promise<MuseSessionStatus>
  rpc(request: MuseRpcRequest): Promise<unknown>
  status(accountId: string): Promise<MuseSessionStatus | null>
  onEvent(listener: (event: MuseMainEvent) => void): () => void
  /** Destroy the muse view and clear the account partition. */
  signOut(accountId: string): Promise<void>
  /**
   * Open a BrowserWindow that shares the account persist partition and loads
   * muse.ai. Cookies land automatically; the window closes when hatch_sess appears.
   */
  openLogin(request: MuseEnsureRequest): Promise<MuseSessionStatus>
  /** Close an unfinished login window and wipe the account partition. */
  cancelLogin(accountId: string): Promise<void>
  /** Batch import: email one-time-code login, code read from the inbox page. */
  autoLogin(request: MuseAutoLoginRequest): Promise<MuseAutoLoginResult>
  /** Registration service credential import. */
  remoteList(): Promise<MuseRemoteImportRecord[]>
  remoteImport(request: MuseRemoteImportRequest): Promise<MuseRemoteImportRecord>
  /** Show the hidden login window (manual checkpoint). False when none is open. */
  showLogin(accountId: string): Promise<boolean>
  getQuota(accountId: string): Promise<MuseQuotaSnapshot | null>
  refreshQuota(accountId: string): Promise<MuseQuotaSnapshot>
  getInvite(accountId: string): Promise<MuseInviteSnapshot | null>
  refreshInvite(accountId: string): Promise<MuseInviteSnapshot>
  redeemInvite(accountId: string, code: string): Promise<{ ok: boolean; message: string; openSettings?: boolean }>
  listSchedules(accountId: string): Promise<MuseSchedule[]>
  listScheduleRuns(accountId: string, jobId?: string): Promise<MuseTaskRun[]>
  runSchedule(accountId: string, jobId: string): Promise<unknown>
  deleteSchedule(accountId: string, jobId: string): Promise<unknown>
  listSessions(accountId: string): Promise<MuseChatSessionView[]>
  mutateSession(accountId: string, mutation: MuseSessionMutation): Promise<unknown>
  startSession(accountId: string): Promise<{ sessionId: string | null }>
  loadSessionHistory(accountId: string, sessionId: string): Promise<MuseHistoryMessageView[]>
  cancelChat(accountId: string, sessionId?: string): Promise<{ ok: true }>
  listFiles(accountId: string): Promise<MuseFileEntryView[]>
  listConnectors(accountId: string): Promise<MuseConnectorView[]>
  connectConnector(accountId: string, connectorId: string): Promise<MuseConnectorConnectResult>
  disconnectConnector(accountId: string, connectorId: string): Promise<{ ok: boolean; message?: string }>
  openExternal(url: string): Promise<{ ok: true }>
  openHttps(url: string): Promise<{ ok: true }>
  selectOption(request: {
    accountId: string
    conversationId: string
    hostMessageId: string
    selectedText: string
    optionIndex: number
    widget: import('./ipc').MuseOptionWidgetView
    sessionId?: string
  }): Promise<unknown>
  previewWorkspaceFile(
    accountId: string,
    path: string
  ): Promise<{ path: string; mimeType: string; dataBase64: string; byteLength: number }>
  uploadWorkspaceFile(
    accountId: string,
    args: { filename: string; mimeType: string; dataBase64: string }
  ): Promise<{ path: string; filename: string; mimeType: string }>
  getProxy(accountId: string): Promise<MuseProxyView>
  setProxy(accountId: string, config: MuseProxyConfigInput): Promise<MuseProxyView>
  testProxy(accountId: string, config?: MuseProxyConfigInput, platformId?: string): Promise<import('./ipc').MuseProxyTestResult>
  listProxyPool(): Promise<MuseProxyPoolItemView[]>
  importProxyPool(
    rawText: string,
    defaultMode?: Exclude<import('./ipc').MuseProxyMode, 'direct'>
  ): Promise<{ added: number; total: number; items: MuseProxyPoolItemView[] }>
  removeProxyPoolItem(id: string): Promise<MuseProxyPoolItemView[]>
  clearProxyPool(): Promise<MuseProxyPoolItemView[]>
  /** `keepIds`: accounts whose current slot is kept but who get no new one. */
  assignProxyPool(accountIds: string[], keepIds?: string[]): Promise<{ assignedCount: number; items: MuseProxyPoolItemView[] }>
  testProxyPool(ids?: string[]): Promise<Record<string, import('./ipc').MuseProxyTestResult>>
  /** Probe the pool and bind one free, working proxy to this account immediately; optionally reclaim a stale idle account's slot. */
  assignNextAvailableProxy(
    accountId: string,
    platformId?: string,
    reclaimAccountIds?: string[]
  ): Promise<import('./ipc').AssignNextProxyResult>
  subscribeProxyPool(
    url: string,
    defaultMode?: Exclude<import('./ipc').MuseProxyMode, 'direct'>
  ): Promise<{ format: string; total: number; imported: number; skipped: number; candidates: number; selected: number; rejected: { reason: string; count: number }[]; errors: string[]; maskedUrl: string }>
  listSubscriptionSources(): Promise<{
    subscriptions: { id: string; name: string; enabled: boolean; type: string }[]
    imported: { total: number; exported: number; http: number; socks5: number; with_auth: number }
  }>
  reimportProxyConfigs(
    nodes: { mode: Exclude<import('./ipc').MuseProxyMode, 'direct'>; host: string; port: number; username?: string; password?: string }[],
    accountIds: string[]
  ): Promise<{ pool: number; accounts: number }>
  getProxyPoolItemSecret(id: string): Promise<{ mode: Exclude<import('./ipc').MuseProxyMode, 'direct'>; host: string; port: number; username?: string; password?: string } | null>
  syncNodeMaint(): Promise<{ live: number }>
  syncProtocol(limit?: number): Promise<{ live: number }>
  syncUrPool(): Promise<import('./ipc').UrPoolSyncResult>
}

export interface UpdateBridge {
  check(): Promise<{ ok: true }>
  install(): Promise<{ ok: true }>
  version(): Promise<string>
  onEvent(listener: (event: UpdateStatusEvent) => void): () => void
}

export interface GrokBridge {
  /** Open Grok Bot PKCE login (embedded BrowserWindow by default, or OS browser when `openInBrowser: true`). */
  openLogin(request: GrokOpenLoginRequest): Promise<{ ok: true }>
  cancelLogin(accountId: string): Promise<{ ok: true }>
  /** Store a bearer token / cookie / JSON / API key for ConnectRPC. */
  setAccessToken(request: GrokSetAccessTokenRequest): Promise<GrokAuthStatus>
  clearAuth(accountId: string): Promise<GrokAuthStatus>
  authStatus(accountId: string): Promise<GrokAuthStatus>
  /** Hydrate renderer from main in-memory token store. */
  getSession(accountId: string): Promise<GrokAuthSessionPayload>
  /** ConnectRPC unary via main process (List/Send/Transcript/approvals) — avoids CORS. */
  rpc(request: GrokRpcRequest): Promise<GrokRpcResponse>
  onEvent(listener: (event: GrokMainEvent) => void): () => void
}


export interface HarkBridge {
  openLogin(request: HarkOpenLoginRequest): Promise<HarkAuthStatus>
  cancelLogin(accountId: string): Promise<HarkAuthStatus>
  authStatus(accountId: string): Promise<HarkAuthStatus>
  importCredentials(request: HarkImportCredentialsRequest): Promise<HarkAuthStatus>
  /** Accounts pushed by a registration machine through the REST API. */
  remoteList(): Promise<HarkRemoteImportRecord[]>
  remoteImport(request: HarkRemoteImportRequest): Promise<HarkRemoteImportRecord>
  /** Mirror local group names, bot names and assignments to a BotArk VPS. */
  mirrorWorkspace(request: HarkMirrorRequest): Promise<HarkMirrorResult>
  /** Push only group names, bot names and assignments; no session or credential is sent. */
  mirrorMetadata(request: HarkMirrorRequest): Promise<HarkMetadataResult>
  /** Pre-provisioned VPS target, so the panel needs no typing. */
  mirrorSettings(): Promise<{ url: string; token: string }>
  /** Read the remote workspace so the panel can diff accounts, names and groups. */
  mirrorPull(request?: FleetPullRequest): Promise<RemoteWorkspaceSnapshot>
  /** VPS group tree revision only, or null when the VPS cannot tell; the cheap pre-check for auto sync. */
  mirrorRev?(request?: FleetPullRequest): Promise<number | null>
  /** Read the gateway expansion plan. */
  fleetPlan(request: FleetPlanRequest): Promise<FleetPlan>
  /** Start one gateway expansion job. */
  fleetRun(request: FleetRunRequest): Promise<FleetRunReply>
  /** Read the progress of the latest gateway expansion job. */
  fleetStatus(): Promise<FleetStatus>
  clearAuth(accountId: string): Promise<HarkAuthStatus>
  rpc(request: HarkRpcRequest): Promise<HarkRpcResponse>
  onEvent(listener: (event: HarkMainEvent) => void): () => void
}

export interface DotBridge {
  openLogin(request: DotOpenLoginRequest): Promise<DotAuthStatus>
  cancelLogin(accountId: string): Promise<DotAuthStatus>
  authStatus(accountId: string): Promise<DotAuthStatus>
  importCredentials(request: DotImportCredentialsRequest): Promise<DotAuthStatus>
  clearAuth(accountId: string): Promise<DotAuthStatus>
  rpc(request: DotRpcRequest): Promise<DotRpcResponse>
  onEvent(listener: (event: DotMainEvent) => void): () => void
}

export interface HermesBridge {
  configure(request: HermesConfigureRequest): Promise<HermesAuthStatus>
  detectLocal(baseUrl?: string): Promise<HermesLocalDetection>
  authStatus(accountId: string): Promise<HermesAuthStatus>
  listAccounts(): Promise<HermesAuthStatus[]>
  clearAuth(accountId: string): Promise<HermesAuthStatus>
  rpc(request: HermesRpcRequest): Promise<HermesRpcResponse>
  onEvent(listener: (event: HermesMainEvent) => void): () => void
}

export interface AntigravityBridge {
  openLogin(request: AntigravityOpenLoginRequest): Promise<AntigravityAuthStatus>
  cancelLogin(accountId: string): Promise<void>
  clearAuth(accountId: string): Promise<void>
  authStatus(accountId: string): Promise<AntigravityAuthStatus>
  sendMessage(request: AntigravitySendRequest): Promise<AntigravitySendResponse>
  cancelRun(accountId: string): Promise<void>
  rpc(request: AntigravityRpcRequest): Promise<AntigravityRpcResponse>
  onEvent(listener: (event: AntigravityMainEvent) => void): () => void
}

export interface HeyMomoBridge {
  configure(request: HeyMomoConfigureRequest): Promise<HeyMomoAuthStatus>
  authStatus(accountId: string): Promise<HeyMomoAuthStatus>
  listAccounts(): Promise<HeyMomoAuthStatus[]>
  clearAuth(accountId: string): Promise<HeyMomoAuthStatus>
  rpc(request: HeyMomoRpcRequest): Promise<HeyMomoRpcResponse>
  onEvent(listener: (event: HeyMomoMainEvent) => void): () => void
}

export interface MobileSyncBridge {
  getState(): Promise<MobileSyncStateView>
  start(): Promise<MobileSyncStateView>
  stop(): Promise<MobileSyncStateView>
  rotatePairing(): Promise<MobileSyncStateView>
  setIncludeDirectCredentials(enabled: boolean): Promise<MobileSyncStateView>
  revokeDevice(deviceId: string): Promise<MobileSyncStateView>
  exportOfflineBundle(): Promise<
    | { canceled: true }
    | { canceled: false; filePath: string; transferKey: string; fingerprint: string }
  >
  pushSnapshot(snapshot: MobileWorkspaceSnapshot): void
  pushEvent(event: MobileBridgeLiveEvent): void
  onStateChanged(listener: (state: MobileSyncStateView) => void): () => void
  onCommand(listener: (command: MobileRelayCommand) => void): () => void
}

export interface VaultBridge {
  status(request?: VaultStatusRequest): Promise<SecurityVaultStatus>
  getSecret(key: string): Promise<string | null>
  setSecret(key: string, value: string): Promise<{ ok: boolean; encrypted: boolean; updatedAtMs: number }>
  deleteSecret(key: string): Promise<{ ok: true }>
  clearAll(): Promise<{ ok: true }>
  hardenPermissions(): Promise<{ repaired: number; status: SecurityVaultStatus }>
}

export interface FloatingBridge {
  /** Bring the main workspace window to the foreground, optionally opening a task. */
  focusMain(target?: import('./floatingTasks').FloatingTaskTarget): Promise<boolean>
  /** Receive task-open requests from the floating window. */
  onOpenTask(listener: (target: import('./floatingTasks').FloatingTaskTarget) => void): () => void
  /** Main workspace: hand the current task list to the floating window. */
  publishTasks(tasks: import('./floatingTasks').FloatingTask[]): void
  /** Floating window: the last published task list. */
  tasksSnapshot(): Promise<import('./floatingTasks').FloatingTask[]>
  /** Floating window: receive every published task list. */
  onTasks(listener: (tasks: import('./floatingTasks').FloatingTask[]) => void): () => void
}

export interface AccountExportBridge {
  exportAccounts(request: AccountExportRequest): Promise<AccountExportResult>
  /** Accounts in existingAccountIds are skipped; their credentials are never overwritten. */
  importAccounts(request: AccountImportRequest): Promise<AccountImportResult>
}

export interface BotHubBridge {
  /** Node-style platform string, e.g. "darwin", "win32", "linux". */
  readonly platform: string
  readonly versions: {
    readonly electron: string
    readonly chrome: string
    readonly node: string
  }
  readonly webViews: WebViewBridge
  readonly muse: MuseBridge
  readonly updates: UpdateBridge
  readonly grok: GrokBridge
  readonly hark: HarkBridge
  readonly dot: DotBridge
  readonly hermes: HermesBridge
  readonly antigravity: AntigravityBridge
  readonly heymomo: HeyMomoBridge
  readonly mobileSync?: MobileSyncBridge
  readonly apiKeys?: ApiKeysBridge
  /** 经 REST API 驱动过的会话 (界面标记用) */
  readonly sessionOrigins?: SessionOriginsBridge
  readonly vault?: VaultBridge
  readonly workspace?: WorkspaceBridge
  readonly workspacePortal?: PortalBridge
  readonly workspaceMetadata?: WorkspaceMetadataBridge
  readonly accountOps?: AccountOpsBridge
  readonly accountExport?: AccountExportBridge
  readonly floating?: FloatingBridge
}
