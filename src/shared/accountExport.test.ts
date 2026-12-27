import { describe, expect, it } from 'vitest'
import {
  accountExportFileName,
  buildAccountExportFile,
  parseAccountExportFile,
  runAccountImport,
  type ExportedAccount
} from './accountExport'

describe('account export file', () => {
  it('round-trips through build and parse', () => {
    const file = buildAccountExportFile(
      [
        {
          accountId: 'acc_1',
          platformId: 'hark',
          botName: 'Bot A',
          groupName: '组一',
          handle: 'a@example.com',
          credential: { kind: 'hark-cookies', cookies: [{ name: 'n', value: 'v' }] }
        },
        {
          accountId: 'acc_2',
          platformId: 'meta-x',
          handle: 'b@example.com',
          credential: { kind: 'remote-import', email: 'b@example.com', cookies: [] }
        }
      ],
      new Date('2026-12-27T00:00:00.000Z')
    )
    const parsed = parseAccountExportFile(JSON.stringify(file))
    expect(parsed.exportedAt).toBe('2026-12-27T00:00:00.000Z')
    expect(parsed.accounts).toHaveLength(2)
    expect(parsed.accounts[0]?.credential).toEqual({ kind: 'hark-cookies', cookies: [{ name: 'n', value: 'v' }] })
    expect(parsed.warning).toContain('敏感凭证')
  })

  it('rejects foreign or empty files', () => {
    expect(() => parseAccountExportFile('{}')).toThrow('不是 BotArk 账号导出文件')
    expect(() => parseAccountExportFile('nope')).toThrow('不是合法的 JSON')
    expect(() =>
      parseAccountExportFile(JSON.stringify({ format: 'botark-account-export', version: 1, accounts: [] }))
    ).toThrow('没有可导入的账号')
  })

  it('makes a safe file name', () => {
    expect(accountExportFileName('a/b:c', 3)).toBe('botark-accounts-a b c-3.json')
    expect(accountExportFileName('', 1)).toBe('botark-accounts-accounts-1.json')
  })
})

describe('account import never overwrites existing credentials', () => {
  function fakeStore(): {
    creds: Map<string, Record<string, unknown>>
    importOne: (account: ExportedAccount) => Promise<ExportedAccount>
    calls: string[]
  } {
    const creds = new Map<string, Record<string, unknown>>([['acc_1', { kind: 'hark-cookies', token: 'original' }]])
    const calls: string[] = []
    return {
      creds,
      calls,
      importOne: async (account) => {
        calls.push(account.accountId)
        if (account.platformId === 'nope') throw new Error('该平台暂不支持导入: nope')
        creds.set(account.accountId, account.credential)
        return account
      }
    }
  }

  it('skips an account whose id already exists and leaves its credential untouched', async () => {
    const store = fakeStore()
    const result = await runAccountImport(
      [
        { accountId: 'acc_1', platformId: 'hark', credential: { kind: 'hark-cookies', token: 'from-file' } },
        { accountId: 'acc_2', platformId: 'hark', credential: { kind: 'hark-cookies', token: 'new' } }
      ],
      ['acc_1'],
      store.importOne
    )
    expect(store.creds.get('acc_1')).toEqual({ kind: 'hark-cookies', token: 'original' })
    expect(store.calls).toEqual(['acc_2'])
    expect(result.existing.map((a) => a.accountId)).toEqual(['acc_1'])
    expect(result.imported.map((a) => a.accountId)).toEqual(['acc_2'])
    expect(result.skipped).toEqual([])
    expect(JSON.stringify(result.existing)).not.toContain('from-file')
  })

  it('counts a repeated id in one file as existing, keeps failures separate', async () => {
    const store = fakeStore()
    const result = await runAccountImport(
      [
        { accountId: 'acc_3', platformId: 'hark', credential: { token: 'first' } },
        { accountId: 'acc_3', platformId: 'hark', credential: { token: 'second' } },
        { accountId: 'acc_4', platformId: 'nope', credential: {} }
      ],
      [],
      store.importOne
    )
    expect(store.creds.get('acc_3')).toEqual({ token: 'first' })
    expect(result.imported).toHaveLength(1)
    expect(result.existing.map((a) => a.accountId)).toEqual(['acc_3'])
    expect(result.skipped.map((s) => s.accountId)).toEqual(['acc_4'])
  })
})
