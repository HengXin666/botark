import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/store/botStore', () => ({ useBotStore: { subscribe: () => () => undefined } }))
vi.mock('@/lib/remoteMirror', () => ({}))

const { AUTO_SYNC_DELAY_MS, AUTO_SYNC_RETRY_MS, createMetadataAutoSync } = await import('./remoteMetaSync')

function harness(initial = 'a') {
  const state = { signature: initial, pushed: '', ready: true, fail: false }
  const listeners: Array<() => void> = []
  const push = vi.fn(async () => {
    if (state.fail) throw new Error('down')
    state.pushed = state.signature
  })
  const stop = createMetadataAutoSync({
    signature: () => state.signature,
    pushed: () => state.pushed,
    ready: () => state.ready,
    push,
    subscribe: (listener) => {
      listeners.push(listener)
      return () => undefined
    }
  })
  const change = (next: string): void => {
    state.signature = next
    for (const listener of listeners) listener()
  }
  return { state, push, stop, change, emit: () => listeners.forEach((l) => l()) }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => vi.useRealTimers())

describe('metadata auto sync', () => {
  it('pushes once after changes settle', async () => {
    const h = harness()
    h.change('b')
    await vi.advanceTimersByTimeAsync(AUTO_SYNC_DELAY_MS - 1)
    h.change('c')
    await vi.advanceTimersByTimeAsync(AUTO_SYNC_DELAY_MS)
    expect(h.push).toHaveBeenCalledTimes(1)
    expect(h.state.pushed).toBe('c')
    h.emit()
    await vi.advanceTimersByTimeAsync(AUTO_SYNC_DELAY_MS * 2)
    expect(h.push).toHaveBeenCalledTimes(1)
    h.stop()
  })

  it('stays quiet when not configured', async () => {
    const h = harness()
    h.state.ready = false
    await vi.advanceTimersByTimeAsync(AUTO_SYNC_DELAY_MS * 2)
    expect(h.push).not.toHaveBeenCalled()
    h.stop()
  })

  it('waits before retrying a failed push', async () => {
    const h = harness()
    h.state.fail = true
    await vi.advanceTimersByTimeAsync(AUTO_SYNC_DELAY_MS)
    expect(h.push).toHaveBeenCalledTimes(1)
    h.emit()
    await vi.advanceTimersByTimeAsync(AUTO_SYNC_RETRY_MS - AUTO_SYNC_DELAY_MS)
    expect(h.push).toHaveBeenCalledTimes(1)
    h.state.fail = false
    await vi.advanceTimersByTimeAsync(AUTO_SYNC_DELAY_MS * 2)
    expect(h.push).toHaveBeenCalledTimes(2)
    h.stop()
  })
})
