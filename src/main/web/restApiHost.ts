/**
 * Builds the one RestApi instance a BotArk main process exposes, with the
 * same dependencies in web mode (webGateway) and desktop mode (desktopApi),
 * so the two runtimes never fork REST behaviour.
 */
import { app } from 'electron'
import { RestApi, type RestApiOptions } from './restApi'
import { WebhookStore } from './webhookStore'
import { LoaiAliasStore } from './loaiAliasStore'
import { WebhookService } from './webhookService'
import { invokeCapturedHandler, onHostWindowSend } from './ipcCapture'
import { HARK_CHANNELS } from '../../shared/ipc'
import {
  getChatLogStore,
  getMobileWorkspaceSnapshot,
  setMuseAccountStatus,
  subscribeMobileSyncEvents
} from '../mobileSync/mobileSyncIpc'
import { getApiKeyStore } from '../apiKeys/apiKeyIpc'
import { getSessionOriginStore } from './sessionOriginIpc'
import { accountSyncHealth } from '../accountLog/accountLogIpc'
import type { ApiKeyIdentity } from '@shared/apiKeys'

export interface RestApiHostOptions {
  mode: 'web' | 'desktop'
  /** Extra bearer identities tried after managed keys (desktop local token). */
  extraAuth?: (token: string) => ApiKeyIdentity | null
  /** Key ids that are always active (besides managed keys). */
  extraActiveKeyIds?: string[]
  applyWorkspaceMetadata?: RestApiOptions['applyWorkspaceMetadata']
  /** Delay before the first chat-log backfill; default immediate. */
  backfillDelayMs?: number
}

export interface RestApiHost {
  restApi: RestApi
  dispose: () => void
}

export function createRestApiHost(options: RestApiHostOptions): RestApiHost {
  const apiKeys = getApiKeyStore()
  const activeIds = new Set(['env-bootstrap', ...(options.extraActiveKeyIds ?? [])])
  const webhookService = new WebhookService(new WebhookStore(app.getPath('userData')))
  const restApi = new RestApi({
    version: app.getVersion(),
    mode: options.mode,
    getSnapshot: getMobileWorkspaceSnapshot,
    invokeIpc: invokeCapturedHandler,
    authenticateKey: (token) => apiKeys.authenticate(token) ?? options.extraAuth?.(token) ?? null,
    isKeyActive: (keyId) => activeIds.has(keyId) || apiKeys.isActive(keyId),
    onRequest: (entry) => apiKeys.recordRequest(entry),
    onUsage: (keyId, usage) => apiKeys.recordUsage(keyId, usage),
    applyWorkspaceMetadata: options.applyWorkspaceMetadata,
    applyAccountStatus: (accountId, view) => setMuseAccountStatus(accountId, view.status, view.detail),
    subscribeEvents: subscribeMobileSyncEvents,
    describeNode: () => {
      const snapshot = getMobileWorkspaceSnapshot()
      return { ...accountSyncHealth(), groupsRev: snapshot?.groupsRev ?? 0, snapshotAtMs: snapshot?.updatedAtMs ?? null }
    },
    webhooks: webhookService,
    chatLog: getChatLogStore(),
    loaiAliases: new LoaiAliasStore(app.getPath('userData')),
    sessionOrigins: getSessionOriginStore()
  })
  // Hark's own live events reach the renderer through webContents.send; relay them to REST SSE.
  const unsubSend = onHostWindowSend((channel, args) => {
    if (channel === HARK_CHANNELS.event) restApi.relayHarkEvent(args[0])
  })
  // Seed the 7-day chat cache from platform history, then keep it synced hourly.
  const backfill = (): void => void restApi.backfillChatLog().catch(() => undefined)
  const firstBackfill = setTimeout(backfill, Math.max(0, options.backfillDelayMs ?? 0))
  firstBackfill.unref?.()
  const chatLogTimer = setInterval(backfill, 60 * 60 * 1000)
  chatLogTimer.unref?.()
  const unsubRevoke = apiKeys.onRevoke((keyId) => restApi.closeKeyStreams(keyId))
  return {
    restApi,
    dispose: () => {
      clearTimeout(firstBackfill)
      clearInterval(chatLogTimer)
      unsubSend()
      unsubRevoke()
      restApi.dispose()
      webhookService.close()
    }
  }
}
