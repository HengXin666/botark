/**
 * Server-side WebSocket keepalive for the web gateway (botark#110): ping every
 * interval, terminate a socket that did not answer the previous ping. Half-open
 * connections (laptop sleep, network switch, frozen tab) are dropped within two
 * intervals instead of lingering until TCP gives up, so the client reconnects and
 * resyncs instead of silently missing Hark activity frames.
 */
import type { WebSocket } from 'ws'

export const WS_HEARTBEAT_MS = 25_000

type HeartbeatSocket = Pick<WebSocket, 'ping' | 'terminate' | 'on' | 'off' | 'readyState'>

export function startWsHeartbeat(ws: HeartbeatSocket, intervalMs = WS_HEARTBEAT_MS): () => void {
  let alive = true
  const onPong = (): void => {
    alive = true
  }
  // Any inbound frame proves the peer is there, not only a pong
  const onMessage = (): void => {
    alive = true
  }
  ws.on('pong', onPong)
  ws.on('message', onMessage)
  const timer = setInterval(() => {
    if (ws.readyState !== 1) return
    if (!alive) {
      stop()
      ws.terminate()
      return
    }
    alive = false
    try {
      ws.ping()
    } catch {
      /* close follows */
    }
  }, intervalMs)
  timer.unref?.()
  let stopped = false
  function stop(): void {
    if (stopped) return
    stopped = true
    clearInterval(timer)
    ws.off('pong', onPong)
    ws.off('message', onMessage)
  }
  return stop
}
