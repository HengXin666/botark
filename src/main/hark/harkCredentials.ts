import { looksLikeSessionCookie, sessionForAccount } from './harkClient'

/** The account's Hark session cookies as the JSON array importHarkCredentials accepts; '' when signed out. */
export async function exportHarkCredentials(accountId: string): Promise<string> {
  const cookies = await sessionForAccount(accountId).cookies.get({})
  const rows = cookies
    .filter((cookie) => looksLikeSessionCookie(cookie.name) && cookie.value)
    .map((cookie) => ({ name: cookie.name, value: cookie.value, domain: cookie.domain, path: cookie.path || '/' }))
  return rows.length > 0 ? JSON.stringify(rows) : ''
}
