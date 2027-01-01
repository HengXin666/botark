/**
 * IPC pass-through plumbing shared by the web gateway (BOTARK_WEB=1) and the
 * desktop local REST API.
 *
 * captureIpcHandlers() records every handler registerXxxIpc() installs while
 * still registering it with Electron as usual, so the desktop renderer keeps
 * working unchanged. invokeCapturedHandler() then dispatches the same handler
 * in-process for remote callers (WebSocket bridge, REST API), with a synthetic
 * event whose sender is the host window: the hidden host in web mode, the real
 * main window in desktop mode.
 *
 * setIpcHostWindow() also patches that window's webContents.send so every
 * main-process event a module pushes to "the renderer" is seen by the
 * listeners registered with onHostWindowSend() (websocket broadcast, REST SSE
 * relay). The original send still runs first, so the desktop UI is unaffected.
 */
import { ipcMain, type BrowserWindow } from 'electron'

export type IpcHandler = (event: unknown, ...args: unknown[]) => unknown
export type HostSendListener = (channel: string, args: unknown[]) => void

let captured = false
let hostWindow: BrowserWindow | null = null
const invokeHandlers = new Map<string, IpcHandler>()
const eventHandlers = new Map<string, IpcHandler>()
const sendListeners = new Set<HostSendListener>()

/**
 * Record the handlers that registerXxxIpc() installs. Call this before any
 * registerXxxIpc() call. Idempotent.
 */
export function captureIpcHandlers(): void {
  if (captured) return
  captured = true

  const originalHandle = ipcMain.handle.bind(ipcMain)
  ;(ipcMain as any).handle = (channel: string, listener: IpcHandler) => {
    invokeHandlers.set(channel, listener)
    return originalHandle(channel, listener as never)
  }

  const originalOn = ipcMain.on.bind(ipcMain)
  ;(ipcMain as any).on = (channel: string, listener: IpcHandler) => {
    eventHandlers.set(channel, listener)
    return originalOn(channel, listener as never)
  }
}

export function serializeError(error: unknown): Record<string, unknown> {
  const err = error as { name?: string; message?: string; code?: unknown; status?: unknown }
  return {
    name: err?.name || 'Error',
    message: err?.message || String(error),
    ...(err?.code !== undefined ? { code: err.code } : {}),
    ...(err?.status !== undefined ? { status: err.status } : {})
  }
}

function currentHost(): BrowserWindow {
  if (!hostWindow || hostWindow.isDestroyed?.()) throw new Error('IPC host window is not ready')
  return hostWindow
}

export function fakeIpcEvent(): unknown {
  const window = currentHost()
  return {
    sender: window.webContents,
    senderFrame: window.webContents.mainFrame,
    frameId: 0,
    processId: 0,
    ports: []
  }
}

export function hasCapturedHandler(channel: string): boolean {
  return invokeHandlers.has(channel)
}

/** Dispatch one captured ipcMain.handle handler directly; used by the REST API. */
export async function invokeCapturedHandler(channel: string, args: unknown[] = []): Promise<unknown> {
  const handler = invokeHandlers.get(channel)
  if (!handler) throw new Error('No IPC handler registered for ' + channel)
  return await handler(fakeIpcEvent(), ...args)
}

/** The captured ipcMain.on listener for a channel, if any. */
export function capturedEventHandler(channel: string): IpcHandler | undefined {
  return eventHandlers.get(channel)
}

/** Listen to every webContents.send on the host window; returns an unsubscribe. */
export function onHostWindowSend(listener: HostSendListener): () => void {
  sendListeners.add(listener)
  return () => sendListeners.delete(listener)
}

function patchSend(window: BrowserWindow): void {
  const contents = window.webContents as unknown as {
    send: (channel: string, ...args: unknown[]) => void
    __botarkWebPatched?: boolean
  }
  if (contents.__botarkWebPatched) return
  const original = contents.send.bind(contents)
  const patched = (channel: string, ...args: unknown[]): void => {
    try {
      original(channel, ...args)
    } catch {
      /* the window may be closing */
    }
    for (const listener of sendListeners) {
      try {
        listener(channel, args)
      } catch {
        /* a relay must never break the sender */
      }
    }
  }
  try {
    contents.send = patched
  } catch {
    Object.defineProperty(contents, 'send', { configurable: true, value: patched })
  }
  contents.__botarkWebPatched = true
}

/**
 * Make this window the sender of synthetic IPC events and relay its
 * webContents.send. Call again whenever the main/host window is re-created.
 */
export function setIpcHostWindow(window: BrowserWindow | null): void {
  hostWindow = window
  if (window) patchSend(window)
}

export function ipcHostWindow(): BrowserWindow | null {
  return hostWindow
}

/** Test-only: forget captured state. */
export function resetIpcCaptureForTests(): void {
  captured = false
  hostWindow = null
  invokeHandlers.clear()
  eventHandlers.clear()
  sendListeners.clear()
}
