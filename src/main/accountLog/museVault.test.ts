import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Cookie = { name: string; value: string; domain: string; path: string; secure?: boolean; httpOnly?: boolean; sameSite?: string; expirationDate?: number }

const partitions = new Map<string, { cookies: Cookie[]; session: unknown }>()

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  session: {
    fromPartition: (partition: string) => {
      let entry = partitions.get(partition)
      if (!entry) {
        const cookies: Cookie[] = []
        entry = {
          cookies,
          session: {
            cookies: {
              get: async (filter?: { name?: string }) =>
                filter?.name ? cookies.filter((c) => c.name === filter.name) : cookies.slice(),
              set: async (details: Record<string, unknown>) => {
                const next: Cookie = {
                  name: String(details['name']),
                  value: String(details['value']),
                  domain: String(details['domain'] ?? ''),
                  path: String(details['path'] ?? '/'),
                  secure: details['secure'] !== false,
                  httpOnly: details['httpOnly'] === true,
                  sameSite: String(details['sameSite'] ?? ''),
                  expirationDate: details['expirationDate'] as number | undefined
                }
                const at = cookies.findIndex((c) => c.name === next.name && c.domain === next.domain && c.path === next.path)
                if (at >= 0) cookies[at] = next
                else cookies.push(next)
              },
              remove: async (url: string, name: string) => {
                const host = new URL(url).hostname.replace(/^\./, '')
                for (let i = cookies.length - 1; i >= 0; i -= 1) {
                  const c = cookies[i]!
                  if (c.name !== name) continue
                  if (c.domain.replace(/^\./, '') === host) cookies.splice(i, 1)
                }
              },
              flushStore: async () => undefined
            },
            clearStorageData: async (options?: { storages?: string[] }) => {
              if (!options?.storages || options.storages.includes('cookies')) cookies.length = 0
            }
          }
        }
        partitions.set(partition, entry)
      }
      return entry.session
    }
  }
}))
vi.mock('../webContentsViewManager', () => ({
  partitionForAccount: (id: string) => `persist:${id}`
}))

const { applyMuseVaultSnapshot, applyMuseVaultCookies, collectMuseVault, readMuseVaultCookies } = await import('./museVault')
const { clearMuseAuthCookies } = await import('./museVault')

function cookie(name: string, value: string, domain = '.muse.ai'): Cookie {
  return { name, value, domain, path: '/', secure: true, httpOnly: true, sameSite: 'lax' }
}

function localIds(map: Record<string, string>) {
  return { get: (account: string) => map[account] }
}

