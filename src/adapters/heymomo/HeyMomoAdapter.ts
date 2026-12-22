import { createId } from '@shared/id'
import type { HeyMomoMainEvent, HeyMomoRpcRequest, HeyMomoRpcResponse } from '@shared/ipc'
import { getBotHubBridge } from '../meta-muse/electronBridge'
import { statusAfterSendFailure } from '../sendFailure'
import {
  AdapterError,
  type AdapterEvent,
  type AdapterListener,
  type ConnectionStatus,
  type IncomingMessage,
  type OutgoingMessage,
  type PlatformAccount,
  type PlatformAdapter,
  type SendReceipt,
  type Unsubscribe
} from '../types'

async function invokeHeyMomoRpc(request: HeyMomoRpcRequest): Promise<unknown> {
  const bridge = getBotHubBridge()?.heymomo
  if (!bridge?.rpc) {
    throw new AdapterError('not-connected', 'Hey Momo IPC unavailable (Electron main required)')
  }
  const res = (await bridge.rpc(request)) as HeyMomoRpcResponse
  if (!res.ok) {
    throw new AdapterError(res.status === 401 ? 'not-connected' : 'network', res.message || `Hey Momo RPC failed (${res.status})`)
  }
  return res.data
}

export class HeyMomoAdapter implements PlatformAdapter {
  readonly id = 'heymomo' as const
  readonly name = 'Hey Momo'

  private readonly accounts = new Map<string, PlatformAccount>()
  private readonly statuses = new Map<string, ConnectionStatus>()
  private readonly listeners = new Set<AdapterListener>()
  private bridgeUnsub: Unsubscribe | null = null

  constructor() {
    this.bindBridgeEvents()
  }

  private bindBridgeEvents(): void {
    const b = getBotHubBridge()
    if (!b?.heymomo || this.bridgeUnsub) return
    this.bridgeUnsub = b.heymomo.onEvent((event) => this.handleMainEvent(event))
  }

  private handleMainEvent(event: HeyMomoMainEvent): void {
    if (event.type === 'activity') {
      this.emit({
        type: 'activity',
        accountId: event.accountId,
        activity: {
          code: event.activityCode,
          text: event.activityText ?? null,
          emoji: null,
          agentId: null,
          subagents: 0,
          busy: event.busy
        }
      })
      return
    }

    if (event.type === 'stream') {
      const convId = event.conversationId ?? event.accountId
      if (!event.done) {
        this.emit({ type: 'typing', conversationId: convId, accountId: event.accountId, isTyping: true })
        if (event.text) {
          this.emit({
            type: 'message_delta',
            messageId: event.messageId,
            conversationId: convId,
            accountId: event.accountId,
            text: event.text
          })
        }
      } else {
        this.emit({ type: 'typing', conversationId: convId, accountId: event.accountId, isTyping: false })
        this.setStatus(event.accountId, 'online')
        if (event.text) {
          this.emit({
            type: 'message',
            message: {
              id: event.messageId,
              conversationId: convId,
              accountId: event.accountId,
              text: event.text,
              createdAt: Date.now()
            }
          })
        }
      }
      return
    }

    if (event.type === 'login') {
      if (event.signedIn) {
        this.upsert(event.accountId, { displayName: event.displayName, handle: event.handle })
        this.emit({
          type: 'login',
          accountId: event.accountId,
          signedIn: true,
          handle: event.handle,
          displayName: event.displayName
        })
        this.setStatus(event.accountId, 'online')
      } else {
        this.emit({ type: 'login', accountId: event.accountId, signedIn: false })
        this.setStatus(event.accountId, 'offline')
      }
    }
  }

