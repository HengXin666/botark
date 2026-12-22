import { BrowserWindow, ipcMain } from 'electron'
import {
  HEYMOMO_CHANNELS,
  type HeyMomoAuthStatus,
  type HeyMomoConfigureRequest,
  type HeyMomoMainEvent,
  type HeyMomoRpcRequest,
  type HeyMomoRpcResponse
} from '@shared/ipc'
import { getHeyMomoTokens, joinHeyMomoBeta, normalizeHeyMomoCookie, probeHeyMomo, sendHeyMomoMessage } from './heymomoClient'
import { clearHeyMomoAccount, getHeyMomoAccount, listHeyMomoAccountRecords, saveHeyMomoAccount } from './heymomoStore'

function broadcast(payload: HeyMomoMainEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue
    win.webContents.send(HEYMOMO_CHANNELS.event, payload)
  }
}

async function statusFor(accountId: string, verifyLive = true): Promise<HeyMomoAuthStatus> {
  const acc = getHeyMomoAccount(accountId)
  if (!acc) return { accountId, signedIn: false }
  if (!verifyLive) return { accountId, signedIn: true, displayName: acc.displayName || 'Hey Momo' }
  const probe = await probeHeyMomo(acc.cookie)
  if (!probe.ok) return { accountId, signedIn: false, error: probe.error }
  return {
    accountId,
    signedIn: true,
    handle: probe.handle || probe.email || accountId,
    displayName: acc.displayName || probe.name || 'Hey Momo',
    setup: probe.setup,
    aiConsent: probe.aiConsent
  }
}

async function runHeyMomoRpc(req: HeyMomoRpcRequest): Promise<HeyMomoRpcResponse> {
  const acc = getHeyMomoAccount(req.accountId)
  if (!acc) return { ok: false, status: 401, message: 'Hey Momo 账号未配置' }
  try {
    if (req.op === 'tokens') {
      return { ok: true, data: await getHeyMomoTokens(acc.cookie) }
    }
    if (req.op === 'joinBeta') {
      await joinHeyMomoBeta(acc.cookie)
      const probe = await probeHeyMomo(acc.cookie)
      return {
        ok: true,
        data: { setup: probe.setup, betaGate: probe.betaGate, aiConsent: probe.aiConsent }
      }
    }
    if (req.op === 'sendMessage') {
      const messageId = `hm-${Date.now()}`
      const result = await sendHeyMomoMessage({
        cookie: acc.cookie,
        threadId: 'momo',
        text: req.text,
        onDelta: (piece) => {
          if (!piece) return
          broadcast({
            type: 'stream',
            accountId: req.accountId,
            conversationId: req.botId || 'momo',
            messageId,
            text: piece,
            done: false
          })
        },
        onActivity: (busy, label) => {
          broadcast({
            type: 'activity',
            accountId: req.accountId,
            activityCode: busy ? 'working' : 'idle',
            activityText: label,
            busy
          })
        }
      })
      broadcast({
        type: 'stream',
        accountId: req.accountId,
        conversationId: req.botId || 'momo',
        messageId,
        text: result.reply,
        done: true
      })
      broadcast({ type: 'activity', accountId: req.accountId, activityCode: 'idle', busy: false })
      return { ok: true, data: { messageId, text: result.reply, sessionId: result.sessionId } }
    }
    return { ok: false, status: 400, message: 'Unknown Hey Momo RPC op' }
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === 'number' ? (error as { status: number }).status : 0
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, status, message }
  }
}

let registered = false

export function registerHeyMomoIpc(): void {
  if (registered) return
  registered = true

  ipcMain.handle(HEYMOMO_CHANNELS.configure, async (_event, request: unknown): Promise<HeyMomoAuthStatus> => {
    if (typeof request !== 'object' || request === null) throw new TypeError('Invalid heymomo configure request')
    const req = request as HeyMomoConfigureRequest
    const accountId = typeof req.accountId === 'string' ? req.accountId.trim() : ''
    if (!accountId) throw new TypeError('accountId required')
    const cookie = normalizeHeyMomoCookie(req.cookie)
    const probe = await probeHeyMomo(cookie)
    if (!probe.ok) return { accountId, signedIn: false, error: probe.error }
    const saved = saveHeyMomoAccount({
      accountId,
      cookie,
      displayName: req.displayName?.trim() || probe.name || 'Hey Momo'
    })
    const handle = probe.handle || probe.email || accountId
    broadcast({ type: 'login', accountId, signedIn: true, handle, displayName: saved.displayName })
    return {
      accountId,
      signedIn: true,
      handle,
      displayName: saved.displayName,
      setup: probe.setup,
      aiConsent: probe.aiConsent,
      betaGate: probe.betaGate
    }
  })

  ipcMain.handle(HEYMOMO_CHANNELS.authStatus, async (_event, accountId: unknown): Promise<HeyMomoAuthStatus> => {
    if (typeof accountId !== 'string' || !accountId.trim()) throw new TypeError('Invalid accountId')
    return statusFor(accountId.trim(), true)
  })

  ipcMain.handle(HEYMOMO_CHANNELS.listAccounts, async (): Promise<HeyMomoAuthStatus[]> => {
    return listHeyMomoAccountRecords().map((r) => ({ accountId: r.accountId, signedIn: true, displayName: r.displayName }))
  })

  ipcMain.handle(HEYMOMO_CHANNELS.clearAuth, async (_event, accountId: unknown): Promise<HeyMomoAuthStatus> => {
    if (typeof accountId !== 'string' || !accountId.trim()) throw new TypeError('Invalid accountId')
    const id = accountId.trim()
    clearHeyMomoAccount(id)
    broadcast({ type: 'login', accountId: id, signedIn: false })
    return { accountId: id, signedIn: false }
  })

  ipcMain.handle(HEYMOMO_CHANNELS.rpc, async (_event, request: unknown): Promise<HeyMomoRpcResponse> => {
    if (typeof request !== 'object' || request === null) return { ok: false, status: 0, message: 'Invalid heymomo rpc request' }
    const req = request as HeyMomoRpcRequest
    if (typeof req.accountId !== 'string' || typeof req.op !== 'string') {
      return { ok: false, status: 0, message: 'accountId and op required' }
    }
    return runHeyMomoRpc(req)
  })
}
