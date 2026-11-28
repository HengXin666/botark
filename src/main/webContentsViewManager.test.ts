import { beforeEach, describe, expect, it, vi } from 'vitest'

const electronMock = vi.hoisted(() => ({
  instances: [] as Array<{ options: any; view: any }>
}))

vi.mock('electron', () => {
  class FakeView {
    webContents: any
    setBackgroundColor = vi.fn()
    setBounds = vi.fn()
    constructor(options?: any) {
      const contents: any = {
        destroyed: false,
        on: vi.fn(),
        setWindowOpenHandler: vi.fn(),
        loadURL: vi.fn(() => Promise.resolve()),
        isDestroyed: () => contents.destroyed,
        close: vi.fn(() => { contents.destroyed = true })
      }
      this.webContents = contents
      electronMock.instances.push({ options, view: this })
    }
  }
  return {
    session: { fromPartition: vi.fn(() => ({ clearStorageData: vi.fn(), clearCache: vi.fn() })) },
    shell: { openExternal: vi.fn() },
    WebContentsView: FakeView
  }
})

import { WebContentsViewManager } from './webContentsViewManager'

function fakeWindow() {
  return {
    webContents: { on: vi.fn() },
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    on: vi.fn(),
    isDestroyed: () => false
  } as never
}

const bounds = { x: 0, y: 0, width: 10, height: 10 }

describe('WebContentsViewManager warm view cache', () => {
  let manager: WebContentsViewManager

  beforeEach(() => {
    electronMock.instances.length = 0
    manager = new WebContentsViewManager(fakeWindow())
  })

  function createView(index: number): string {
    return manager.create({ botId: 'bot-1', accountId: `account-${index + 1}`, label: `View ${index + 1}` }).viewId
  }

  function attachViews(count: number): string[] {
    return Array.from({ length: count }, (_, index) => {
      const viewId = createView(index)
      manager.attach(viewId, bounds)
      return viewId
    })
  }

  it('creates each view with background throttling disabled', () => {
    manager.create({ botId: 'bot-1', accountId: 'account-1', label: 'View 1' })
    const [entry] = electronMock.instances
    expect(entry.options.webPreferences.backgroundThrottling).toBe(false)
    expect(entry.options.webPreferences.partition).toContain('persist:')
  })

  it('keeps the first twelve attached views alive', () => {
    const viewIds = attachViews(12)
    for (let index = 0; index < 12; index += 1) {
      expect(manager.getView(viewIds[index])).toBeDefined()
      expect(electronMock.instances[index].view.webContents.destroyed).toBe(false)
    }
    expect(manager.list()).toHaveLength(12)
  })

  it('evicts the least recently used view when the thirteenth tab attaches', () => {
    const viewIds = attachViews(12)
    expect(electronMock.instances[0].view.webContents.destroyed).toBe(false)
    const thirteenth = createView(12)
    manager.attach(thirteenth, bounds)
    viewIds.push(thirteenth)
    expect(manager.getView(viewIds[0])).toBeUndefined()
    expect(electronMock.instances[0].view.webContents.destroyed).toBe(true)
    expect(manager.getView(viewIds[12])).toBeDefined()
    expect(manager.list()).toHaveLength(12)
  })

  it('never evicts the currently attached view', () => {
    const viewIds: string[] = []
    for (let index = 0; index < 15; index += 1) {
      const viewId = createView(index)
      viewIds.push(viewId)
      manager.attach(viewId, bounds)
      expect(manager.getView(viewId)).toBeDefined()
      expect(electronMock.instances[index].view.webContents.destroyed).toBe(false)
    }
    expect(manager.list().filter((info) => info.attached).map((info) => info.viewId)).toEqual([viewIds[14]])
    expect(manager.list()).toHaveLength(12)
  })

  it('keeps a detached view warm for thirty minutes', () => {
    vi.useFakeTimers()
    try {
      const viewIds = attachViews(2)
      vi.advanceTimersByTime(29 * 60_000)
      expect(manager.getView(viewIds[0])).toBeDefined()
      vi.advanceTimersByTime(60_000)
      expect(manager.getView(viewIds[0])).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})
