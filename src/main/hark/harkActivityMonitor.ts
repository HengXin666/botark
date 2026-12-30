/**
 * Live Hark sync stream per opened conversation, kept open while the page is in the background
 * so switching to it shows the current transcript; falls back to `/api/sync/poll` when SSE cannot connect.
 */

import { createHash, randomUUID } from 'node:crypto'
import type { Session } from 'electron'
import {
  HARK_API_BASE,
  HarkConversationSyncState,
  harkClientHeaders,
  preparedSessionForAccount,
  type HarkChatMessage
} from './harkClient'
import {
  ensureHarkAutoProxy,
  noteHarkNetworkFailure,
  noteHarkNetworkSuccess
} from './harkProxyAuto'
import { noteHarkActiveWork } from './harkConcurrency'

export interface HarkActivityUpdate {
  conversationId: string
  text: string | null
  busy: boolean
  /** Messages touched by this frame, when the patch changed the transcript. */
  messageId?: string | null
  message?: HarkChatMessage | null
  messages?: HarkChatMessage[]
  /** Health notice: true when the stream is down, false when it has recovered. */
  stale?: boolean
}

type ActivityListener = (update: HarkActivityUpdate) => void

interface ActivityWatch {
  accountId: string
  conversationId: string
  listener: ActivityListener
  controller: AbortController
  stopped: boolean
  lastText: string | null
  lastBusy: boolean | null
  lastActiveWork: number
  /** Message ids changed since the last publish; frames are coalesced into one update. */
  pending: Set<string>
  flushTimer: ReturnType<typeof setTimeout> | null
  /**
   * Digest of the last published content per message, so a reconnect snapshot
   * does not resend the transcript. A digest, not the JSON: keeping the JSON
   * held a second full copy of every watched transcript for the whole run.
   */
  sent: Map<string, string>
  /** Last failure logged, so a flapping stream does not flood the log. */
  lastError: string | null
  /** Consecutive failed connection attempts; drives the reconnect backoff. */
  failures: number
  /** Whether the UI is currently showing the disconnected health notice. */
  healthStale: boolean
}

const watches = new Map<string, ActivityWatch>()
/** A stream with no bytes (not even a heartbeat) for this long is treated as dead and redialed. */
const SSE_IDLE_TIMEOUT_MS = 45_000
/** Healthy streams are still recycled occasionally so a silently stuck connection cannot live forever. */
const SSE_MAX_STREAM_MS = 15 * 60_000
/** Frames arriving within this window reach the renderer as one update. */
export const ACTIVITY_PUBLISH_COALESCE_MS = 50
const POLL_INTERVAL_MS = 30_000
const POLL_FALLBACK_MS = 30_000
const RETRY_BASE_MS = 30_000
const RETRY_MAX_MS = 5 * 60_000
/** First redials after a drop are quick (botark#110): most drops are a blip, and the turn state is blind meanwhile. */
const RETRY_FAST_MS = [5_000, 15_000]

/** Reconnect delay for a dead stream: 5s, 15s, then 30s doubling up to five minutes. */
export function nextActivityRetryDelay(failures: number): number {
  const fast = RETRY_FAST_MS[Math.max(failures, 1) - 1]
  if (fast !== undefined) return fast
  return Math.min(RETRY_BASE_MS * 2 ** (failures - 1 - RETRY_FAST_MS.length), RETRY_MAX_MS)
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(finish, ms)
    function finish(): void {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    signal.addEventListener('abort', finish, { once: true })
  })
}

/** Log a failure once per distinct message; failures used to be swallowed silently. */
function logFailure(watch: ActivityWatch, stage: string, error: unknown): void {
  noteHarkNetworkFailure(watch.accountId, stage)
  const message = `${stage}: ${error instanceof Error ? error.message : String(error)}`
  if (message === watch.lastError) return
  watch.lastError = message
  console.warn('[hark-activity]', watch.conversationId.slice(0, 8), message)
}

function publishHealth(watch: ActivityWatch, stale: boolean): void {
  if (watch.healthStale === stale) return
  watch.healthStale = stale
  watch.listener({
    conversationId: watch.conversationId,
    text: stale ? '同步连接中断，正在重试' : null,
    // botark#110: a health notice is not a turn state; keep the last known busy flag
    busy: watch.lastBusy ?? false,
    stale
  })
}

