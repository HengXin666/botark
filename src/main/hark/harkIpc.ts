import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import {
  HARK_CHANNELS,
  type HarkAuthStatus,
  type HarkImportCredentialsRequest,
  type HarkMirrorRequest,
  type HarkOpenLoginRequest,
  type HarkRemoteImportRequest,
  type HarkRemoteImportRecord,
  type HarkRpcRequest,
  type HarkRpcResponse
} from '@shared/ipc'
import {
  callHarkApi,
  cancelHarkWatch,
  cancelHarkWatchForConversation,
  clearHarkAccount,
  conversationIdFromPayload,
  downloadHarkArtifact,
  extractMessages,
  fetchConversationHistory,
  fetchConversationSnapshotSummary,
  getAuthSession,
  getConversationStatuses,
  getMainConversation,
  getProfile,
  importHarkCredentials,
  listSessionCookieNames,
  listConversations,
  sendMessage,
  sessionForAccount,
  timezoneName,
  uploadHarkAttachment,
  extractHandle,
  HarkApiError,
  type HarkUploadedAttachment
} from './harkClient'
import { cancelHarkLogin, hasOpenHarkLogin, onHarkLoginEvent, openHarkLoginWindow } from './harkLogin'
import { getMobileWorkspaceSnapshot } from '../mobileSync/mobileSyncIpc'
import { LOCAL_ONLY_ERROR_CODE, LOCAL_ONLY_MESSAGE, isAccountLockedForRemote, isHarkSendOrCreateOp, isRemoteLockEnforced } from '../remoteLockGuard'
import { defaultMirrorSettings, mirrorMetadata, mirrorWorkspace } from './remoteMirror'
import { registerHarkFleetIpc } from './fleetGateway'
import { importRemoteHarkAccount, listRemoteHarkImports } from './remoteHarkStore'
import { loadAccountProxyUrl } from '../proxy/accountProxy'
import { probeHarkSession } from './harkSession'
import { currentHarkBrowser } from '@shared/harkBrowserPreview'
import {
  onHarkStatusEvent,
  setHarkNotificationClickHandler,
  touchHarkStatuses,
  isHarkStatusWatched,
  setHarkStatusReleaseHandler,
  unwatchHarkStatuses,
  watchHarkStatuses
} from './harkStatusMonitor'
import { isHarkActivityWatched, unwatchHarkActivity } from './harkActivityMonitor'
import {
  harkConcurrencySnapshot,
  noteHarkStatuses,
  releaseHarkConcurrency,
  setHarkConcurrencySink
} from './harkConcurrency'
import { configureHarkConnections, releaseHarkConnections, withHarkConnection } from './harkConnections'
import { ensureHarkAutoProxy } from './harkProxyAuto'
import { broadcast, mapHarkMedia, mapHarkRichWidgets, pollReplyOp, watchConversationOp, withHarkMedia } from './harkIpcLive'

function ownerWindow(event: IpcMainInvokeEvent): BrowserWindow | undefined {
  return BrowserWindow.fromWebContents(event.sender) ?? undefined
}


function statusFor(accountId: string): Promise<HarkAuthStatus> {
  return withHarkConnection(accountId, () => probeStatus(accountId))
}

async function probeStatus(accountId: string): Promise<HarkAuthStatus> {
  const hasProxy = Boolean(await loadAccountProxyUrl(accountId).catch(() => true))
  const probe = await probeHarkSession(accountId)
  if ('signedIn' in probe) {
    // Only an explicit signed-out answer stops watching. A failed probe
    // (dead proxy / transient network) keeps an opened account's watcher.
    if (!probe.unavailable) {
      unwatchHarkStatuses(accountId)
      unwatchHarkActivity(accountId)
    } else if (hasProxy) {
      // A dead/blocked Hark exit should self-heal even before the user can
      // open the account or a status watcher has been established.
      ensureHarkAutoProxy(accountId, true)
    }
    return {
      accountId,
      signedIn: false,
      hasProxy,
      ...(probe.unavailable ? { unavailable: true } : {}),
      ...(probe.error ? { error: probe.error } : {})
    }
  }
  return {
    accountId,
    signedIn: true,
    handle: probe.handle,
    displayName: probe.displayName,
    hasProxy
  }
}

