import { describe, expect, it } from 'vitest'
import {
  accountExportFileName,
  buildAccountExportFile,
  parseAccountExportFile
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
          platformId: 'meta-loai',
          handle: 'b@example.com',
          credential: { kind: 'loai-remote-import', email: 'b@example.com', cookies: [] }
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
