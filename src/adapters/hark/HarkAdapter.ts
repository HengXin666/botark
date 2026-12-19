import { statusAfterSendFailure } from '../sendFailure'
import { createId } from '@shared/id'
import type { HarkMainEvent, HarkRpcRequest, HarkRpcResponse } from '@shared/ipc'
import { getBotHubBridge } from '../meta-muse/electronBridge'
import { classifyHarkError, HARK_SIGNED_OUT_DETAIL, resolveHarkConnectivity } from './harkConnectivity'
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

/** Re-check interval for an account left offline because no exit reached Hark. */
const HARK_OFFLINE_RECHECK_MS = 10 * 60_000

async function invokeHarkRpc(request: HarkRpcRequest): Promise<unknown> {
  const bridge = getBotHubBridge()?.hark
  if (!bridge?.rpc) {
    throw new AdapterError('not-connected', 'Hark IPC unavailable (Electron main required)')
  }
  const res = (await bridge.rpc(request)) as HarkRpcResponse
  if (!res.ok) {
    throw new AdapterError(
      res.status === 401 ? 'not-connected' : 'network',
      res.message || `Hark RPC failed (${res.status})`
    )
  }
  return res.data
}

/**
 * Hark platform adapter — Google better-auth login in a partition window,
 * then main-process REST for list / send / poll.
 */
export class HarkAdapter implements PlatformAdapter {
  readonly id = 'hark' as const
  readonly name = 'Hark'

  private readonly accounts = new Map<string, PlatformAccount>()
  private readonly statuses = new Map<string, ConnectionStatus>()
  private readonly listeners = new Set<AdapterListener>()
  private readonly mainConversationId = new Map<string, string>()
  /** Hark conversations currently reported as `working` by the server. */
  private readonly workingConversations = new Map<string, Set<string>>()
  /** Last real narration line, so status polling cannot overwrite it with "working". */
  private readonly detailedActivity = new Map<string, { text: string; at: number }>()
  /** When the account last reported idle, so a stale line is not reused for a new turn. */
  private readonly lastIdleAt = new Map<string, number>()
  private bridgeUnsub: Unsubscribe | null = null
  /** In-flight connectivity checks, so concurrent connects share one probe/swap run. */
  private readonly checking = new Map<string, Promise<ConnectionStatus>>()
  /** Slow re-check for accounts left offline because no exit could reach Hark. */
  private readonly recheckTimers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor() {
    this.bindBridgeEvents()
  }

  private bindBridgeEvents(): void {
    const b = getBotHubBridge()
    if (!b?.hark || this.bridgeUnsub) return
    this.bridgeUnsub = b.hark.onEvent((event) => this.handleMainEvent(event))
  }