  private emit(event: AdapterEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (error) {
        console.error('[heymomo] listener failed', error)
      }
    }
  }

  private setStatus(accountId: string, status: ConnectionStatus, detail?: string): void {
    this.statuses.set(accountId, status)
    this.emit({ type: 'status', accountId, status, detail })
  }

  private upsert(accountId: string, patch?: Partial<PlatformAccount>): void {
    const prev = this.accounts.get(accountId)
    this.accounts.set(accountId, {
      id: accountId,
      platformId: 'heymomo',
      displayName: patch?.displayName ?? prev?.displayName ?? 'Hey Momo',
      handle: patch?.handle ?? prev?.handle ?? accountId,
      avatarUrl: patch?.avatarUrl ?? prev?.avatarUrl
    })
    if (!this.statuses.has(accountId)) this.statuses.set(accountId, 'offline')
  }

  async listAccounts(): Promise<PlatformAccount[]> {
    return [...this.accounts.values()]
  }

  async connect(accountId: string): Promise<ConnectionStatus> {
    this.bindBridgeEvents()
    this.upsert(accountId)
    const bridge = getBotHubBridge()?.heymomo
    if (!bridge) {
      this.setStatus(accountId, 'offline', '需要 Electron')
      return 'offline'
    }
    try {
      const status = await bridge.authStatus(accountId)
      if (!status.signedIn) {
        this.setStatus(accountId, 'error', status.error || 'Hey Momo Cookie 无效')
        return 'error'
      }
      if (status.betaGate === true) {
        await invokeHeyMomoRpc({ accountId, op: 'joinBeta' })
      }
      this.upsert(accountId, {
        displayName: status.displayName || 'Hey Momo',
        handle: status.handle || accountId
      })
      this.setStatus(accountId, 'online')
      return 'online'
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.setStatus(accountId, 'error', detail)
      return 'error'
    }
  }

  async disconnect(accountId: string): Promise<void> {
    this.setStatus(accountId, 'offline')
  }

  async sendMessage(message: OutgoingMessage): Promise<SendReceipt> {
    this.bindBridgeEvents()
    this.setStatus(message.accountId, 'busy')
    this.emit({
      type: 'typing',
      conversationId: message.conversationId,
      accountId: message.accountId,
      isTyping: true
    })
    let accepted = false
    try {
      accepted = true
      message.onAccepted?.()
      const res = (await invokeHeyMomoRpc({
        accountId: message.accountId,
        op: 'sendMessage',
        botId: message.conversationId,
        text: message.text
      })) as { messageId?: string; text?: string; sessionId?: string }

      this.emit({
        type: 'typing',
        conversationId: message.conversationId,
        accountId: message.accountId,
        isTyping: false
      })
      this.setStatus(message.accountId, 'online')
      const hasPayload = Boolean(res?.text?.trim())
      return {
        messageId: res?.messageId || createId('msg'),
        acceptedAt: Date.now(),
        sessionId: res?.sessionId || message.sessionId,
        ...(hasPayload ? {} : { noReply: true })
      }
    } catch (error) {
      this.emit({
        type: 'typing',
        conversationId: message.conversationId,
        accountId: message.accountId,
        isTyping: false
      })
      const detail = error instanceof Error ? error.message : String(error)
      if (accepted && /aborted|取消|中断/i.test(detail)) {
        this.setStatus(message.accountId, 'online')
        return { messageId: createId('msg'), acceptedAt: Date.now(), sessionId: message.sessionId, noReply: true }
      }
      const next = statusAfterSendFailure(error)
      this.setStatus(message.accountId, next, next === 'error' ? detail : undefined)
      throw error instanceof AdapterError ? error : new AdapterError('network', detail)
    }
  }

  subscribe(listener: AdapterListener): Unsubscribe {
    this.bindBridgeEvents()
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  onMessage(listener: (message: IncomingMessage) => void): Unsubscribe {
    return this.subscribe((event) => {
      if (event.type === 'message') listener(event.message)
    })
  }

  getStatus(accountId: string): ConnectionStatus {
    return this.statuses.get(accountId) ?? 'offline'
  }
}

export function createHeyMomoAdapter(): HeyMomoAdapter {
  return new HeyMomoAdapter()
}
