/** Closes a Hark account partition's sockets once no request or live watch uses it */

export interface HarkConnectionHooks {
  isLive: (accountId: string) => boolean
  close: (accountId: string) => Promise<void>
}

let hooks: HarkConnectionHooks = { isLive: () => true, close: async () => undefined }
const inFlight = new Map<string, number>()

export function configureHarkConnections(next: HarkConnectionHooks): void {
  hooks = next
}

/** Run one request for the account; its sockets close afterwards unless the account is live */
export async function withHarkConnection<T>(accountId: string, run: () => Promise<T>): Promise<T> {
  const id = accountId.trim()
  inFlight.set(id, (inFlight.get(id) ?? 0) + 1)
  try {
    return await run()
  } finally {
    const left = (inFlight.get(id) ?? 1) - 1
    if (left > 0) inFlight.set(id, left)
    else inFlight.delete(id)
    releaseHarkConnections(id)
  }
}

/** Close the account's sockets when nothing is using them */
export function releaseHarkConnections(accountId: string): void {
  const id = accountId.trim()
  if (!id || inFlight.has(id) || hooks.isLive(id)) return
  void hooks.close(id).catch((error: unknown) => {
    console.warn('[hark] close connections failed', id, error instanceof Error ? error.message : String(error))
  })
}