  private handleMainEvent(event: HarkMainEvent): void {
    if (event.type === 'conversationStatus') {
      const next = event.statuses ?? {}
      const previous = event.previous ?? {}
      const working = new Set(
        Object.entries(next)
          .filter(([, status]) => status === 'working')
          .map(([conversationId]) => conversationId)
      )
      this.workingConversations.set(event.accountId, working)
      for (const conversationId of new Set([...Object.keys(previous), ...Object.keys(next)])) {
        const wasWorking = previous[conversationId] === 'working'
        const isWorking = next[conversationId] === 'working'
        // Re-announce active work every poll so a project opened mid-run shows
        // its typing state without waiting for another status transition.
        if (!isWorking && !wasWorking) continue
        this.emit({
          type: 'typing',
          conversationId,
          accountId: event.accountId,
          isTyping: isWorking
        })
      }
      this.emitWorkingFallback(event.accountId, working.size > 0)
      if (JSON.stringify(previous) !== JSON.stringify(next)) {
        this.emit({ type: 'harkStatus', accountId: event.accountId, statuses: next })
      }
      this.setStatus(event.accountId, working.size > 0 ? 'busy' : 'online')
      for (const item of event.completed ?? []) {
        console.info('[hark] completed', event.accountId, item.conversationId, item.title)
        this.emit({ type: 'harkCompleted', accountId: event.accountId, conversationId: item.conversationId })
      }
      return
    }
    if (event.type === 'activity') {
      const text = event.activityText?.trim() || null
      if (text && event.busy) {
        this.detailedActivity.set(event.accountId, { text, at: Date.now() })
        this.lastIdleAt.delete(event.accountId)
      } else if (!event.busy) {
        this.lastIdleAt.set(event.accountId, Date.now())
      }
      this.emit({
        type: 'activity',
        accountId: event.accountId,
        activity: {
          code: event.activityCode,
          text,
          emoji: event.activityEmoji ?? null,
          agentId: null,
          subagents: 0,
          busy: event.busy
        }
      })
      if (event.conversationId) {
        this.emit({
          type: 'typing',
          conversationId: event.conversationId,
          accountId: event.accountId,
          isTyping: event.busy
        })
      }
      return
    }
    if (event.type === 'conversationPatch') {
      // The live conversation watcher is already following this transcript;
      // forward incremental tool/narration changes without touching typing.
      this.emit({
        type: 'message_delta',
        messageId: event.messageId,
        conversationId: event.conversationId,
        accountId: event.accountId,
        sessionId: event.sessionId,
        text: event.text,
        tools: event.tools,
        media: event.media,
        richWidgets: event.richWidgets,
        silent: true
      })
      return
    }
    if (event.type === 'stream') {
      const convId = event.conversationId ?? event.accountId
      const sessionId = event.sessionId
      if (!event.done) {
        this.emit({
          type: 'typing',
          conversationId: convId,
          accountId: event.accountId,
          isTyping: true
        })
        if (event.text || event.tools?.length || event.media?.length || event.richWidgets?.length) {
          this.emit({
            type: 'message_delta',
            messageId: event.messageId,
            conversationId: convId,
            accountId: event.accountId,
            sessionId,
            text: event.text,
            tools: event.tools,
            media: event.media,
            richWidgets: event.richWidgets
          })
        }
      } else {
        this.emit({
          type: 'typing',
          conversationId: convId,
          accountId: event.accountId,
          isTyping: false
        })
        const stillWorking = (this.workingConversations.get(event.accountId)?.size ?? 0) > 0
        this.emitWorkingFallback(event.accountId, stillWorking)
        this.setStatus(event.accountId, this.statusAfterWork(event.accountId))
        if (event.text || event.tools?.length || event.media?.length || event.richWidgets?.length) {
          this.emit({
            type: 'message',
            message: {
              id: event.messageId,
              conversationId: convId,
              accountId: event.accountId,
              sessionId,
              text: event.text,
              createdAt: Date.now(),
              tools: event.tools,
              media: event.media,
              richWidgets: event.richWidgets
            }
          })
        }
      }
      return
    }
    if (event.type !== 'login') return
    if (event.signedIn) {
      this.emit({
        type: 'login',
        accountId: event.accountId,
        signedIn: true,
        handle: event.handle,
        displayName: event.displayName
      })
      const existing = this.accounts.get(event.accountId)
      this.accounts.set(event.accountId, {
        id: event.accountId,
        platformId: 'hark',
        displayName: event.displayName ?? existing?.displayName ?? 'Hark',
        handle: event.handle ?? existing?.handle ?? event.accountId
      })
      this.setStatus(event.accountId, 'online')
      return
    }
    this.emit({
      type: 'login',
      accountId: event.accountId,
      signedIn: false,
      windowClosed: event.windowClosed
    })
    this.setStatus(event.accountId, 'offline', HARK_SIGNED_OUT_DETAIL)
  }

