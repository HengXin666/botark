import { randomUUID } from 'node:crypto'

const API = 'https://hey-momo.com/api'
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export class HeyMomoApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'HeyMomoApiError'
    this.status = status
  }
}

function errorOf(text: string, status: number): string {
  try {
    const j = JSON.parse(text) as { error?: string; message?: string }
    const raw = j.error || j.message || text
    if (/ai-consent|ai consent/i.test(raw)) return '请先在 https://hey-momo.com/app 同意 AI 使用条款 (ai-consent)'
    if (/still being set up/i.test(raw)) return 'Momo 账号还在初始化, 稍后再试'
    if (/short on memory|isn't running right now/i.test(raw)) return 'Hey Momo 服务器暂时不可用, 稍后再试'
    if (status === 401) return 'Cookie 无效或已过期'
    return raw || `HTTP ${status}`
  } catch {
    return text || `HTTP ${status}`
  }
}

export function normalizeHeyMomoCookie(raw: string): string {
  const text = (raw ?? '').trim()
  if (!text) throw new HeyMomoApiError(400, 'Cookie 不能为空')
  if (!text.includes('=')) {
    if (/^[A-Za-z0-9_-]{20,}$/.test(text)) return `momo_session=${text}; neo_session=${text}`
    throw new HeyMomoApiError(400, 'Cookie 格式不对: 需要 momo_session=...; neo_session=...')
  }
  const parts = text.split(';').map((p) => p.trim()).filter(Boolean)
  const map = new Map<string, string>()
  for (const part of parts) {
    const i = part.indexOf('=')
    if (i <= 0) continue
    map.set(part.slice(0, i).trim(), part.slice(i + 1).trim())
  }
  const momo = map.get('momo_session')
  if (!momo) throw new HeyMomoApiError(400, 'Cookie 里没有 momo_session')
  if (!map.get('neo_session')) map.set('neo_session', momo)
  return [...map].map(([k, v]) => `${k}=${v}`).join('; ')
}

async function call(cookie: string, path: string, init: RequestInit = {}, timeoutMs = 30000): Promise<unknown> {
  const res = await fetch(API + path, {
    ...init,
    headers: {
      cookie,
      'user-agent': UA,
      accept: 'application/json',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...((init.headers as Record<string, string> | undefined) ?? {})
    },
    signal: AbortSignal.timeout(timeoutMs)
  })
  const text = await res.text()
  if (!res.ok) throw new HeyMomoApiError(res.status, errorOf(text, res.status))
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
  }
}

export interface HeyMomoProbe {
  ok: boolean
  userId?: string
  name?: string
  handle?: string
  email?: string
  setup?: string
  aiConsent?: boolean
  betaGate?: boolean
  error?: string
}

