import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 网关读上游 (消息 / 历史 / 额度) 失败时, 从代理池换一个出口并重试这次读取
const hoisted = vi.hoisted(() => ({
  fetch: vi.fn(),
  closeAllConnections: vi.fn(async () => undefined),
  loadProxyConfig: vi.fn(),
  probeHarkProxyNode: vi.fn(),
  assignOneUnusedProxy: vi.fn(),
  applyProxyToPartition: vi.fn(async () => undefined),
  closePartitionConnections: vi.fn(async () => undefined)
}))

vi.mock('electron', () => ({
  session: { fromPartition: () => ({ fetch: hoisted.fetch, closeAllConnections: hoisted.closeAllConnections }) }
}))
vi.mock('../webContentsViewManager', () => ({
  partitionForAccount: (id: string) => `persist:bothub-account-${id}`
}))
vi.mock('../proxy/accountProxy', () => ({
  loadProxyConfig: hoisted.loadProxyConfig,
  probeHarkProxyNode: hoisted.probeHarkProxyNode,
  assignOneUnusedProxy: hoisted.assignOneUnusedProxy,
  applyProxyToPartition: hoisted.applyProxyToPartition,
  closePartitionConnections: hoisted.closePartitionConnections
}))

import { callHarkApi, fetchConversationHistory, fetchConversationSnapshotSummary } from './harkClient'
import { stopAllHarkAutoProxy } from './harkProxyAuto'

const cfBlock = () =>
  new Response('<html><head><title>Just a moment...</title></head><body><div id="cf-chl"></div></body></html>', {
    status: 403
  })
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })

async function fails(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected the read to fail')
}

beforeEach(() => {
  vi.clearAllMocks()
  hoisted.fetch.mockReset()
  stopAllHarkAutoProxy()
  hoisted.assignOneUnusedProxy.mockResolvedValue({
    assigned: true,
    view: { mode: 'http', host: '2.2.2.2', port: 8080, hasPassword: false },
    probed: 1,
    removed: 0
  })
})

afterEach(() => stopAllHarkAutoProxy())

describe('gateway reads rotate the Hark egress on upstream failure', () => {
  it('history: second failure swaps the exit and the read is retried once', async () => {
    hoisted.fetch
      .mockResolvedValueOnce(cfBlock())
      .mockResolvedValueOnce(cfBlock())
      .mockResolvedValueOnce(json({ messages: [], older: { cursor: null, hasMore: false } }))
    const before = { id: 'm1', createdAt: '2026-12-19T00:00:00Z' }

    // 第一次失败只计数, 不换 (限频照旧)
    await fails(fetchConversationHistory('acc-history', 'conv-1', before))
    expect(hoisted.assignOneUnusedProxy).not.toHaveBeenCalled()

    // 第二次失败: 换出口 -> 断开旧连接 -> 重试这次读取
    const page = await fetchConversationHistory('acc-history', 'conv-1', before)
    expect(page.messages).toEqual([])
    expect(hoisted.assignOneUnusedProxy).toHaveBeenCalledWith('acc-history', 'hark')
    expect(hoisted.applyProxyToPartition).toHaveBeenCalledWith('acc-history')
    expect(hoisted.closePartitionConnections).toHaveBeenCalledWith('acc-history')
    expect(hoisted.fetch).toHaveBeenCalledTimes(3)
  })

  it('messages snapshot: a swallowed sync/poll failure still rotates and reloads', async () => {
    hoisted.fetch
      .mockResolvedValueOnce(cfBlock())
      .mockResolvedValueOnce(cfBlock())
      .mockResolvedValueOnce(json({ frames: [] }))
    const first = await fetchConversationSnapshotSummary('acc-snap', 'conv-1')
    expect(first.loaded).toBe(false)
    const second = await fetchConversationSnapshotSummary('acc-snap', 'conv-1')
    expect(second.loaded).toBe(true)
    expect(hoisted.assignOneUnusedProxy).toHaveBeenCalledWith('acc-snap', 'hark')
  })

  it('quota (GET /billing/summary): a plain upstream 403 also rotates and retries', async () => {
    hoisted.fetch
      .mockResolvedValueOnce(new Response('Forbidden', { status: 403 }))
      .mockResolvedValueOnce(new Response('Forbidden', { status: 403 }))
      .mockResolvedValueOnce(json({ credits: 42 }))
    await fails(callHarkApi('acc-quota', { method: 'GET', path: '/billing/summary' }))
    const data = await callHarkApi('acc-quota', { method: 'GET', path: '/billing/summary' })
    expect(data).toEqual({ credits: 42 })
    expect(hoisted.assignOneUnusedProxy).toHaveBeenCalledWith('acc-quota', 'hark')
  })

  it('keeps the old exit and does not retry when the pool has no usable node', async () => {
    hoisted.assignOneUnusedProxy.mockResolvedValue({ assigned: false, probed: 3, removed: 0, blocked: 3 })
    hoisted.fetch.mockImplementation(async () => cfBlock())
    await fails(callHarkApi('acc-empty', { method: 'GET', path: '/billing/summary' }))
    await fails(callHarkApi('acc-empty', { method: 'GET', path: '/billing/summary' }))
    expect(hoisted.assignOneUnusedProxy).toHaveBeenCalledTimes(1)
    expect(hoisted.closePartitionConnections).not.toHaveBeenCalled()
    expect(hoisted.fetch).toHaveBeenCalledTimes(2)
  })

  it('does not rotate for non-egress errors (404 / signed out) or writes', async () => {
    hoisted.fetch.mockImplementation(async () => new Response('{"error":"not found"}', { status: 404 }))
    await fails(callHarkApi('acc-404', { method: 'GET', path: '/billing/summary' }))
    await fails(callHarkApi('acc-404', { method: 'GET', path: '/billing/summary' }))
    hoisted.fetch.mockImplementation(async () => cfBlock())
    await fails(callHarkApi('acc-write', { method: 'POST', path: '/conversations', body: {} }))
    await fails(callHarkApi('acc-write', { method: 'POST', path: '/conversations', body: {} }))
    expect(hoisted.assignOneUnusedProxy).not.toHaveBeenCalled()
    expect(hoisted.fetch).toHaveBeenCalledTimes(4)
  })
})