function publish(state: HarkConversationSyncState, watch: ActivityWatch): void {
  for (const message of state.touchedMessages()) watch.pending.add(message.id)
  if (watch.flushTimer) return
  watch.flushTimer = setTimeout(() => flush(state, watch), ACTIVITY_PUBLISH_COALESCE_MS)
}

/** Short content digest used to drop unchanged messages. */
export function messageDigest(message: HarkChatMessage): string {
  return createHash('sha1').update(JSON.stringify(message)).digest('base64')
}

function flush(state: HarkConversationSyncState, watch: ActivityWatch): void {
  watch.flushTimer = null
  if (watch.stopped) return
  const text = state.activityText()
  // Text alone is not liveness: a finished turn can still carry its last line.
  const busy = state.isWorking()
  const messages: HarkChatMessage[] = []
  for (const id of watch.pending) {
    const message = state.messages.get(id)
    if (!message) continue
    const signature = messageDigest(message)
    if (watch.sent.get(id) === signature) continue
    watch.sent.set(id, signature)
    messages.push(message)
  }
  watch.pending.clear()
  if (state.activeWorkCount !== watch.lastActiveWork) {
    watch.lastActiveWork = state.activeWorkCount
    noteHarkActiveWork(watch.accountId, state.activeWorkCount)
  }
  if (text === watch.lastText && busy === watch.lastBusy && messages.length === 0) return
  watch.lastText = text
  watch.lastBusy = busy
  watch.listener({
    conversationId: watch.conversationId,
    text,
    busy,
    messageId: messages[0]?.id ?? null,
    message: messages[0] ?? null,
    messages
  })
}

/** Start the live watch for one account's open conversation; an existing watch on the same conversation keeps running. */
export function watchHarkActivity(
  accountId: string,
  conversationId: string,
  listener: ActivityListener
): void {
  const id = accountId.trim()
  const cid = conversationId.trim()
  if (!id || !cid) return
  const existing = watches.get(id)
  if (existing && existing.conversationId === cid) {
    existing.listener = listener
    return
  }
  unwatchHarkActivity(id)
  const watch: ActivityWatch = {
    accountId: id,
    conversationId: cid,
    listener,
    controller: new AbortController(),
    stopped: false,
    lastText: null,
    lastBusy: null,
    lastActiveWork: 0,
    pending: new Set(),
    flushTimer: null,
    sent: new Map(),
    lastError: null,
    failures: 0,
    healthStale: false
  }
  watches.set(id, watch)
  ensureHarkAutoProxy(id)
  void run(watch)
}

/** Stop the activity watch for an account, optionally only for one conversation. */
export function unwatchHarkActivity(accountId: string, conversationId?: string): void {
  const id = accountId.trim()
  const watch = watches.get(id)
  if (!watch) return
  if (conversationId && watch.conversationId !== conversationId.trim()) return
  watch.stopped = true
  if (watch.flushTimer) clearTimeout(watch.flushTimer)
  watch.controller.abort()
  if (watch.lastActiveWork > 0) noteHarkActiveWork(id, 0)
  watches.delete(id)
}

export function isHarkActivityWatched(accountId: string): boolean {
  return watches.has(accountId.trim())
}

export function unwatchAllHarkActivity(): void {
  for (const accountId of [...watches.keys()]) unwatchHarkActivity(accountId)
}

