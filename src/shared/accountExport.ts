// Account credential export file shared by main (collect/write/import) and renderer (menus).
// The per-account credential payload matches the existing import path of its platform:
// meta platform -> remoteImport body, hark -> importCredentials cookie JSON, dot -> AT/RT JSON,
// grok -> setAccessToken input, heymomo/hermes/antigravity -> their configure/cookie inputs.

export const ACCOUNT_EXPORT_CHANNELS = {
  exportAccounts: 'bothub:account-export:export',
  importAccounts: 'bothub:account-export:import'
} as const

export const ACCOUNT_EXPORT_FORMAT = 'botark-account-export'
export const ACCOUNT_EXPORT_VERSION = 1
export const ACCOUNT_EXPORT_WARNING =
  '含敏感凭证: 拿到此文件的人可直接登录这些账号, 只分享给可信的人, 用完删除'

export interface AccountExportTarget {
  accountId: string
  platformId: string
  botName?: string
  groupName?: string
  handle?: string
  displayName?: string
}

export interface AccountExportRequest {
  targets: AccountExportTarget[]
  suggestedName: string
}

export interface ExportedAccount extends AccountExportTarget {
  credential: Record<string, unknown>
}

export interface AccountExportFile {
  format: typeof ACCOUNT_EXPORT_FORMAT
  version: typeof ACCOUNT_EXPORT_VERSION
  exportedAt: string
  warning: string
  accounts: ExportedAccount[]
}

export interface AccountExportSkipped {
  accountId: string
  platformId: string
  reason: string
}

export interface AccountExportResult {
  canceled: boolean
  filePath?: string
  exported: number
  skipped: AccountExportSkipped[]
}

export interface ImportedAccount {
  accountId: string
  platformId: string
  botName?: string
  groupName?: string
  handle?: string
  displayName?: string
}

export interface AccountImportRequest {
  /** Account ids already on this client; these are skipped and their credentials never touched. */
  existingAccountIds: string[]
}

export interface AccountImportResult {
  canceled: boolean
  imported: ImportedAccount[]
  /** Already on this client (or repeated in the file): skipped, stored credentials left as they were. */
  existing: ImportedAccount[]
  /** Failed to import (bad payload, unsupported platform). */
  skipped: AccountExportSkipped[]
}

function importedView(account: ExportedAccount): ImportedAccount {
  return {
    accountId: account.accountId,
    platformId: account.platformId,
    botName: account.botName,
    groupName: account.groupName,
    handle: account.handle,
    displayName: account.displayName
  }
}

/**
 * Import the accounts of a parsed file. An account whose id already exists on this
 * client (or appeared earlier in the same file) is skipped before any credential is
 * written: import never silently overwrites stored credentials. Updating credentials
 * of an existing account is not this path.
 */
export async function runAccountImport(
  accounts: ExportedAccount[],
  existingAccountIds: Iterable<string>,
  importOne: (account: ExportedAccount) => Promise<ImportedAccount>
): Promise<Omit<AccountImportResult, 'canceled'>> {
  const taken = new Set(existingAccountIds)
  const imported: ImportedAccount[] = []
  const existing: ImportedAccount[] = []
  const skipped: AccountExportSkipped[] = []
  for (const account of accounts) {
    if (taken.has(account.accountId)) {
      existing.push(importedView(account))
      continue
    }
    taken.add(account.accountId)
    try {
      imported.push(await importOne(account))
    } catch (error) {
      skipped.push({
        accountId: account.accountId,
        platformId: account.platformId,
        reason: error instanceof Error ? error.message : String(error)
      })
    }
  }
  return { imported, existing, skipped }
}

export function buildAccountExportFile(accounts: ExportedAccount[], exportedAt = new Date()): AccountExportFile {
  return {
    format: ACCOUNT_EXPORT_FORMAT,
    version: ACCOUNT_EXPORT_VERSION,
    exportedAt: exportedAt.toISOString(),
    warning: ACCOUNT_EXPORT_WARNING,
    accounts
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** Parse an export file; throws with a user-readable reason on anything else. */
export function parseAccountExportFile(raw: string): AccountExportFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('不是合法的 JSON 文件')
  }
  if (!isRecord(parsed) || parsed['format'] !== ACCOUNT_EXPORT_FORMAT) {
    throw new Error('不是 BotArk 账号导出文件')
  }
  if (parsed['version'] !== ACCOUNT_EXPORT_VERSION) {
    throw new Error('导出文件版本不受支持: ' + String(parsed['version']))
  }
  if (!Array.isArray(parsed['accounts'])) throw new Error('导出文件缺少 accounts')
  const accounts: ExportedAccount[] = []
  for (const row of parsed['accounts']) {
    if (!isRecord(row)) continue
    const accountId = str(row['accountId'])
    const platformId = str(row['platformId'])
    if (!accountId || !platformId || !isRecord(row['credential'])) continue
    accounts.push({
      accountId,
      platformId,
      botName: str(row['botName']),
      groupName: str(row['groupName']),
      handle: str(row['handle']),
      displayName: str(row['displayName']),
      credential: row['credential']
    })
  }
  if (accounts.length === 0) throw new Error('导出文件里没有可导入的账号')
  return {
    format: ACCOUNT_EXPORT_FORMAT,
    version: ACCOUNT_EXPORT_VERSION,
    exportedAt: str(parsed['exportedAt']) ?? '',
    warning: str(parsed['warning']) ?? ACCOUNT_EXPORT_WARNING,
    accounts
  }
}

/** Safe file name stem from a bot/group name. */
export function accountExportFileName(label: string, count: number): string {
  const clean = [...label]
    .map((ch) => ('\\/:*?"<>|'.includes(ch) || ch.charCodeAt(0) < 32 ? ' ' : ch))
    .join('')
  const stem = clean.replace(/\s+/g, ' ').trim().slice(0, 40) || 'accounts'
  return `botark-accounts-${stem}-${count}.json`
}