describe('Muse session vault', () => {
  beforeEach(() => {
    partitions.clear()
  })
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('exports only accounts with a non-empty hatch_sess', async () => {
    await applyMuseVaultCookiesInternal('acc_live', [cookie('hatch_sess', 'sess-live'), cookie('hatch_gw', 'gw-live')])
    await applyMuseVaultCookiesInternal('acc_empty', [cookie('hatch_gw', 'gw-only')])
    const vault = await collectMuseVault(
      [
        { account: 'meta-muse:live@lolioa.com', platformId: 'meta-muse' },
        { account: 'meta-muse:empty@lolioa.com', platformId: 'meta-muse' },
        { account: 'hark:live@lolioa.com', platformId: 'hark' }
      ],
      localIds({ 'meta-muse:live@lolioa.com': 'acc_live', 'meta-muse:empty@lolioa.com': 'acc_empty' })
    )
    expect(Object.keys(vault)).toEqual(['meta-muse:live@lolioa.com'])
    expect(vault['meta-muse:live@lolioa.com']?.platformId).toBe('meta-muse')
    expect(vault['meta-muse:live@lolioa.com']?.cookies.map((c) => c.name).sort()).toEqual(['hatch_gw', 'hatch_sess'])
  })

  it('replaces a stale session and keeps unrelated cookies', async () => {
    await applyMuseVaultCookiesInternal('acc_keep', [cookie('hatch_sess', 'old')])
    partitions.get('persist:acc_keep')!.cookies.push(cookie('theme', 'dark'))
    const applied = await applyMuseVaultSnapshot(
      {
        'meta-muse:a@lolioa.com': {
          platformId: 'meta-muse',
          cookies: [
            { name: 'hatch_sess', value: 'new', domain: '.muse.ai', path: '/', secure: true, httpOnly: true, sameSite: 'lax' },
            { name: 'hatch_gw', value: 'gw', domain: '.muse.ai', path: '/', secure: true, httpOnly: true, sameSite: 'lax' }
          ]
        },
        'meta-muse:missing@lolioa.com': { platformId: 'meta-muse', cookies: [cookie('hatch_sess', 'x')] }
      },
      localIds({ 'meta-muse:a@lolioa.com': 'acc_keep' })
    )
    expect(applied).toEqual(['acc_keep'])
    const cookies = partitions.get('persist:acc_keep')!.cookies
    expect(cookies.find((c) => c.name === 'hatch_sess')?.value).toBe('new')
    expect(cookies.some((c) => c.name === 'hatch_gw' && c.value === 'gw')).toBe(true)
    expect(cookies.some((c) => c.name === 'theme' && c.value === 'dark')).toBe(true)
    expect([...partitions.keys()].some((key) => key.includes('missing'))).toBe(false)
  })

  it('never applies a snapshot without hatch_sess and never touches other platforms', async () => {
    await applyMuseVaultCookiesInternal('acc_safe', [cookie('hatch_sess', 'keep')])
    const applied = await applyMuseVaultSnapshot(
      {
        'meta-muse:a@lolioa.com': { platformId: 'meta-muse', cookies: [{ name: 'hatch_gw', value: 'gw-only' }] },
        'hark:a@lolioa.com': { platformId: 'hark', cookies: [cookie('hatch_sess', 'bad')] }
      },
      localIds({ 'meta-muse:a@lolioa.com': 'acc_safe', 'hark:a@lolioa.com': 'acc_hark' })
    )
    expect(applied).toEqual([])
    expect(partitions.get('persist:acc_safe')!.cookies.find((c) => c.name === 'hatch_sess')?.value).toBe('keep')
    expect(partitions.has('persist:acc_hark')).toBe(false)
  })

  it('reads back only muse.ai cookies with a session', async () => {
    await applyMuseVaultCookiesInternal('acc_read', [cookie('hatch_sess', 's1'), cookie('hatch_gw', 'g1')])
    const rows = await readMuseVaultCookies('acc_read')
    expect(rows.map((r) => r.name).sort()).toEqual(['hatch_gw', 'hatch_sess'])
  })

  it('replaces cookies that were stored under a different domain form', async () => {
    await applyMuseVaultCookies('acc_domain', [{ ...cookie('hatch_sess', 'old'), domain: 'muse.ai' }])
    const applied = await applyMuseVaultCookies('acc_domain', [cookie('hatch_sess', 'new', '.muse.ai')])
    expect(applied).toBe(1)
    const cookies = partitions.get('persist:acc_domain')!.cookies.filter((c) => c.name === 'hatch_sess')
    expect(cookies.map((c) => c.value)).toEqual(['new'])
  })

  it('drops every muse auth cookie but keeps unrelated cookies', async () => {
    await applyMuseVaultCookiesInternal('acc_clear', [cookie('hatch_sess', 's'), cookie('hatch_gw', 'g')])
    partitions.get('persist:acc_clear')!.cookies.push({ ...cookie('theme', 'dark'), domain: 'muse.ai' })
    const ses = partitions.get('persist:acc_clear')!.session as Electron.Session
    await clearMuseAuthCookies(ses)
    const left = partitions.get('persist:acc_clear')!.cookies
    expect(left.map((c) => c.name)).toEqual(['theme'])
  })

  it('rewrites the jar when asked to apply the same auth set after restart', async () => {
    await applyMuseVaultCookies('acc_again', [cookie('hatch_sess', 'a')])
    const applied = await applyMuseVaultCookies('acc_again', [cookie('hatch_sess', 'a')])
    expect(applied).toBe(0)
    expect(partitions.get('persist:acc_again')!.cookies.filter((c) => c.name === 'hatch_sess').length).toBe(1)
  })
})

async function applyMuseVaultCookiesInternal(accountId: string, cookies: Cookie[]): Promise<number> {
  return applyMuseVaultCookies(accountId, cookies)
}