async function run(watch: ActivityWatch): Promise<void> {
  const state = new HarkConversationSyncState()
  // A tab identity must survive reconnects; a fresh manager on every retry would
  // look like a different viewer to Hark's sync hub.
  const manager = randomUUID()
  let dial = 'initial'
  while (!watch.stopped) {
    let connected = false
    let idleExpired = false
    const attempt = new AbortController()
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    const armIdle = (): void => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        idleExpired = true
        attempt.abort()
      }, SSE_IDLE_TIMEOUT_MS)
    }
    try {
      const session = await preparedSessionForAccount(watch.accountId)
      const url = new URL(`${HARK_API_BASE}/sync/conversation`)
      url.searchParams.set('conversationId', watch.conversationId)
      url.searchParams.set('v', '2')
      url.searchParams.set('manager', manager)
      url.searchParams.set('mode', 'in_tab')
      url.searchParams.set('ids', '1')
      url.searchParams.set('beat', '5')
      url.searchParams.set('dial', dial)
      dial = 'reconnect'
      const response = await session.fetch(url.toString(), {
        method: 'GET',
        headers: harkClientHeaders({ Accept: 'text/event-stream', 'Cache-Control': 'no-cache' }),
        signal: AbortSignal.any([watch.controller.signal, attempt.signal, AbortSignal.timeout(SSE_MAX_STREAM_MS)])
      })
      if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
        throw new Error(`Hark sync stream unavailable (${response.status})`)
      }
      if (watch.lastError) console.info('[hark-activity]', watch.conversationId.slice(0, 8), 'sync stream connected')
      watch.lastError = null
      watch.failures = 0
      publishHealth(watch, false)
      noteHarkNetworkSuccess(watch.accountId)
      connected = true
      armIdle()
      await readStream(response.body, state, watch, armIdle)
      if (watch.stopped) return
      // A stream that ends cleanly (not via the read-cap timeout) is still a
      // disconnect from the client's point of view; do not redial in a loop.
      await sleep(RETRY_BASE_MS, watch.controller.signal)
    } catch (error) {
      if (watch.stopped) return
      // An idle or long-lived stream is recycled on purpose: just redial.
      if (connected && (idleExpired || (error instanceof Error && error.name === 'TimeoutError'))) continue
      logFailure(watch, 'sync stream', error)
      watch.failures += 1
      if (watch.failures >= 2) publishHealth(watch, true)
      await pollFallback(watch, state)
      if (watch.stopped) return
      await sleep(nextActivityRetryDelay(watch.failures), watch.controller.signal)
    } finally {
      if (idleTimer) clearTimeout(idleTimer)
    }
  }
}

async function readStream(
  body: ReadableStream<Uint8Array>,
  state: HarkConversationSyncState,
  watch: ActivityWatch,
  onBytes: () => void
): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let dataLines: string[] = []
  let eventType = 'message'
  try {
    while (!watch.stopped) {
      const { done, value } = await reader.read()
      if (done) break
      onBytes()
      buffer += decoder.decode(value, { stream: true })
      let newline: number
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '')
        buffer = buffer.slice(newline + 1)
        if (line === '') {
          if (dataLines.length > 0) {
            const payload = dataLines.join('\n')
            dataLines = []
            if (eventType === 'message' && state.applyFrame(payload)) publish(state, watch)
          }
          eventType = 'message'
        } else if (line.startsWith('event:')) {
          eventType = line.slice(6).trim()
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart())
        }
      }
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      /* already released */
    }
  }
}

async function pollFallback(
  watch: ActivityWatch,
  state: HarkConversationSyncState
): Promise<void> {
  let session: Session
  try {
    session = await preparedSessionForAccount(watch.accountId)
  } catch (error) {
    logFailure(watch, 'poll session', error)
    return
  }
  const manager = randomUUID()
  let cursor: string | undefined
  let floor: string | undefined
  let first = true
  const deadline = Date.now() + POLL_FALLBACK_MS
  while (!watch.stopped && Date.now() < deadline) {
    try {
      const url = new URL(`${HARK_API_BASE}/sync/poll`)
      url.searchParams.set('conversationId', watch.conversationId)
      url.searchParams.set('v', '2')
      url.searchParams.set('manager', manager)
      url.searchParams.set('mode', 'in_tab')
      url.searchParams.set('dial', 'initial')
      if (first) url.searchParams.set('first', '1')
      if (cursor) url.searchParams.set('cursor', cursor)
      if (floor) url.searchParams.set('floor', floor)
      const response = await session.fetch(url.toString(), {
        method: 'GET',
        headers: harkClientHeaders(),
        signal: AbortSignal.any([watch.controller.signal, AbortSignal.timeout(20_000)])
      })
      if (response.ok) {
        noteHarkNetworkSuccess(watch.accountId)
        const payload = (await response.json()) as { frames?: string[]; cursor?: string; floor?: string }
        if (Array.isArray(payload.frames)) {
          first = false
          if (payload.cursor) cursor = payload.cursor
          if (payload.floor) floor = payload.floor
          for (const frame of payload.frames) {
            if (state.applyFrame(frame)) publish(state, watch)
          }
        }
      } else {
        logFailure(watch, 'sync poll', new Error(`HTTP ${response.status}`))
      }
    } catch (error) {
      if (!watch.stopped) logFailure(watch, 'sync poll', error)
    }
    await sleep(POLL_INTERVAL_MS, watch.controller.signal)
  }
}