  private emit(event: AdapterEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (error) {
        console.error('[hark] listener failed', error)
      }
    }
  }

  /** Emit the generic status only when no real narration is available. */
  private emitWorkingFallback(accountId: string, working: boolean): void {
    if (!working) {
      this.lastIdleAt.set(accountId, Date.now())
      this.emit({
        type: 'activity',
        accountId,
        activity: {
          code: 'idle',
          text: null,
          emoji: null,
          agentId: null,
          subagents: 0,
          busy: false
        }
      })
      return
    }
    const detail = this.detailedActivity.get(accountId)
    const idleAt = this.lastIdleAt.get(accountId)
    // Reuse the last line across a brief working→idle→working bounce, but never
    // carry it over to an unrelated turn that starts much later.
    if (detail && (!idleAt || Date.now() - idleAt < 10_000)) {
      // A status poll arriving between two narration frames must not replace the
      // last real line with a generic "working" label.
      this.emit({
        type: 'activity',
        accountId,
        activity: {
          code: 'working',
          text: detail.text,
          emoji: null,
          agentId: null,
          subagents: 0,
          busy: true
        }
      })
      return
    }
    this.emit({
      type: 'activity',
      accountId,
      activity: {
        code: 'working',
        text: '正在工作…',
        emoji: null,
        agentId: null,
        subagents: 0,
        busy: true
      }
    })
  }

  private setStatus(accountId: string, status: ConnectionStatus, detail?: string): void {
    this.statuses.set(accountId, status)
    this.emit({ type: 'status', accountId, status, detail })
  }

  /** A send may finish while another Hark conversation is still working. */
  private statusAfterWork(accountId: string): ConnectionStatus {
    return (this.workingConversations.get(accountId)?.size ?? 0) > 0 ? 'busy' : 'online'
  }

  private upsert(accountId: string, patch?: Partial<PlatformAccount>): void {
    const prev = this.accounts.get(accountId)
    this.accounts.set(accountId, {
      id: accountId,
      platformId: 'hark',
      displayName: patch?.displayName ?? prev?.displayName ?? 'Hark',
      handle: patch?.handle ?? prev?.handle ?? accountId,
      avatarUrl: patch?.avatarUrl ?? prev?.avatarUrl
    })
    if (!this.statuses.has(accountId)) this.statuses.set(accountId, 'offline')
  }

  async listAccounts(): Promise<PlatformAccount[]> {
    return [...this.accounts.values()]
  }

  /** Hark 账号专用：换一个能访问 app.hark.com 的代理。 */
  private async rotateHarkProxy(accountId: string): Promise<boolean> {
    const muse = getBotHubBridge()?.muse
    if (!muse?.assignNextAvailableProxy) return false
    const result = await muse.assignNextAvailableProxy(accountId, 'hark').catch(() => null)
    return Boolean(result?.assigned)
  }

  async connect(accountId: string): Promise<ConnectionStatus> {
    this.bindBridgeEvents()
    this.upsert(accountId)
    const bridge = getBotHubBridge()?.hark
    if (!bridge) {
      this.setStatus(accountId, 'offline', '需要 Electron')
      return 'offline'
    }
    const running = this.checking.get(accountId)
    if (running) return running
    const check = this.checkConnectivity(accountId).finally(() => this.checking.delete(accountId))
    this.checking.set(accountId, check)
    return check
  }

  /**
   * Online = the gateway can reach this account on Hark. A failed probe does
   * not flip a working account offline: transient failures are re-probed, and
   * an exit that cannot reach Hark is swapped (bounded, with backoff). Only a
   * signed-out session or an exhausted swap ends offline, with the reason.
   */
  private async checkConnectivity(accountId: string): Promise<ConnectionStatus> {
    const bridge = getBotHubBridge()?.hark
    if (!bridge) return this.getStatus(accountId)
    this.clearRecheck(accountId)
    const result = await resolveHarkConnectivity({
      probe: () => bridge.authStatus(accountId),
      rotate: () => this.rotateHarkProxy(accountId),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      log: (line) => console.info('[hark] connectivity', accountId, line)
    })
    if (result.status === 'online') {
      this.upsert(accountId, { displayName: result.probe.displayName, handle: result.probe.handle })
      if (result.rotations > 0) {
        console.info('[hark] connectivity', accountId, `换 IP ${result.rotations} 次后恢复在线`)
      }
      this.setStatus(accountId, this.statusAfterWork(accountId))
      return this.getStatus(accountId)
    }
    console.warn('[hark] connectivity', accountId, 'offline:', result.reason, result.detail)
    this.setStatus(accountId, 'offline', result.detail)
    if (result.reason !== 'signedOut') this.scheduleRecheck(accountId)
    return 'offline'
  }

  /** An exit that could not reach Hark may recover (pool refresh); look again later, slowly. */
  private scheduleRecheck(accountId: string): void {
    this.clearRecheck(accountId)
    const timer = setTimeout(() => {
      this.recheckTimers.delete(accountId)
      if (this.getStatus(accountId) === 'offline' && this.accounts.has(accountId)) {
        void this.connect(accountId).catch(() => undefined)
      }
    }, HARK_OFFLINE_RECHECK_MS)
    this.recheckTimers.set(accountId, timer)
  }

  private clearRecheck(accountId: string): void {
    const timer = this.recheckTimers.get(accountId)
    if (timer) clearTimeout(timer)
    this.recheckTimers.delete(accountId)
  }

  async disconnect(accountId: string): Promise<void> {
    this.clearRecheck(accountId)
    await invokeHarkRpc({ accountId, op: 'unwatchStatus' }).catch(() => undefined)
    this.workingConversations.delete(accountId)
    this.detailedActivity.delete(accountId)
    this.lastIdleAt.delete(accountId)
    this.setStatus(accountId, 'offline')
  }

  async openLogin(accountId: string, _botId?: string): Promise<ConnectionStatus> {
    this.bindBridgeEvents()
    this.upsert(accountId)
    const bridge = getBotHubBridge()?.hark
    if (!bridge?.openLogin) {
      throw new AdapterError('unsupported', 'Hark login needs the Electron app')
    }
    this.setStatus(accountId, 'offline', '在弹出的窗口里完成 Google 登录')
    try {
      let pre = await bridge.authStatus(accountId).catch(() => null)
      if (pre && !pre.signedIn && pre.error?.code === 'hark_cloudflare_403') {
        if (await this.rotateHarkProxy(accountId)) {
          pre = await bridge.authStatus(accountId).catch(() => null)
        }
      }
      if (pre?.signedIn) {
        this.upsert(accountId, { displayName: pre.displayName, handle: pre.handle })
        this.setStatus(accountId, this.statusAfterWork(accountId))
        return this.getStatus(accountId)
      }
      if (pre && !pre.signedIn && pre.error) {
        this.setStatus(accountId, 'offline', pre.error.message)
      }
      const status = await bridge.openLogin({ accountId })
      if (status.signedIn) {
        this.upsert(accountId, { displayName: status.displayName, handle: status.handle })
        this.setStatus(accountId, this.statusAfterWork(accountId))
        return this.getStatus(accountId)
      }
      if (status.error) this.setStatus(accountId, 'offline', status.error.message)
      return this.getStatus(accountId)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.setStatus(accountId, 'error', detail)
      return 'error'
    }
  }

  async cancelLogin(accountId: string): Promise<void> {
    this.clearRecheck(accountId)
    const bridge = getBotHubBridge()?.hark
    await invokeHarkRpc({ accountId, op: 'unwatchStatus' }).catch(() => undefined)
    await bridge?.cancelLogin?.(accountId)
    this.accounts.delete(accountId)
    this.statuses.delete(accountId)
    this.mainConversationId.delete(accountId)
  }

  private async refreshMainConversation(accountId: string): Promise<string | undefined> {
    const data = (await invokeHarkRpc({
      accountId,
      op: 'mainConversation',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
    })) as { conversationId?: string }
    if (data?.conversationId) {
      this.mainConversationId.set(accountId, data.conversationId)
      return data.conversationId
    }
    // Fall back to list
    const listed = await invokeHarkRpc({ accountId, op: 'listConversations' })
    const id = pickFirstConversationId(listed)
    if (id) this.mainConversationId.set(accountId, id)
    return id
  }

  async sendMessage(message: OutgoingMessage): Promise<SendReceipt> {
    this.bindBridgeEvents()
    const explicitConversationId = message.sessionId?.trim() || ''
    let conversationId =
      explicitConversationId ||
      this.mainConversationId.get(message.accountId) ||
      (await this.refreshMainConversation(message.accountId))
    if (!conversationId) {
      throw new AdapterError('network', 'No Hark conversation id (main/list empty)')
    }

    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
    this.setStatus(message.accountId, 'busy')
    this.emit({
      type: 'typing',
      conversationId: message.conversationId,
      accountId: message.accountId,
      isTyping: true
    })

    let accepted = false
    try {
      let beforeMsgs: Array<{ id: string }> = []
      const useMainFlow =
        message.sessionKind === 'main' ||
        (!explicitConversationId && message.sessionKind !== 'project') ||
        (message.sessionKind !== 'project' &&
          explicitConversationId === this.mainConversationId.get(message.accountId))
      if (!useMainFlow) {
        // A project has its own transcript; use it for the reply baseline.
        const snapshot = (await invokeHarkRpc({
          accountId: message.accountId,
          op: 'conversationMessages',
          conversationId
        })) as { messages?: Array<{ id: string }> }
        beforeMsgs = Array.isArray(snapshot?.messages) ? snapshot.messages : []
      } else {
        const before = (await invokeHarkRpc({
          accountId: message.accountId,
          op: 'mainConversation',
          timezone: timeZone
        })) as { conversationId?: string; messages?: Array<{ id: string }> }
        // The main conversation can change server-side (reset, new day); the
        // cached id was never refreshed, so sends went to a stale thread.
        if (before?.conversationId && before.conversationId !== conversationId) {
          conversationId = before.conversationId
          this.mainConversationId.set(message.accountId, conversationId)
        }
        beforeMsgs = Array.isArray(before?.messages) ? before.messages : []
      }
      const afterIds = beforeMsgs.map((m) => m.id)

      const sent = (await invokeHarkRpc({
        accountId: message.accountId,
        op: 'sendMessage',
        conversationId,
        text: message.text,
        timezone: timeZone,
        attachments: message.attachments
          ?.filter((a) => Boolean(a.dataBase64))
          .map((a) => ({
            name: a.name,
            mimeType: a.mimeType,
            dataBase64: a.dataBase64!
          }))
      })) as {
        responseMessageId?: string
        idempotencyKey?: string
      }

      accepted = true
      message.onAccepted?.()
      if (sent?.idempotencyKey) afterIds.push(sent.idempotencyKey)

      const polled = (await invokeHarkRpc({
        accountId: message.accountId,
        op: 'pollReply',
        conversationId,
        botId: message.conversationId,
        responseMessageId: sent?.responseMessageId,
        timezone: timeZone,
        afterMessageCount: beforeMsgs.length,
        afterMessageIds: afterIds,
        timeoutMs: 180_000
      })) as {
        reply?: {
          id: string
          content: string
          role: string
          tools?: import('../types').MuseToolCall[]
          media?: import('../types').MuseMediaPart[]
          richWidgets?: import('../types').MuseRichWidget[]
        } | null
      }

      this.emit({
        type: 'typing',
        conversationId: message.conversationId,
        accountId: message.accountId,
        isTyping: false
      })
      const stillWorking = (this.workingConversations.get(message.accountId)?.size ?? 0) > 0
      this.emitWorkingFallback(message.accountId, stillWorking)

      if (!polled?.reply) {
        console.info('[hark] reply pending; keeping accepted', message.accountId, conversationId)
      }
      const replyText = polled?.reply?.content?.trim() ?? ''
      const replyTools = polled?.reply?.tools
      const replyMedia = polled?.reply?.media
      const replyRich = polled?.reply?.richWidgets
      if (replyText || replyTools?.length || replyMedia?.length || replyRich?.length) {
        const rawReplyId = polled?.reply?.id
        const normalizedReplyId = rawReplyId
          ? rawReplyId.startsWith('hark_')
            ? rawReplyId
            : `hark_${rawReplyId}`
          : createId('msg')
        const incoming: IncomingMessage & {
          tools?: import('../types').MuseToolCall[]
          media?: import('../types').MuseMediaPart[]
          richWidgets?: import('../types').MuseRichWidget[]
        } = {
          id: normalizedReplyId,
          conversationId: message.conversationId,
          accountId: message.accountId,
          sessionId: conversationId,
          text: replyText,
          createdAt: Date.now(),
          ...(replyTools?.length ? { tools: replyTools } : {}),
          ...(replyMedia?.length ? { media: replyMedia } : {}),
          ...(replyRich?.length ? { richWidgets: replyRich } : {})
        }
        this.emit({ type: 'message', message: incoming })
      }

      this.setStatus(message.accountId, this.statusAfterWork(message.accountId))
      // An accepted Hark send is never presented as "no reply" with a retry
      // action: Hark can run for minutes and a retry would duplicate the task.
      // The status monitor / late stream hydrate the eventual answer.
      return {
        messageId: createId('msg'),
        acceptedAt: Date.now(),
        sessionId: conversationId
      }
    } catch (error) {
      this.emit({
        type: 'typing',
        conversationId: message.conversationId,
        accountId: message.accountId,
        isTyping: false
      })
      const stillWorking = (this.workingConversations.get(message.accountId)?.size ?? 0) > 0
      this.emitWorkingFallback(message.accountId, stillWorking)
      const detail = error instanceof Error ? error.message : String(error)
      // A send that timed out may have landed (harkFetch never retries writes):
      // treat it as accepted rather than inviting a duplicate send.
      const writeTimedOut = /Hark (POST|PUT|PATCH) \S+ timed out/.test(detail)
      if (accepted || writeTimedOut) {
        // The message is (or may be) on Hark already; never ask the user to resend.
        this.setStatus(message.accountId, this.statusAfterWork(message.accountId))
        return { messageId: createId('msg'), acceptedAt: Date.now(), sessionId: conversationId }
      }
      const kind = classifyHarkError(error)
      if (kind === 'transient' || kind === 'egress') {
        // One failed send says nothing about the account: stay online. An exit
        // that cannot reach Hark is checked (and swapped) in the background.
        this.setStatus(message.accountId, this.statusAfterWork(message.accountId))
        if (kind === 'egress') void this.connect(message.accountId).catch(() => undefined)
      } else {
        const next = statusAfterSendFailure(error)
        this.setStatus(message.accountId, next, next === 'error' ? detail : undefined)
        void this.connect(message.accountId).catch(() => undefined)
      }
      throw error instanceof AdapterError ? error : new AdapterError('network', detail)
    }
  }

  subscribe(listener: AdapterListener): Unsubscribe {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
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

function pickFirstConversationId(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const root = payload as Record<string, unknown>
  const list =
    (Array.isArray(root['conversations']) && root['conversations']) ||
    (Array.isArray(root['items']) && root['items']) ||
    (Array.isArray(payload) ? payload : null)
  if (!Array.isArray(list) || list.length === 0) return undefined
  const first = list[0] as Record<string, unknown>
  const id = first?.['id'] ?? first?.['conversationId']
  return typeof id === 'string' ? id : undefined
}

export function createHarkAdapter(): HarkAdapter {
  return new HarkAdapter()
}
