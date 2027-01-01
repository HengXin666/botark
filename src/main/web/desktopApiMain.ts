/**
 * Electron glue for the desktop local REST API (see desktopApi.ts).
 * Reuses the web gateway's RestApi construction (restApiHost.ts) and IPC
 * plumbing (ipcCapture.ts) against the real desktop main window.
 */
import { app } from 'electron'
import {
  desktopApiConfig,
  ensureLocalApiToken,
  LOCAL_TOKEN_KEY_ID,
  localApiTokenPath,
  localTokenAuthenticator,
  startDesktopApiServer,
  type DesktopApiServer
} from './desktopApi'
import { createRestApiHost, type RestApiHost } from './restApiHost'

let running: { server: DesktopApiServer; host: RestApiHost } | null = null
let starting: Promise<number> | null = null

/**
 * Start the REST-only server. Never throws: a busy port or any other failure
 * is logged and the desktop app keeps running without the local API.
 * Returns the bound port, or 0 when disabled/failed.
 */
export function startDesktopApi(): Promise<number> {
  if (running) return Promise.resolve(running.server.port)
  if (starting) return starting
  starting = (async () => {
    const config = desktopApiConfig()
    if (!config.enabled) {
      console.log('[desktop-api] disabled by BOTARK_DESKTOP_API=0')
      return 0
    }
    let host: RestApiHost | null = null
    try {
      const dir = app.getPath('userData')
      const token = ensureLocalApiToken(dir)
      host = createRestApiHost({
        mode: 'desktop',
        extraAuth: localTokenAuthenticator(token),
        extraActiveKeyIds: [LOCAL_TOKEN_KEY_ID],
        // The desktop renderer owns groups/bot names and pushes them outward;
        // accepting a metadata patch here would be overwritten by its next snapshot.
        applyWorkspaceMetadata: undefined,
        // Let the desktop UI finish its own startup before the history backfill.
        backfillDelayMs: 60_000
      })
      const restApi = host.restApi
      const server = await startDesktopApiServer((req, res, url) => restApi.handle(req, res, url), config.port)
      running = { server, host }
      console.log(
        '[desktop-api] REST API on http://127.0.0.1:' + server.port + '/api/v1 (token: ' + localApiTokenPath(dir) + ')'
      )
      return server.port
    } catch (error) {
      host?.dispose()
      console.warn('[desktop-api] not started:', error instanceof Error ? error.message : error)
      return 0
    } finally {
      starting = null
    }
  })()
  return starting
}

export async function stopDesktopApi(): Promise<void> {
  const current = running
  running = null
  if (!current) return
  current.host.dispose()
  await current.server.close().catch(() => undefined)
}

export function currentDesktopApiPort(): number {
  return running?.server.port ?? 0
}
