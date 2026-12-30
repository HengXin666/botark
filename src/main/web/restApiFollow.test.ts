import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest'
import type { MobileWorkspaceSnapshot } from '@shared/mobileSync'
import { RestApi } from './restApi'
import type { MessageCompletedInfo, WebhookService } from './webhookService'

const TOKEN = 'test-api-token-1234567890'
const snapshot = {
  version: 1,
  updatedAtMs: Date.now(),
  hostName: 'test',
  selectedBotId: 'bot1',
  groups: [],
  bots: [{ id: 'bot1', platformId: 'hark', name: 'Hark One', groupId: 'g1', activeAccountId: 'h1', activeSessionId: 'p1', activeSessionKind: 'project', lastActivityAt: Date.now() }],
  accounts: { h1: { id: 'h1', platformId: 'hark', displayName: 'Hark One', handle: 'one@example.com', status: 'online' } },
  messages: { bot1: [] },
  approvals: {}
} as unknown as MobileWorkspaceSnapshot

const u = (id: string) => ({ id, role: 'user', content: 'q' })
const a = (id: string, content: string) => ({ id, role: 'assistant', content })

async function run(replies: Array<Record<string, unknown>>, status: Record<string, string> | (() => Record<string, string>), want = 99, prior: Array<Record<string, unknown>> = []) {
  const events: MessageCompletedInfo[] = []
  const polls: Array<Record<string, unknown>> = []
  const webhooks = {
    hasActive: () => true,
    complete: async (_key: string, info: MessageCompletedInfo) => void events.push(info),
    runStarted: async () => undefined,
    runFailed: async () => undefined
  } as unknown as WebhookService
  const api = new RestApi({
    version: '1.0.0-test',
    getSnapshot: () => snapshot,
    invokeIpc: async (channel, args) => {
      const request = args[0] as Record<string, unknown>
      if (channel === 'bothub:hark:rpc' && request.op === 'sendMessage') return { ok: true, data: { responseMessageId: 'm2' } }
      if (channel === 'bothub:hark:rpc' && request.op === 'pollReply') {
        polls.push(request)
        const entry = replies[Math.min(polls.length - 1, replies.length - 1)]!
        if (entry['__error']) return { ok: false, status: 502, message: String(entry['__error']) }
        return { ok: true, data: entry }
      }
      if (channel === 'bothub:hark:rpc' && request.op === 'conversationStatus') return { ok: true, data: { statuses: typeof status === 'function' ? status() : status } }
      if (channel === 'bothub:hark:rpc' && request.op === 'conversationMessages') return { ok: true, data: { messages: prior } }
      return { ok: false, status: 404, message: 'not mocked' }
    },
    apiToken: TOKEN,
    webhooks,
    followIdleGraceMs: 0,
    followRetryMs: 2,
    followErrorMaxMs: 40
  })
  const server = createServer((req, res) => void api.handle(req, res, new URL(req.url || '/', 'http://localhost')))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no address')
    const sent = await fetch('http://127.0.0.1:' + address.port + '/api/v1/bots/bot1/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '查一下' })
    })
    expect(sent.status).toBe(200)
    for (let i = 0; i < 100 && !events.some((e) => e.final) && events.length < want; i++) await new Promise((resolve) => setTimeout(resolve, 20))
    return { events, polls }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe('reply webhook follow-up', () => {
  it('fires message.completed for every reply of the turn, then one final marker', async () => {
    const { events, polls } = await run(
      [
        { done: true, reply: { id: 'hark_r1', content: '先看日志' }, messages: [u('m2'), a('r1', '先看日志')] },
        { done: true, reply: { id: 'hark_r3', content: '已改好' }, messages: [u('m2'), a('r1', '先看日志'), a('r2', '找到了'), a('r3', '已改好')] },
        { done: true, reply: { id: 'hark_x', content: '下一回合' }, messages: [u('m2'), a('r1', '先看日志'), a('r2', '找到了'), a('r3', '已改好'), u('m9'), a('x', '下一回合')] }
      ],
      { p1: 'working' }
    )
    expect(events.map((e) => [e.messageId, e.final, e.replyTo])).toEqual([
      ['hark_r1', false, 'm2'],
      ['hark_r2', false, 'm2'],
      ['hark_r3', false, 'm2'],
      ['hark_r3', true, 'm2']
    ])
    expect(events[1]!.preview).toBe('找到了')
    expect(polls[0]).toMatchObject({ responseMessageId: 'm2' })
    expect(polls[1]!['responseMessageId']).toBeUndefined()
    expect(polls[1]!['afterMessageIds']).toEqual(expect.arrayContaining(['r1', 'hark_r1']))
    expect(polls).toHaveLength(3)
  })

  it('ends the turn as soon as Hark is no longer working', async () => {
    const r = await run(
      [
        { done: true, reply: { id: 'hark_r1', content: '好了' }, messages: [u('m2'), a('r1', '好了')] },
        { done: false, reply: null, messages: [u('m2'), a('r1', '好了')] }
      ],
      {}
    )
    expect(r.events.map((e) => [e.messageId, e.final, e.status])).toEqual([
      ['hark_r1', false, 'done'],
      ['hark_r1', true, 'done']
    ])
    // botark#110: idle is confirmed twice (debounce) before the turn settles
    expect(r.polls).toHaveLength(3)
  })

  it('first poll skips messages that were already in the conversation before the send', async () => {
    const { polls } = await run([{ done: true, reply: { id: 'hark_r1', content: '好' }, messages: [u('m1'), a('old', '旧回复'), u('m2'), a('r1', '好')] }, { done: false, reply: null, messages: [] }], {}, 99, [u('m1'), a('old', '旧回复')])
    expect(polls[0]).toMatchObject({ responseMessageId: 'm2' })
    expect(polls[0]!['afterMessageIds']).toEqual(expect.arrayContaining(['old', 'hark_old', 'm1']))
  })

  it('keeps following while Hark is still working even with no new reply, ends once it stops', async () => {
    let n = 0
    const status = (): Record<string, string> => (++n < 3 ? { p1: 'working' } : {})
    const { events, polls } = await run(
      [
        { done: true, reply: { id: 'hark_r1', content: '收到' }, messages: [u('m2'), a('r1', '收到')] },
        { done: false, reply: null, messages: [u('m2'), a('r1', '收到')] },
        { done: false, reply: null, messages: [u('m2'), a('r1', '收到')] },
        { done: true, reply: { id: 'hark_r2', content: '做完了' }, messages: [u('m2'), a('r1', '收到'), a('r2', '做完了')] },
        { done: false, reply: null, messages: [u('m2'), a('r1', '收到'), a('r2', '做完了')] }
      ],
      status
    )
    expect(events.map((e) => [e.messageId, e.final])).toEqual([
      ['hark_r1', false],
      ['hark_r2', false],
      ['hark_r2', true]
    ])
    expect(polls.length).toBeGreaterThanOrEqual(5)
  })

  // botark#110: a transitional reply ("好的, 我看看工作区") must not settle the turn while Hark still works
  it('keeps the turn open after a transitional reply while pollReply says the conversation is still working', async () => {
    const { events, polls } = await run(
      [
        { done: true, working: true, reply: { id: 'hark_r1', content: '好的, 我现在看看工作区' }, messages: [u('m2'), a('r1', '好的, 我现在看看工作区')] },
        { done: false, working: true, reply: null, messages: [u('m2'), a('r1', '好的, 我现在看看工作区')] },
        { done: false, working: true, reply: null, messages: [u('m2'), a('r1', '好的, 我现在看看工作区')] },
        { done: true, working: false, reply: { id: 'hark_r2', content: '改好了' }, messages: [u('m2'), a('r1', '好的, 我现在看看工作区'), a('r2', '改好了')] },
        { done: false, working: false, reply: null, messages: [u('m2'), a('r1', '好的, 我现在看看工作区'), a('r2', '改好了')] }
      ],
      // conversationStatus misses the key the whole time: only the sync-state working flag keeps the turn open
      {}
    )
    expect(events.map((e) => [e.messageId, e.final])).toEqual([
      ['hark_r1', false],
      ['hark_r2', false],
      ['hark_r2', true]
    ])
    expect(polls.length).toBeGreaterThanOrEqual(6)
  })

  it('does not settle on a single status blip (statuses momentarily missing the key)', async () => {
    let n = 0
    // working, then one blip without the key, then working again, finally idle for good
    const seq: Array<Record<string, string>> = [{ p1: 'working' }, {}, { p1: 'working' }, { p1: 'working' }]
    const status = (): Record<string, string> => seq[n++] ?? {}
    const { events } = await run(
      [
        { done: true, reply: { id: 'hark_r1', content: '收到' }, messages: [u('m2'), a('r1', '收到')] },
        { done: false, reply: null, messages: [u('m2'), a('r1', '收到')] },
        { done: false, reply: null, messages: [u('m2'), a('r1', '收到')] },
        { done: false, reply: null, messages: [u('m2'), a('r1', '收到')] },
        { done: true, reply: { id: 'hark_r2', content: '做完了' }, messages: [u('m2'), a('r1', '收到'), a('r2', '做完了')] },
        { done: false, reply: null, messages: [u('m2'), a('r1', '收到'), a('r2', '做完了')] }
      ],
      status
    )
    expect(events.map((e) => [e.messageId, e.final, e.status])).toEqual([
      ['hark_r1', false, 'done'],
      ['hark_r2', false, 'done'],
      ['hark_r2', true, 'done']
    ])
  })

  it('reports persistent follow-up poll errors as interrupted, never as a done final', async () => {
    const { events } = await run(
      [
        { done: true, reply: { id: 'hark_r1', content: '我先看看' }, messages: [u('m2'), a('r1', '我先看看')] },
        { __error: 'upstream reset' }
      ],
      { p1: 'working' }
    )
    expect(events.map((e) => [e.messageId, e.final, e.status])).toEqual([
      ['hark_r1', false, 'done'],
      ['hark_r1', true, 'interrupted']
    ])
    expect(events[1]!.error).toContain('upstream reset')
  })

  it('recovers from one poll error and keeps following', async () => {
    let n = 0
    const status = (): Record<string, string> => (++n < 2 ? { p1: 'working' } : {})
    const { events } = await run(
      [
        { done: true, reply: { id: 'hark_r1', content: '我先看看' }, messages: [u('m2'), a('r1', '我先看看')] },
        { __error: 'blip' },
        { done: true, reply: { id: 'hark_r2', content: '好了' }, messages: [u('m2'), a('r1', '我先看看'), a('r2', '好了')] },
        { done: false, reply: null, messages: [u('m2'), a('r1', '我先看看'), a('r2', '好了')] }
      ],
      status
    )
    expect(events.map((e) => [e.messageId, e.final, e.status])).toEqual([
      ['hark_r1', false, 'done'],
      ['hark_r2', false, 'done'],
      ['hark_r2', true, 'done']
    ])
  })

  it('resyncs when the cursor is briefly missing and reports a lasting loss as interrupted', async () => {
    const { events } = await run(
      [
        { done: true, reply: { id: 'hark_r1', content: '我先看看' }, messages: [u('m2'), a('r1', '我先看看')] },
        { done: false, reply: null, messages: [u('m9'), a('zz', '别的会话片段')] }
      ],
      { p1: 'working' }
    )
    expect(events.map((e) => [e.messageId, e.final, e.status])).toEqual([
      ['hark_r1', false, 'done'],
      ['hark_r1', true, 'interrupted']
    ])
  })
})