export async function probeHeyMomo(cookie: string): Promise<HeyMomoProbe> {
  try {
    const me = (await call(cookie, '/me')) as {
      user?: { id?: string; name?: string; handle?: string; email?: string }
      setup?: { status?: string }
      onboarding?: { aiConsent?: boolean }
      betaGate?: boolean
    }
    return {
      ok: true,
      userId: me.user?.id,
      name: me.user?.name,
      handle: me.user?.handle,
      email: me.user?.email,
      setup: me.setup?.status,
      aiConsent: Boolean(me.onboarding?.aiConsent),
      betaGate: me.betaGate === true
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function joinHeyMomoBeta(cookie: string): Promise<void> {
  await call(cookie, '/beta/gate/join', { method: 'POST', body: JSON.stringify({ client: 'web' }) })
}

export async function getHeyMomoTokens(cookie: string): Promise<unknown> {
  return await call(cookie, '/tokens')
}

interface HeyMomoEvent {
  event: string
  data: Record<string, unknown>
}

function parseBlock(block: string): HeyMomoEvent | null {
  const lines = block.split(/\r?\n/)
  const event = lines.find((l) => l.startsWith('event:'))?.slice(6).trim() ?? ''
  const data = lines
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).trimStart())
    .join('\n')
  if (!event && !data) return null
  let parsed: Record<string, unknown> = {}
  try {
    parsed = JSON.parse(data) as Record<string, unknown>
  } catch {
    /* keep empty */
  }
  return { event: event || 'message', data: parsed }
}

export interface SendHeyMomoArgs {
  cookie: string
  threadId?: string
  text: string
  onDelta?: (piece: string, finalText: string) => void
  onActivity?: (busy: boolean, label: string) => void
  timeoutMs?: number
}

export interface SendHeyMomoResult {
  messageId: string
  reply: string
  sessionId: string
}

export async function sendHeyMomoMessage(args: SendHeyMomoArgs): Promise<SendHeyMomoResult> {
  const threadId = args.threadId || 'momo'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), args.timeoutMs ?? 240000)
  const messageId = `hm-${randomUUID()}`
  try {
    const live = await fetch(`${API}/threads/${encodeURIComponent(threadId)}/events`, {
      headers: { cookie: args.cookie, accept: 'text/event-stream', 'user-agent': UA },
      signal: controller.signal
    })
    if (!live.ok || !live.body) {
      const text = await live.text().catch(() => '')
      throw new HeyMomoApiError(live.status, errorOf(text, live.status))
    }
    const sent = await fetch(`${API}/threads/${encodeURIComponent(threadId)}/messages`, {
      method: 'POST',
      headers: { cookie: args.cookie, 'content-type': 'application/json', 'user-agent': UA },
      body: JSON.stringify({ text: args.text }),
      signal: controller.signal
    })
    const sentText = await sent.text()
    if (!sent.ok) throw new HeyMomoApiError(sent.status, errorOf(sentText, sent.status))
    let since = ''
    try {
      const sj = JSON.parse(sentText) as { message?: { at?: string } }
      since = String(sj.message?.at ?? '')
    } catch {
      /* ignore */
    }

    const reader = live.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let lastText = ''
    let reply = ''
    let done = false
    while (!done) {
      const chunk = await reader.read()
      if (chunk.done) break
      buffer += decoder.decode(chunk.value, { stream: true })
      let index = buffer.search(/\r?\n\r?\n/)
      while (index >= 0 && !done) {
        const block = buffer.slice(0, index)
        buffer = buffer.slice(index).replace(/^\r?\n\r?\n/, '')
        const rec = parseBlock(block)
        if (rec?.event === 'delta') {
          const text = String(rec.data.text ?? '')
          if (text) {
            if (text.startsWith(lastText)) {
              if (text.length > lastText.length) args.onDelta?.(text.slice(lastText.length), text)
            } else {
              args.onDelta?.(`\n\n${text}`, text)
            }
            lastText = text
          }
        } else if (rec?.event === 'last') {
          const message = rec.data.message as
            | { id?: string; thread?: string; author?: string; text?: string; at?: string }
            | undefined
          if (!message || String(message.thread ?? rec.data.thread ?? '') !== threadId) break
          if (message.author === 'you') break
          if (since && String(message.at ?? '') && String(message.at) < since) break
          const final = String(message.text ?? '')
          if (final && final.startsWith(lastText) && final.length > lastText.length) {
            args.onDelta?.(final.slice(lastText.length), final)
          }
          reply = final || lastText
          done = true
        } else if (rec?.event === 'activity') {
          const list = Array.isArray(rec.data.activity) ? rec.data.activity : []
          const label = list
            .map((item) => String((item as { label?: string }).label ?? '').trim())
            .filter(Boolean)
            .join(' · ')
          args.onActivity?.(list.length > 0, label)
        }
        index = buffer.search(/\r?\n\r?\n/)
      }
      if (Date.now() - Date.now() > (args.timeoutMs ?? 240000)) break
    }
    await reader.cancel().catch(() => undefined)
    return { messageId, reply: reply || lastText, sessionId: threadId }
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}