async function runHarkRpc(req: HarkRpcRequest): Promise<HarkRpcResponse> {
  try {
    switch (req.op) {
      case 'authStatus':
        return { ok: true, data: await statusFor(req.accountId) }
      case 'getSession': {
        const session = await getAuthSession(req.accountId)
        const { handle, displayName } = extractHandle(session)
        // Never return raw session tokens to renderer.
        return {
          ok: true,
          data: {
            accountId: req.accountId,
            signedIn: Boolean(session && (session.user || session.session)),
            handle,
            displayName,
            userId: session?.user?.id
          }
        }
      }
      case 'profile':
        return { ok: true, data: await getProfile(req.accountId) }
      case 'listConversations':
        return { ok: true, data: await listConversations(req.accountId) }
      case 'mainConversation': {
        const data = await getMainConversation(req.accountId, req.timezone ?? timezoneName())
        const convId = conversationIdFromPayload(data)
        const snap = convId ? await fetchConversationSnapshotSummary(req.accountId, convId) : null
        const rawMessages = snap && snap.messages.length > 0 ? snap.messages : extractMessages(data)
        const messages = rawMessages.map((m) => ({
          ...m,
          media: !/^user$/i.test(m.role) ? mapHarkMedia(m) : undefined,
          richWidgets: !/^user$/i.test(m.role) ? mapHarkRichWidgets(m) : undefined
        }))
        return {
          ok: true,
          data: {
            raw: data,
            conversationId: convId,
            messages,
            older: snap?.older ?? { cursor: null, hasMore: false },
            panels: snap?.panels ?? [],
            asks: snap?.asks ?? [],
            artifacts: snap?.artifacts ?? [],
            activeActivity: snap?.activeActivity ?? null,
            narration: snap?.narration ?? null,
            working: snap?.working ?? false
          }
        }
      }
      case 'conversationStatus': {
        // An explicit status query comes from a visible project page/refresh;
        // promote the account and fetch fresh so the 5s UI poll never reads a
        // stale 30s background snapshot.
        touchHarkStatuses(req.accountId)
        return { ok: true, data: await getConversationStatuses(req.accountId) }
      }
      case 'conversationMessages': {
        if (typeof req.conversationId !== 'string' || !req.conversationId) {
          return { ok: false, status: 400, message: 'conversationId required' }
        }
        // before: 往前翻一页 (Hark 的 /messages/history), 只回消息与更早的边界
        if (req.before) {
          const page = await fetchConversationHistory(req.accountId, req.conversationId, req.before)
          return {
            ok: true,
            data: { conversationId: req.conversationId, loaded: true, messages: page.messages.map(withHarkMedia), older: page.older }
          }
        }
        const snap = await fetchConversationSnapshotSummary(req.accountId, req.conversationId)
        const messages = snap.messages.map((m) => ({
          ...m,
          media: !/^user$/i.test(m.role) ? mapHarkMedia(m) : undefined,
          richWidgets: !/^user$/i.test(m.role) ? mapHarkRichWidgets(m) : undefined
        }))
        return {
          ok: true,
          data: {
            conversationId: req.conversationId,
            loaded: snap.loaded,
            older: snap.older ?? { cursor: null, hasMore: false },
            messages,
            panels: snap.panels,
            asks: snap.asks,
            artifacts: snap.artifacts,
            activeActivity: snap.activeActivity,
            narration: snap.narration,
            working: snap.working
          }
        }
      }
      case 'createProject': {
        const title = typeof req.title === 'string' ? req.title.trim() : ''
        const raw = (await callHarkApi(req.accountId, {
          method: 'POST',
          path: '/conversations',
          body: {
            title,
            timezone: req.timezone ?? timezoneName(),
            autoTitle: !title
          }
        })) as { conversationId?: string; id?: string } | null
        const conversationId =
          (typeof raw?.conversationId === 'string' && raw.conversationId) ||
          (typeof raw?.id === 'string' && raw.id) ||
          ''
        if (!conversationId) {
          return { ok: false, status: 502, message: 'Hark did not return a conversation id' }
        }
        return { ok: true, data: { conversationId, title } }
      }
      case 'cancelReply':
        if (typeof req.conversationId !== 'string' || !req.conversationId) {
          return { ok: false, status: 400, message: 'conversationId required' }
        }
        cancelHarkWatchForConversation(req.accountId, req.conversationId)
        return { ok: true, data: { cancelled: true } }
      case 'watchStatus':
        watchHarkStatuses(req.accountId, {
          intervalMs: typeof req.intervalMs === 'number' ? req.intervalMs : undefined,
          refreshTitles: req.refreshTitles !== false,
          allowDowngrade: req.allowDowngrade === true,
          hot: req.hot === true
        })
        return { ok: true, data: { watched: true } }
      case 'unwatchStatus':
        unwatchHarkStatuses(req.accountId)
        unwatchHarkActivity(req.accountId)
        return { ok: true, data: { watched: false } }
      case 'watchConversation':
        return watchConversationOp(req)
      case 'concurrency':
        return { ok: true, data: { accounts: harkConcurrencySnapshot() } }
      case 'unwatchConversation':
        unwatchHarkActivity(req.accountId, req.conversationId)
        return { ok: true, data: { watching: false } }
      case 'sendMessage': {
        if (typeof req.conversationId !== 'string' || !req.conversationId) {
          return { ok: false, status: 400, message: 'conversationId required' }
        }
        // User input can start a task immediately; put this account in the live
        // pool before the first status poll so the working state is never missed.
        touchHarkStatuses(req.accountId)
        const hasAttachments = Array.isArray(req.attachments) && req.attachments.length > 0
        if ((typeof req.text !== 'string' || !req.text.trim()) && !hasAttachments) {
          return { ok: false, status: 400, message: 'text or attachments required' }
        }
        let uploaded: HarkUploadedAttachment[] | undefined
        if (hasAttachments && req.attachments) {
          uploaded = []
          for (const a of req.attachments) {
            if (!a.dataBase64) continue
            uploaded.push(await uploadHarkAttachment(req.accountId, req.conversationId, a))
          }
        }
        const sent = await sendMessage(
          req.accountId,
          req.conversationId,
          (req.text ?? '').trim(),
          req.timezone ?? timezoneName(),
          uploaded
        )
        return {
          ok: true,
          data: {
            result: sent.result,
            idempotencyKey: sent.idempotencyKey,
            responseMessageId: sent.responseMessageId,
            conversationId: req.conversationId
          }
        }
      }
      case 'pollReply':
        return pollReplyOp(req)
      case 'downloadArtifact': {
        try {
          const downloaded = await downloadHarkArtifact(req.accountId, {
            url: req.url,
            fileId: req.fileId,
            name: req.name
          })
          return { ok: true, data: downloaded }
        } catch (error) {
          // Unresolvable key or an expired / missing object: report 404 instead of a generic failure.
          const message = error instanceof Error ? error.message : String(error)
          if (/could not be resolved|download failed \((403|404|410)\)/i.test(message)) {
            return { ok: false, status: 404, code: 'artifact_not_found', message }
          }
          throw error
        }
      }
      case 'browserPreview': {
        const conversationId = typeof req.conversationId === 'string' ? req.conversationId.trim() : ''
        if (!conversationId) return { ok: true, data: null }
        const snap = await fetchConversationSnapshotSummary(req.accountId, conversationId)
        return { ok: true, data: currentHarkBrowser(snap?.panels ?? []) }
      }
      case 'call': {
        if (typeof req.path !== 'string' || !req.path.trim()) {
          return { ok: false, status: 400, message: 'path required' }
        }
        if (/pause-agent|stop-tool/i.test(req.path)) {
          cancelHarkWatch(req.accountId)
          broadcast({
            type: 'activity',
            accountId: req.accountId,
            activityCode: 'idle',
            busy: false
          })
        }
        const data = await callHarkApi(req.accountId, {
          method: req.method,
          path: req.path,
          query: req.query,
          body: req.body
        })
        return { ok: true, data }
      }
      default:
        return { ok: false, status: 400, message: `Unknown op` }
    }
  } catch (error) {
    if (error instanceof HarkApiError) {
      return {
        ok: false,
        status: error.status,
        message: error.message,
        body: typeof error.body === 'string' ? error.body : JSON.stringify(error.body)
      }
    }
    return {
      ok: false,
      status: 0,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

let registered = false

export function registerHarkIpc(): void {
  if (registered) return
  registered = true

  configureHarkConnections({
    isLive: (accountId) =>
      isHarkStatusWatched(accountId) || isHarkActivityWatched(accountId) || hasOpenHarkLogin(accountId),
    close: (accountId) => sessionForAccount(accountId).closeAllConnections()
  })
  setHarkStatusReleaseHandler((accountId) => {
    unwatchHarkActivity(accountId)
    releaseHarkConcurrency(accountId)
    releaseHarkConnections(accountId)
  })

  onHarkLoginEvent((event) => {
    if (event.signedIn) {
      broadcast({
        type: 'login',
        accountId: event.accountId,
        signedIn: true as const,
        handle: event.handle,
        displayName: event.displayName
      })
      // Cookie names only — never values — for local samples after e2e.
      if (event.sessionCookieNames.length) {
        console.info(
          '[hark] session cookie names:',
          event.sessionCookieNames.join(', ')
        )
      }
    } else {
      unwatchHarkStatuses(event.accountId)
      unwatchHarkActivity(event.accountId)
      broadcast({
        type: 'login',
        accountId: event.accountId,
        signedIn: false as const,
        windowClosed: event.windowClosed
      })
    }
  })

  onHarkStatusEvent((event) => {
    noteHarkStatuses(event.accountId, event.statuses)
    broadcast(event)
  })
  setHarkConcurrencySink(broadcast)
  setHarkNotificationClickHandler((accountId, conversationId) => {
    broadcast({ type: 'openConversation', accountId, conversationId })
  })

  ipcMain.handle(HARK_CHANNELS.openLogin, async (event, request: unknown) => {
    if (typeof request !== 'object' || request === null) throw new TypeError('Invalid hark openLogin')
    const req = request as HarkOpenLoginRequest
    if (typeof req.accountId !== 'string') throw new TypeError('Invalid accountId')
    await openHarkLoginWindow(req.accountId, ownerWindow(event))
    return statusFor(req.accountId)
  })

  ipcMain.handle(HARK_CHANNELS.cancelLogin, async (_event, accountId: unknown) => {
    if (typeof accountId !== 'string') throw new TypeError('Invalid accountId')
    await cancelHarkLogin(accountId)
    return statusFor(accountId)
  })

  ipcMain.handle(HARK_CHANNELS.authStatus, async (_event, accountId: unknown) => {
    if (typeof accountId !== 'string') throw new TypeError('Invalid accountId')
    return statusFor(accountId)
  })

  ipcMain.handle(HARK_CHANNELS.importCredentials, async (_event, request: unknown) => {
    if (typeof request !== 'object' || request === null) {
      throw new TypeError('Invalid hark importCredentials request')
    }
    const req = request as HarkImportCredentialsRequest
    const targetId = typeof req.accountId === 'string' && req.accountId.trim() ? req.accountId.trim() : ''
    if (!targetId) throw new TypeError('accountId required')
    const imported = await importHarkCredentials(targetId, req.rawInput ?? '')
    if (!imported) {
      return { accountId: targetId, signedIn: false }
    }
    if (req.skipProbe) {
      const cookies = await listSessionCookieNames(targetId).catch(() => [])
      return { accountId: targetId, signedIn: cookies.length > 0 }
    }
    const st = await statusFor(targetId)
    if (st.signedIn) {
      broadcast({
        type: 'login',
        accountId: targetId,
        signedIn: true as const,
        handle: st.handle,
        displayName: st.displayName
      })
    }
    return st
  })

  ipcMain.handle(HARK_CHANNELS.remoteList, async () => listRemoteHarkImports())

  ipcMain.handle(HARK_CHANNELS.mirrorSettings, async () => defaultMirrorSettings())
  registerHarkFleetIpc()
  ipcMain.handle(HARK_CHANNELS.mirrorWorkspace, async (_event, request: unknown) => {
    if (typeof request !== 'object' || request === null) {
      throw new TypeError('Invalid hark mirror request')
    }
    return mirrorWorkspace(request as HarkMirrorRequest)
  })
  ipcMain.handle(HARK_CHANNELS.mirrorMetadata, async (_event, request: unknown) => {
    if (typeof request !== 'object' || request === null) {
      throw new TypeError('Invalid hark metadata request')
    }
    return mirrorMetadata(request as HarkMirrorRequest)
  })

  ipcMain.handle(HARK_CHANNELS.remoteImport, async (_event, request: unknown) => {
    if (typeof request !== 'object' || request === null) {
      throw new TypeError('Invalid hark remote import request')
    }
    const record: HarkRemoteImportRecord = await importRemoteHarkAccount(request as HarkRemoteImportRequest)
    broadcast({ type: 'remoteImport', account: record })
    return record
  })

  ipcMain.handle(HARK_CHANNELS.clearAuth, async (_event, accountId: unknown) => {
    if (typeof accountId !== 'string' || !accountId.trim()) throw new TypeError('Invalid accountId')
    unwatchHarkStatuses(accountId.trim())
    unwatchHarkActivity(accountId.trim())
    await clearHarkAccount(accountId.trim())
    broadcast({
      type: 'login',
      accountId: accountId.trim(),
      signedIn: false as const
    })
    return { accountId: accountId.trim(), signedIn: false }
  })

  ipcMain.handle(HARK_CHANNELS.rpc, async (_event, request: unknown) => {
    if (typeof request !== 'object' || request === null) {
      return { ok: false as const, status: 0, message: 'Invalid hark rpc request' }
    }
    const req = request as HarkRpcRequest
    if (typeof req.accountId !== 'string' || typeof req.op !== 'string') {
      return { ok: false as const, status: 0, message: 'accountId and op required' }
    }
    if (isRemoteLockEnforced() && isHarkSendOrCreateOp(req.op)) {
      if (isAccountLockedForRemote(getMobileWorkspaceSnapshot(), req.accountId)) {
        return { ok: false as const, status: 403, code: LOCAL_ONLY_ERROR_CODE, message: LOCAL_ONLY_MESSAGE }
      }
    }
    return withHarkConnection(req.accountId, () => runHarkRpc(req))
  })
}
