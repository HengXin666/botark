import { contextBridge, ipcRenderer } from 'electron'
import type { BotHubBridge } from '@shared/bridge'
import {
  ANTIGRAVITY_CHANNELS,
  DOT_CHANNELS,
  GROK_CHANNELS,
  HARK_CHANNELS,
  HERMES_CHANNELS,
  HEYMOMO_CHANNELS,
  MUSE_CHANNELS,
  UPDATE_CHANNELS,
  VAULT_CHANNELS,
  WEB_VIEW_CHANNELS,
  type AntigravityMainEvent,
  type DotMainEvent,
  type GrokMainEvent,
  type HarkMainEvent,
  type HermesMainEvent,
  type HeyMomoMainEvent,
  type MuseMainEvent,
  type UpdateStatusEvent
} from '@shared/ipc'
import {
  MOBILE_SYNC_CHANNELS,
  type MobileRelayCommand,
  type MobileSyncStateView
} from '@shared/mobileSync'
import {
  API_KEY_CHANNELS,
  type ApiKeyAuditEntry,
  type ApiKeyCreateResult,
  type ApiKeyView
} from '@shared/apiKeys'
import { SESSION_ORIGIN_CHANNELS, type SessionOrigin } from '@shared/sessionOrigin'
import { WORKSPACE_CHANNEL } from '@shared/workspace'
import { ACCOUNT_EXPORT_CHANNELS } from '@shared/accountExport'
import {
  ACCOUNT_OPS_CHANNELS,
  type AccountOp,
  type AccountOpsApply,
  type AccountSyncStatus
} from '@shared/accountOps'
import { WORKSPACE_PORTAL_CHANNEL } from '@shared/workspacePortal'
import {
  FLOATING_TASK_FOCUS_CHANNEL,
  FLOATING_TASK_OPEN_CHANNEL,
  FLOATING_TASKS_PUBLISH_CHANNEL,
  FLOATING_TASKS_SNAPSHOT_CHANNEL,
  FLOATING_TASKS_UPDATE_CHANNEL,
  type FloatingTask,
  type FloatingTaskTarget
} from '@shared/floatingTasks'

