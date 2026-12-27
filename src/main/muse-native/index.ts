/**
 * Per-account native Muse clients (main process). Cookies stay inside the
 * account's persist partition; requests go through `session.fetch`.
 */
import { randomUUID } from 'node:crypto'
import { readJsonFile, writeJsonAtomic } from '../jsonFile'
import { join } from 'node:path'
import { app, session as electronSession } from 'electron'
import { cleanChromeUserAgentForGoogle } from '../chromeClientHints'
import { MuseChatChannel } from './chat'
import { MuseNativeGateway } from './gateway'
import { applyProxyToPartition, createProxyAgent } from '../proxy/accountProxy'
import { swapMuseEgress } from '../muse/museEgress'

export { MuseGatewayError, MuseNativeGateway } from './gateway'
export {
  MuseChatChannel,
  streamChat,
  MUSE_STREAM_SUPERSEDED,
  selectOptionWidget,
  MUSE_CHAT_CAPABILITIES,
  MUSE_BUSY_ACTIVITY,
  isMuseBusyActivity,
  isMuseIdleActivity,
  parseAgentStatus,
  parseOptionWidgets,
  parseRichWidgets,
  parseMediaParts,
  parseToolCall,
  historyAssistants,
  parseHistoryTranscript,
  transcriptText
} from './chat'
export type {
  MuseOptionWidget,
  MuseRichWidget,
  MuseMediaPart,
  MuseToolCall,
  MuseHistoryMessage,
  MuseAgentActivity,
  ChatStreamUpdate,
  MuseChatEvent
} from './chat'

export type MuseTransportMode = 'native' | 'hook'

/** `BOTHUB_MUSE_TRANSPORT=hook` forces the legacy WebContentsView hook path. */
export function museTransportMode(): MuseTransportMode {
  return process.env['BOTHUB_MUSE_TRANSPORT'] === 'hook' ? 'hook' : 'native'
}

export interface MuseNativeClient {
  accountId: string
  nodeId: string
  gateway: MuseNativeGateway
  chat: MuseChatChannel
}

const DEVICE_FILE = 'muse-native-devices.json'

const sessionNodeIds = new Map<string, string>()

/** Stable per-account device id (`node_id`), like the web client's deviceContext.local.deviceId. */
function nodeIdFor(accountId: string): string {
  const file = join(app.getPath('userData'), DEVICE_FILE)
  let map: Record<string, string>
  let readable = true
  try {
    map = readJsonFile<Record<string, string>>(file, {}, (r) => Boolean(r) && typeof r === 'object' && !Array.isArray(r))
  } catch {
    // Locked right now: use a session-only id rather than overwrite the file.
    map = {}
    readable = false
  }
  if (!readable) {
    const cached = sessionNodeIds.get(accountId) ?? randomUUID()
    sessionNodeIds.set(accountId, cached)
    return cached
  }
  let id = map[accountId]
  if (!id) {
    id = randomUUID()
    map[accountId] = id
    try {
      writeJsonAtomic(file, map)
    } catch (e) {
      console.warn('[muse-native] could not persist device id', e)
    }
  }
  return id
}

export class MuseNativeRegistry {
  private clients = new Map<string, MuseNativeClient>()

  constructor(
    private readonly partitionFor: (accountId: string) => string,
    private readonly onPhase?: (accountId: string, phase: string, error: string | null) => void
  ) {}

  get(accountId: string): MuseNativeClient {
    let c = this.clients.get(accountId)
    if (c) return c
    const ses = electronSession.fromPartition(this.partitionFor(accountId))
    void applyProxyToPartition(accountId).catch((e) =>
      console.warn(`[muse-native] ${accountId} proxy apply failed`, e)
    )
    const userAgent = cleanChromeUserAgentForGoogle(
      typeof ses.getUserAgent === 'function' ? ses.getUserAgent() : ''
    )
    const gateway = new MuseNativeGateway({
      fetch: (url, init) => ses.fetch(url, { credentials: 'include', ...init }),
      userAgent,
      keepAlive: true,
      resolveAgent: () => createProxyAgent(accountId),
      recoverEgress: (reason) => swapMuseEgress(accountId, reason),
      log: (msg, extra) => console.info(`[muse-native] ${accountId}`, msg, extra ?? '')
    })
    gateway.on('phase', (p: string, err: string | null) => this.onPhase?.(accountId, p, err))
    c = { accountId, nodeId: nodeIdFor(accountId), gateway, chat: new MuseChatChannel(gateway) }
    this.clients.set(accountId, c)
    return c
  }

  peek(accountId: string): MuseNativeClient | undefined {
    return this.clients.get(accountId)
  }

  dispose(accountId: string): void {
    const c = this.clients.get(accountId)
    if (!c) return
    c.chat.stop()
    c.gateway.close()
    this.clients.delete(accountId)
  }
}

/** Gateway responses are `{ok, result}` envelopes; hook callers expect `result`. */
export function unwrapMuseResult(raw: unknown): unknown {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const o = raw as Record<string, unknown>
    if (o['ok'] === false) {
      const err = o['error']
      const msg = typeof err === 'string' ? err : err && typeof err === 'object' ? JSON.stringify(err).slice(0, 200) : 'request failed'
      throw new Error(`Muse: ${msg}`)
    }
    if (o['ok'] === true && 'result' in o) return o['result']
  }
  return raw
}
