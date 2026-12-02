import { extractHandle, getAuthSession, HarkApiError, type HarkAuthSession } from './harkClient'

export type HarkSessionProbe =
  | {
      session: NonNullable<HarkAuthSession>
      handle?: string
      displayName?: string
      userId?: string
    }
  | {
      signedIn: false
      /** The probe itself failed (network/proxy), so do NOT treat this as a sign-out. */
      unavailable?: boolean
      /** Upstream failure detail, used by the UI to distinguish a Cloudflare-blocked proxy from a signed-out account. */
      error?: { status?: number; code?: string; message: string }
    }

export async function probeHarkSession(accountId: string): Promise<HarkSessionProbe> {
  try {
    const session = await getAuthSession(accountId)
    if (session && (session.user || session.session)) {
      return { session, ...extractHandle(session) }
    }
  } catch (error) {
    // An invalid session must not be authenticated merely because cookies remain.
    // A network/proxy failure is different from an explicit signed-out response:
    // it must not tear down the status watcher that keeps this account observed.
    if (process.env['BOTHUB_HARK_DEBUG'] === '1') {
      console.warn('[hark] get-session probe failed')
    }
    const detail =
      error instanceof HarkApiError
        ? { ...(error.status ? { status: error.status } : {}), ...(error.code ? { code: error.code } : {}), message: error.message }
        : { message: error instanceof Error ? error.message : String(error) }
    return { signedIn: false, unavailable: true, error: detail }
  }
  return { signedIn: false }
}