const bridge: BotHubBridge = {
  platform: process.platform,
  versions: {
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node ?? ''
  },
  webViews: {
    create: (request) => ipcRenderer.invoke(WEB_VIEW_CHANNELS.create, request),
    attach: (viewId, bounds) => ipcRenderer.invoke(WEB_VIEW_CHANNELS.attach, viewId, bounds),
    resize: (viewId, bounds) => ipcRenderer.send(WEB_VIEW_CHANNELS.resize, viewId, bounds),
    detach: (viewId) => ipcRenderer.invoke(WEB_VIEW_CHANNELS.detach, viewId),
    destroy: (viewId) => ipcRenderer.invoke(WEB_VIEW_CHANNELS.destroy, viewId),
    clearPartition: (accountId) => ipcRenderer.invoke(WEB_VIEW_CHANNELS.clearPartition, accountId)
  },
  muse: {
    getForbidDirect: () => ipcRenderer.invoke(MUSE_CHANNELS.getForbidDirect),
    setForbidDirect: (enabled: boolean) => ipcRenderer.invoke(MUSE_CHANNELS.setForbidDirect, enabled),
    ensure: (request) => ipcRenderer.invoke(MUSE_CHANNELS.ensure, request),
    rpc: (request) => ipcRenderer.invoke(MUSE_CHANNELS.rpc, request),
    status: (accountId) => ipcRenderer.invoke(MUSE_CHANNELS.status, accountId),
    onEvent: (listener) => {
      const handler = (_event: unknown, payload: MuseMainEvent) => listener(payload)
      ipcRenderer.on(MUSE_CHANNELS.event, handler)
      return () => ipcRenderer.removeListener(MUSE_CHANNELS.event, handler)
    },
    signOut: (accountId) => ipcRenderer.invoke(MUSE_CHANNELS.signOut, accountId),
    openLogin: (request) => ipcRenderer.invoke(MUSE_CHANNELS.openLogin, request),
    cancelLogin: (accountId) => ipcRenderer.invoke(MUSE_CHANNELS.cancelLogin, accountId),
    autoLogin: (request) => ipcRenderer.invoke(MUSE_CHANNELS.autoLogin, request),
    remoteList: () => ipcRenderer.invoke(MUSE_CHANNELS.remoteList),
    remoteImport: (request) => ipcRenderer.invoke(MUSE_CHANNELS.remoteImport, request),
    showLogin: (accountId) => ipcRenderer.invoke(MUSE_CHANNELS.showLogin, accountId),
    getQuota: (accountId) => ipcRenderer.invoke(MUSE_CHANNELS.getQuota, accountId),
    refreshQuota: (accountId) => ipcRenderer.invoke(MUSE_CHANNELS.refreshQuota, accountId),
    getInvite: (accountId) => ipcRenderer.invoke(MUSE_CHANNELS.getInvite, accountId),
    refreshInvite: (accountId) => ipcRenderer.invoke(MUSE_CHANNELS.refreshInvite, accountId),
    redeemInvite: (accountId, code) => ipcRenderer.invoke(MUSE_CHANNELS.redeemInvite, accountId, code),
    listSchedules: (accountId) => ipcRenderer.invoke(MUSE_CHANNELS.listSchedules, accountId),
    listScheduleRuns: (accountId, jobId) =>
      ipcRenderer.invoke(MUSE_CHANNELS.listScheduleRuns, accountId, jobId),
    runSchedule: (accountId, jobId) => ipcRenderer.invoke(MUSE_CHANNELS.runSchedule, accountId, jobId),
    deleteSchedule: (accountId, jobId) =>
      ipcRenderer.invoke(MUSE_CHANNELS.deleteSchedule, accountId, jobId),
    listSessions: (accountId) => ipcRenderer.invoke(MUSE_CHANNELS.listSessions, accountId),
    mutateSession: (accountId, mutation) =>
      ipcRenderer.invoke(MUSE_CHANNELS.mutateSession, accountId, mutation),
    startSession: (accountId) => ipcRenderer.invoke(MUSE_CHANNELS.startSession, accountId),
    loadSessionHistory: (accountId, sessionId) =>
      ipcRenderer.invoke(MUSE_CHANNELS.loadSessionHistory, accountId, sessionId),
    cancelChat: (accountId, sessionId) =>
      ipcRenderer.invoke(MUSE_CHANNELS.cancelChat, accountId, sessionId),
    listFiles: (accountId) => ipcRenderer.invoke(MUSE_CHANNELS.listFiles, accountId),
    listConnectors: (accountId) => ipcRenderer.invoke(MUSE_CHANNELS.listConnectors, accountId),
    connectConnector: (accountId, connectorId) =>
      ipcRenderer.invoke(MUSE_CHANNELS.connectConnector, accountId, connectorId),
    disconnectConnector: (accountId, connectorId) =>
      ipcRenderer.invoke(MUSE_CHANNELS.disconnectConnector, accountId, connectorId),
    openExternal: (url) => ipcRenderer.invoke(MUSE_CHANNELS.openExternal, url),
    openHttps: (url) => ipcRenderer.invoke(MUSE_CHANNELS.openHttps, url),
    selectOption: (request) => ipcRenderer.invoke(MUSE_CHANNELS.selectOption, request),
    previewWorkspaceFile: (accountId, path) =>
      ipcRenderer.invoke(MUSE_CHANNELS.previewWorkspaceFile, accountId, path),
    uploadWorkspaceFile: (accountId, args) =>
      ipcRenderer.invoke(MUSE_CHANNELS.uploadWorkspaceFile, accountId, args),
    getProxy: (accountId) => ipcRenderer.invoke(MUSE_CHANNELS.getProxy, accountId),
    setProxy: (accountId, config) => ipcRenderer.invoke(MUSE_CHANNELS.setProxy, accountId, config),
    testProxy: (accountId, config, platformId) => ipcRenderer.invoke(MUSE_CHANNELS.testProxy, accountId, config, platformId),
    listProxyPool: () => ipcRenderer.invoke(MUSE_CHANNELS.listProxyPool),
    importProxyPool: (rawText, defaultMode) =>
      ipcRenderer.invoke(MUSE_CHANNELS.importProxyPool, rawText, defaultMode),
    removeProxyPoolItem: (id) => ipcRenderer.invoke(MUSE_CHANNELS.removeProxyPoolItem, id),
    clearProxyPool: () => ipcRenderer.invoke(MUSE_CHANNELS.clearProxyPool),
    assignProxyPool: (accountIds, keepIds) => ipcRenderer.invoke(MUSE_CHANNELS.assignProxyPool, accountIds, keepIds),
    testProxyPool: (ids) => ipcRenderer.invoke(MUSE_CHANNELS.testProxyPool, ids),
    assignNextAvailableProxy: (accountId, platformId, reclaimAccountIds) =>
      ipcRenderer.invoke(MUSE_CHANNELS.assignNextAvailableProxy, accountId, platformId, reclaimAccountIds),
    subscribeProxyPool: (url, defaultMode) => ipcRenderer.invoke(MUSE_CHANNELS.subscribeProxyPool, url, defaultMode),
    listSubscriptionSources: () => ipcRenderer.invoke(MUSE_CHANNELS.listSubscriptionSources),
    reimportProxyConfigs: (nodes, accountIds) => ipcRenderer.invoke(MUSE_CHANNELS.reimportProxyConfigs, nodes, accountIds),
    syncNodeMaint: () => ipcRenderer.invoke(MUSE_CHANNELS.syncNodeMaint),
    syncProtocol: (limit?: number) => ipcRenderer.invoke(MUSE_CHANNELS.syncProtocol, limit),
    syncUrPool: () => ipcRenderer.invoke(MUSE_CHANNELS.syncUrPool),
    getProxyPoolItemSecret: (id) => ipcRenderer.invoke(MUSE_CHANNELS.getProxyPoolItemSecret, id)
  },
  updates: {
    check: () => ipcRenderer.invoke(UPDATE_CHANNELS.check),
    install: () => ipcRenderer.invoke(UPDATE_CHANNELS.install),
    version: () => ipcRenderer.invoke(UPDATE_CHANNELS.version),
    onEvent: (listener) => {
      const handler = (_event: unknown, payload: UpdateStatusEvent) => listener(payload)
      ipcRenderer.on(UPDATE_CHANNELS.event, handler)
      return () => ipcRenderer.removeListener(UPDATE_CHANNELS.event, handler)
    }
  },
  grok: {
    openLogin: (request) => ipcRenderer.invoke(GROK_CHANNELS.openLogin, request),
    cancelLogin: (accountId) => ipcRenderer.invoke(GROK_CHANNELS.cancelLogin, accountId),
    setAccessToken: (request) => ipcRenderer.invoke(GROK_CHANNELS.setAccessToken, request),
    clearAuth: (accountId) => ipcRenderer.invoke(GROK_CHANNELS.clearAuth, accountId),
    authStatus: (accountId) => ipcRenderer.invoke(GROK_CHANNELS.authStatus, accountId),
    getSession: (accountId) => ipcRenderer.invoke(GROK_CHANNELS.getSession, accountId),
    rpc: (request) => ipcRenderer.invoke(GROK_CHANNELS.rpc, request),
    onEvent: (listener) => {
      const handler = (_event: unknown, payload: GrokMainEvent) => listener(payload)
      ipcRenderer.on(GROK_CHANNELS.event, handler)
      return () => ipcRenderer.removeListener(GROK_CHANNELS.event, handler)
    }
  },
  hark: {
    openLogin: (request) => ipcRenderer.invoke(HARK_CHANNELS.openLogin, request),
    cancelLogin: (accountId) => ipcRenderer.invoke(HARK_CHANNELS.cancelLogin, accountId),
    authStatus: (accountId) => ipcRenderer.invoke(HARK_CHANNELS.authStatus, accountId),
    importCredentials: (request) => ipcRenderer.invoke(HARK_CHANNELS.importCredentials, request),
    remoteList: () => ipcRenderer.invoke(HARK_CHANNELS.remoteList),
    remoteImport: (request) => ipcRenderer.invoke(HARK_CHANNELS.remoteImport, request),
    mirrorWorkspace: (request) => ipcRenderer.invoke(HARK_CHANNELS.mirrorWorkspace, request),
    mirrorMetadata: (request) => ipcRenderer.invoke(HARK_CHANNELS.mirrorMetadata, request),
    mirrorSettings: () => ipcRenderer.invoke(HARK_CHANNELS.mirrorSettings),
    mirrorPull: (request) => ipcRenderer.invoke(HARK_CHANNELS.mirrorPull, request),
    mirrorRev: (request) => ipcRenderer.invoke(HARK_CHANNELS.mirrorRev, request),
    fleetPlan: (request) => ipcRenderer.invoke(HARK_CHANNELS.fleetPlan, request),
    fleetRun: (request) => ipcRenderer.invoke(HARK_CHANNELS.fleetRun, request),
    fleetStatus: () => ipcRenderer.invoke(HARK_CHANNELS.fleetStatus),
    clearAuth: (accountId) => ipcRenderer.invoke(HARK_CHANNELS.clearAuth, accountId),
    rpc: (request) => ipcRenderer.invoke(HARK_CHANNELS.rpc, request),
    onEvent: (listener) => {
      const handler = (_event: unknown, payload: HarkMainEvent) => listener(payload)
      ipcRenderer.on(HARK_CHANNELS.event, handler)
      return () => ipcRenderer.removeListener(HARK_CHANNELS.event, handler)
    }
  },
  dot: {
    openLogin: (request) => ipcRenderer.invoke(DOT_CHANNELS.openLogin, request),
    cancelLogin: (accountId) => ipcRenderer.invoke(DOT_CHANNELS.cancelLogin, accountId),
    authStatus: (accountId) => ipcRenderer.invoke(DOT_CHANNELS.authStatus, accountId),
    importCredentials: (request) => ipcRenderer.invoke(DOT_CHANNELS.importCredentials, request),
    clearAuth: (accountId) => ipcRenderer.invoke(DOT_CHANNELS.clearAuth, accountId),
    rpc: (request) => ipcRenderer.invoke(DOT_CHANNELS.rpc, request),
    onEvent: (listener) => {
      const handler = (_event: unknown, payload: DotMainEvent) => listener(payload)
      ipcRenderer.on(DOT_CHANNELS.event, handler)
      return () => ipcRenderer.removeListener(DOT_CHANNELS.event, handler)
    }
  },
  hermes: {
    configure: (request) => ipcRenderer.invoke(HERMES_CHANNELS.configure, request),
    detectLocal: (baseUrl) => ipcRenderer.invoke(HERMES_CHANNELS.detectLocal, baseUrl),
    authStatus: (accountId) => ipcRenderer.invoke(HERMES_CHANNELS.authStatus, accountId),
    listAccounts: () => ipcRenderer.invoke(HERMES_CHANNELS.listAccounts),
    clearAuth: (accountId) => ipcRenderer.invoke(HERMES_CHANNELS.clearAuth, accountId),
    rpc: (request) => ipcRenderer.invoke(HERMES_CHANNELS.rpc, request),
    onEvent: (listener) => {
      const handler = (_event: unknown, payload: HermesMainEvent) => listener(payload)
      ipcRenderer.on(HERMES_CHANNELS.event, handler)
      return () => ipcRenderer.removeListener(HERMES_CHANNELS.event, handler)
    }
  },
  heymomo: {
    configure: (request) => ipcRenderer.invoke(HEYMOMO_CHANNELS.configure, request),
    authStatus: (accountId) => ipcRenderer.invoke(HEYMOMO_CHANNELS.authStatus, accountId),
    listAccounts: () => ipcRenderer.invoke(HEYMOMO_CHANNELS.listAccounts),
    clearAuth: (accountId) => ipcRenderer.invoke(HEYMOMO_CHANNELS.clearAuth, accountId),
    rpc: (request) => ipcRenderer.invoke(HEYMOMO_CHANNELS.rpc, request),
    onEvent: (listener) => {
      const handler = (_event: unknown, payload: HeyMomoMainEvent) => listener(payload)
      ipcRenderer.on(HEYMOMO_CHANNELS.event, handler)
      return () => ipcRenderer.removeListener(HEYMOMO_CHANNELS.event, handler)
    }
  },
  antigravity: {
    openLogin: (request) => ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.openLogin, request),
    cancelLogin: (accountId) => ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.cancelLogin, accountId),
    clearAuth: (accountId) => ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.clearAuth, accountId),
    authStatus: (accountId) => ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.authStatus, accountId),
    sendMessage: (request) => ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.sendMessage, request),
    cancelRun: (accountId) => ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.cancelRun, accountId),
    rpc: (request) => ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.rpc, request),
    onEvent: (listener) => {
      const handler = (_event: unknown, payload: AntigravityMainEvent) => listener(payload)
      ipcRenderer.on(ANTIGRAVITY_CHANNELS.event, handler)
      return () => ipcRenderer.removeListener(ANTIGRAVITY_CHANNELS.event, handler)
    }
  },
  mobileSync: {
    getState: () => ipcRenderer.invoke(MOBILE_SYNC_CHANNELS.getState),
    start: () => ipcRenderer.invoke(MOBILE_SYNC_CHANNELS.start),
    stop: () => ipcRenderer.invoke(MOBILE_SYNC_CHANNELS.stop),
    rotatePairing: () => ipcRenderer.invoke(MOBILE_SYNC_CHANNELS.rotatePairing),
    setIncludeDirectCredentials: (enabled) =>
      ipcRenderer.invoke(MOBILE_SYNC_CHANNELS.setIncludeDirectCredentials, enabled),
    revokeDevice: (deviceId) => ipcRenderer.invoke(MOBILE_SYNC_CHANNELS.revokeDevice, deviceId),
    exportOfflineBundle: () => ipcRenderer.invoke(MOBILE_SYNC_CHANNELS.exportOfflineBundle),
    pushSnapshot: (snapshot) => ipcRenderer.send(MOBILE_SYNC_CHANNELS.pushSnapshot, snapshot),
    pushEvent: (event) => ipcRenderer.send(MOBILE_SYNC_CHANNELS.pushEvent, event),
    onStateChanged: (listener) => {
      const handler = (_event: unknown, payload: MobileSyncStateView) => listener(payload)
      ipcRenderer.on(MOBILE_SYNC_CHANNELS.stateChanged, handler)
      return () => ipcRenderer.removeListener(MOBILE_SYNC_CHANNELS.stateChanged, handler)
    },
    onCommand: (listener) => {
      const handler = (_event: unknown, payload: MobileRelayCommand) => listener(payload)
      ipcRenderer.on(MOBILE_SYNC_CHANNELS.command, handler)
      return () => ipcRenderer.removeListener(MOBILE_SYNC_CHANNELS.command, handler)
    }
  },
  apiKeys: {
    list: () => ipcRenderer.invoke(API_KEY_CHANNELS.list) as Promise<ApiKeyView[]>,
    create: (name: string) =>
      ipcRenderer.invoke(API_KEY_CHANNELS.create, name) as Promise<ApiKeyCreateResult>,
    revoke: (id: string) => ipcRenderer.invoke(API_KEY_CHANNELS.revoke, id) as Promise<ApiKeyView>,
    audit: (id: string, limit?: number) =>
      ipcRenderer.invoke(API_KEY_CHANNELS.audit, id, limit) as Promise<ApiKeyAuditEntry[]>
  },
  sessionOrigins: {
    list: () => ipcRenderer.invoke(SESSION_ORIGIN_CHANNELS.list) as Promise<SessionOrigin[]>,
    markUi: (accountId: string, sessionId: string) =>
      ipcRenderer.invoke(SESSION_ORIGIN_CHANNELS.markUi, accountId, sessionId) as Promise<void>,
    onChanged: (listener: (origins: SessionOrigin[]) => void) => {
      const handler = (_event: unknown, payload: SessionOrigin[]) => listener(payload)
      ipcRenderer.on(SESSION_ORIGIN_CHANNELS.changed, handler)
      return () => ipcRenderer.removeListener(SESSION_ORIGIN_CHANNELS.changed, handler)
    }
  },
  workspace: {
    manage: (scope, request) => ipcRenderer.invoke(WORKSPACE_CHANNEL, scope, request),
    run: (scope, tool, args, recipient) =>
      ipcRenderer.invoke(WORKSPACE_CHANNEL, scope, { op: 'run', tool, args, recipient })
  },
  workspacePortal: {
    manage: (request) => ipcRenderer.invoke(WORKSPACE_PORTAL_CHANNEL, request)
  },
  floating: {
    focusMain: (target?: FloatingTaskTarget) =>
      ipcRenderer.invoke(FLOATING_TASK_FOCUS_CHANNEL, target) as Promise<boolean>,
    onOpenTask: (listener: (target: FloatingTaskTarget) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, target: FloatingTaskTarget) => listener(target)
      ipcRenderer.on(FLOATING_TASK_OPEN_CHANNEL, handler)
      return () => ipcRenderer.removeListener(FLOATING_TASK_OPEN_CHANNEL, handler)
    },
    publishTasks: (tasks: FloatingTask[]) => ipcRenderer.send(FLOATING_TASKS_PUBLISH_CHANNEL, tasks),
    tasksSnapshot: () => ipcRenderer.invoke(FLOATING_TASKS_SNAPSHOT_CHANNEL) as Promise<FloatingTask[]>,
    onTasks: (listener: (tasks: FloatingTask[]) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, tasks: FloatingTask[]) => listener(tasks)
      ipcRenderer.on(FLOATING_TASKS_UPDATE_CHANNEL, handler)
      return () => ipcRenderer.removeListener(FLOATING_TASKS_UPDATE_CHANNEL, handler)
    }
  },
  accountOps: {
    record: (inputs) => ipcRenderer.invoke(ACCOUNT_OPS_CHANNELS.record, inputs),
    seed: (entries) => ipcRenderer.invoke(ACCOUNT_OPS_CHANNELS.seed, entries),
    since: (seq) => ipcRenderer.invoke(ACCOUNT_OPS_CHANNELS.since, seq),
    snapshot: () => ipcRenderer.invoke(ACCOUNT_OPS_CHANNELS.snapshot),
    syncStatus: () => ipcRenderer.invoke(ACCOUNT_OPS_CHANNELS.syncStatus),
    syncConfigure: (config) => ipcRenderer.invoke(ACCOUNT_OPS_CHANNELS.syncConfigure, config),
    onAppended: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, ops: AccountOp[]) => listener(ops)
      ipcRenderer.on(ACCOUNT_OPS_CHANNELS.appended, handler)
      return () => ipcRenderer.removeListener(ACCOUNT_OPS_CHANNELS.appended, handler)
    },
    onApply: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, batch: AccountOpsApply) => listener(batch)
      ipcRenderer.on(ACCOUNT_OPS_CHANNELS.apply, handler)
      return () => ipcRenderer.removeListener(ACCOUNT_OPS_CHANNELS.apply, handler)
    },
    onSyncChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, status: AccountSyncStatus) => listener(status)
      ipcRenderer.on(ACCOUNT_OPS_CHANNELS.syncChanged, handler)
      return () => ipcRenderer.removeListener(ACCOUNT_OPS_CHANNELS.syncChanged, handler)
    }
  },
  accountExport: {
    exportAccounts: (request) => ipcRenderer.invoke(ACCOUNT_EXPORT_CHANNELS.exportAccounts, request),
    importAccounts: (request) => ipcRenderer.invoke(ACCOUNT_EXPORT_CHANNELS.importAccounts, request)
  },
  vault: {
    status: (request) => ipcRenderer.invoke(VAULT_CHANNELS.status, request ?? {}),
    getSecret: (key) => ipcRenderer.invoke(VAULT_CHANNELS.getSecret, key),
    setSecret: (key, value) => ipcRenderer.invoke(VAULT_CHANNELS.setSecret, key, value),
    deleteSecret: (key) => ipcRenderer.invoke(VAULT_CHANNELS.deleteSecret, key),
    clearAll: () => ipcRenderer.invoke(VAULT_CHANNELS.clearAll),
    hardenPermissions: () => ipcRenderer.invoke(VAULT_CHANNELS.hardenPermissions)
  }
}

try {
  contextBridge.exposeInMainWorld('electron', bridge)
} catch (error) {
  console.error('[preload] failed to expose bridge', error)
}
