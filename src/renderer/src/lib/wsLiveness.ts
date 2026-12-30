/**
 * Web bridge WebSocket liveness (botark#110). Browsers cannot see protocol-level
 * pings, so the bridge sends an app-level `ping` (the gateway answers `pong`) and
 * treats a socket that delivered nothing for WS_STALE_MS as half-open: it is
 * dropped and redialed instead of waiting for the tab to become visible again.
 */

/** How often the bridge pings the gateway while the socket is open. */
export const WS_PING_MS = 20_000
/** No frame at all (pong, event, result) for this long: the socket is considered dead. */
export const WS_STALE_MS = 50_000
const RECONNECT_BASE_MS = 1_500
const RECONNECT_MAX_MS = 30_000

/** Delay before reconnect attempt `attempt` (1-based): 1.5s, 3s, 6s ... capped at 30s. */
export function webReconnectDelay(attempt: number): number {
  const n = Math.max(1, Math.floor(attempt))
  return Math.min(RECONNECT_BASE_MS * 2 ** (n - 1), RECONNECT_MAX_MS)
}

/** True when an open socket has been silent long enough to be treated as half-open. */
export function isWsStale(lastSeenAt: number, now: number, staleMs = WS_STALE_MS): boolean {
  return now - lastSeenAt >= staleMs
}
