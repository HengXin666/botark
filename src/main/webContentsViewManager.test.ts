import { beforeEach, describe, expect, it, vi } from 'vitest'

const electronMock = vi.hoisted(() => ({
  rawUa:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) BotArk/1.4.0 Chrome/136.0.0.0 Electron/45.2.1 Safari/537.36',
  instances: [] as Array<{ options: any; view: any }>,
  sessions: [] as Array<{
    partition: string
    getUserAgent: any
    setUserAgent: any
    clearStorageData: any
    clearCache: any
  }>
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
        setUserAgent: vi.fn(),
        loadURL: vi.fn(() => Promise.resolve()),
        isDestroyed: () => contents.destroyed,
        close: vi.fn(() => { contents.destroyed = true })
      }
      this.webContents = contents
      electronMock.instances.push({ options, view: this })
    }
  }
  return {
    session: {
      fromPartition: vi.fn((partition: string) => {
        const ses = {
          partition,
          getUserAgent: vi.fn(() => electronMock.rawUa),
          setUserAgent: vi.fn(),
          clearStorageData: vi.fn(),
          clearCache: vi.fn()
        }
        electronMock.sessions.push(ses)
        return ses
      })
    },
    shell: { openExternal: vi.fn() },
    WebContentsView: FakeView
  }
})

import { cleanEmbeddedUserAgent, WebContentsViewManager } from './webContentsViewManager'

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
    electronMock.sessions.length = 0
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

  it('sets a clean Chrome UA on both the partition session and the view', () => {
    manager.create({ botId: 'bot-1', accountId: 'account-1', label: 'View 1' })
    const [entry] = electronMock.instances
    const session = electronMock.sessions.find(
      (candidate) => candidate.partition === entry.options.webPreferences.partition
    )
    expect(session).toBeDefined()
    const sessionUa = session!.setUserAgent.mock.calls[0]?.[0] as string
    const viewUa = entry.view.webContents.setUserAgent.mock.calls[0]?.[0] as string
    expect(sessionUa).toBe(viewUa)
    expect(sessionUa).toContain('Chrome/')
    expect(sessionUa).not.toMatch(/Electron\//i)
    expect(sessionUa).not.toMatch(/BotArk\//i)
    expect(sessionUa).not.toMatch(/BotHub\//i)
  })

  it('falls back to a standard Chrome UA when the raw UA has no Chrome token', () => {
    const cleaned = cleanEmbeddedUserAgent('Electron/45.2.1 BotArk/1.4.0')
    expect(cleaned).toContain('Chrome/')
    expect(cleaned).not.toMatch(/Electron\//i)
    expect(cleaned).not.toMatch(/BotArk\//i)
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

  it('destroys only the target account views', () => {
    const firstAccountView = manager.create({ botId: 'bot-1', accountId: 'account-1' }).viewId
    const otherAccountView = manager.create({ botId: 'bot-1', accountId: 'account-2' }).viewId
    const secondWindowView = manager.create({ botId: 'bot-2', accountId: 'account-1' }).viewId

    manager.destroyForAccount('account-1')

    expect(manager.getView(firstAccountView)).toBeUndefined()
    expect(manager.getView(secondWindowView)).toBeUndefined()
    expect(manager.getView(otherAccountView)).toBeDefined()
    expect(electronMock.instances[0].view.webContents.destroyed).toBe(true)
    expect(electronMock.instances[1].view.webContents.destroyed).toBe(false)
    expect(electronMock.instances[2].view.webContents.destroyed).toBe(true)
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
