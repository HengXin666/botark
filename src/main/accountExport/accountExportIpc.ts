// Account credential export/import: collect per-platform credentials in main,
// write one JSON file the same client can import back. Credentials never log.
import { BrowserWindow, dialog, ipcMain, session as electronSession } from 'electron'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import {
  ACCOUNT_EXPORT_CHANNELS,
  buildAccountExportFile,
  parseAccountExportFile,
  type AccountExportRequest,
  type AccountExportResult,
  type AccountExportSkipped,
  type AccountExportTarget,
  type AccountImportResult,
  type ExportedAccount,
  type ImportedAccount
} from '@shared/accountExport'
import { partitionForAccount } from '../webContentsViewManager'
import { exportHarkCredentials } from '../hark/harkCredentials'
import { importHarkCredentials } from '../hark/harkClient'
import { findRemoteMmaiImport, applyRemoteMmaiCookies, importRemoteMmaiAccount } from '../mmai/remoteMmaiStore'
import { importDotCredentialsFromRaw, listStoredDotAccounts } from '../dot/dotClient'
import { getGrokMainAuth, setGrokMainAuth } from '../grok/grokAuthStore'
import { loadSandTokens, persistSandTokens, type SandTokens } from '../grok/grokSandAuth'
import { getHeyMomoAccount, saveHeyMomoAccount } from '../heymomo/heymomoStore'
import { getHermesAccount, saveHermesAccount } from '../hermes/hermesStore'

interface CookieRow {
  name: string
  value: string
  domain?: string
  path?: string
  expires?: number
  secure?: boolean
  httpOnly?: boolean
  sameSite?: string
}

async function partitionCookies(accountId: string, domain: string): Promise<CookieRow[]> {
  const ses = electronSession.fromPartition(partitionForAccount(accountId))
  const cookies = await ses.cookies.get({ domain })
  return cookies
    .filter((c) => c.name && c.value)
    .map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path || '/',
      ...(c.expirationDate ? { expires: c.expirationDate } : {}),
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: c.sameSite
    }))
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

async function collectCredential(target: AccountExportTarget): Promise<Record<string, unknown>> {
  const { accountId, platformId } = target
  switch (platformId) {
    case 'meta-mmai': {
      const cookies = await partitionCookies(accountId, 'mmai.ai')
      if (!cookies.some((c) => c.name === 'hatch_sess')) throw new Error('未登录或无会话 cookie')
      const remote = target.handle ? findRemoteMmaiImport(target.handle) : undefined
      const email = target.handle || remote?.email || ''
      return {
        kind: 'mmai-remote-import',
        email,
        inboxUrl: remote?.inboxUrl ?? '',
        displayName: target.displayName || remote?.displayName || email,
        cookies
      }
    }
    case 'hark': {
      const raw = await exportHarkCredentials(accountId)
      if (!raw) throw new Error('未登录或无会话 cookie')
      return {
        kind: 'hark-cookies',
        email: target.handle ?? '',
        displayName: target.displayName ?? '',
        sessionToken: raw,
        cookies: JSON.parse(raw) as unknown
      }
    }
    case 'dot': {
      const rec = listStoredDotAccounts().find((a) => a.accountId === accountId)
      if (!rec?.accessToken) throw new Error('无已存 Dot 凭证')
      return {
        kind: 'dot-tokens',
        access_token: rec.accessToken,
        ...(rec.refreshToken ? { refresh_token: rec.refreshToken } : {}),
        chatgptAccountId: rec.chatgptAccountId,
        email: rec.email ?? target.handle ?? ''
      }
    }
    case 'grok': {
      const sand = await loadSandTokens(accountId).catch(() => null)
      const main = getGrokMainAuth(accountId)
      const accessToken = sand?.accessToken || main?.accessToken || ''
      if (!accessToken) throw new Error('无已存 Grok 凭证')
      return {
        kind: 'grok-token',
        accessToken,
        ...(sand?.refreshToken ? { refreshToken: sand.refreshToken } : {}),
        ...(sand?.authId || main?.accountSlot ? { authId: sand?.authId || main?.accountSlot } : {}),
        ...(sand?.selectedTeamId || main?.teamId ? { selectedTeamId: sand?.selectedTeamId || main?.teamId } : {}),
        ...(sand?.xaiIssuer ? { xaiIssuer: sand.xaiIssuer } : {}),
        ...(sand?.xaiClientId ? { xaiClientId: sand.xaiClientId } : {}),
        ...(sand?.authKind ? { authKind: sand.authKind } : {})
      }
    }
    case 'heymomo': {
      const rec = getHeyMomoAccount(accountId)
      if (!rec?.cookie) throw new Error('无已存 Hey Momo 凭证')
      return { kind: 'heymomo-cookie', cookie: rec.cookie, displayName: rec.displayName ?? '' }
    }
    case 'hermes': {
      const rec = getHermesAccount(accountId)
      if (!rec?.baseUrl) throw new Error('无已存 Hermes 配置')
      return {
        kind: 'hermes-config',
        baseUrl: rec.baseUrl,
        ...(rec.apiKey ? { apiKey: rec.apiKey } : {}),
        ...(rec.model ? { model: rec.model } : {}),
        displayName: rec.displayName ?? ''
      }
    }
    case 'antigravity': {
      const ses = electronSession.fromPartition(partitionForAccount(accountId))
      const all = await ses.cookies.get({})
      const cookies = all
        .filter((c) => c.name && c.value && /(google|antigravity)/i.test(c.domain || ''))
        .map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path || '/',
          ...(c.expirationDate ? { expires: c.expirationDate } : {}),
          secure: c.secure,
          httpOnly: c.httpOnly,
          sameSite: c.sameSite
        }))
      if (cookies.length === 0) throw new Error('未登录或无会话 cookie')
      return { kind: 'antigravity-cookies', cookies }
    }
    default:
      throw new Error('该平台暂不支持导出: ' + platformId)
  }
}

async function applyCookies(accountId: string, cookies: unknown, fallbackDomain: string): Promise<number> {
  if (!Array.isArray(cookies)) return 0
  const ses = electronSession.fromPartition(partitionForAccount(accountId))
  let applied = 0
  for (const raw of cookies) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    const name = str(row['name'])
    const value = typeof row['value'] === 'string' ? row['value'] : ''
    if (!name || !value) continue
    const domain = str(row['domain']) || fallbackDomain
    const path = str(row['path']).startsWith('/') ? str(row['path']) : '/'
    const host = domain.replace(/^\./, '')
    const expires = Number(row['expires'] || row['expirationDate'] || 0)
    try {
      await ses.cookies.set({
        url: 'https://' + host + path,
        name,
        value,
        domain,
        path,
        secure: row['secure'] !== false,
        httpOnly: row['httpOnly'] === true,
        ...(expires > 0 ? { expirationDate: expires } : {})
      })
      applied += 1
    } catch {
      /* skip individual cookie errors */
    }
  }
  await ses.cookies.flushStore().catch(() => undefined)
  return applied
}

async function importOne(account: ExportedAccount): Promise<ImportedAccount> {
  const { accountId, platformId, credential } = account
  switch (platformId) {
    case 'meta-mmai': {
      const email = str(credential['email']) || account.handle || ''
      const inboxUrl = str(credential['inboxUrl'])
      if (email && inboxUrl) {
        const record = await importRemoteMmaiAccount({
          accountId,
          email,
          inboxUrl,
          displayName: str(credential['displayName']) || account.displayName,
          cookies: credential['cookies']
        })
        return { ...account, accountId: record.accountId, handle: record.email, displayName: record.displayName }
      }
      const applied = await applyRemoteMmaiCookies(accountId, credential['cookies'])
      if (applied === 0) throw new Error('cookie 写入失败')
      return { ...account, handle: email || account.handle }
    }
    case 'hark': {
      const raw = str(credential['sessionToken']) || JSON.stringify(credential['cookies'] ?? [])
      const ok = await importHarkCredentials(accountId, raw)
      if (!ok) throw new Error('Hark 凭证无法解析')
      return { ...account, handle: str(credential['email']) || account.handle }
    }
    case 'dot': {
      const rec = await importDotCredentialsFromRaw(
        accountId,
        JSON.stringify({
          access_token: str(credential['access_token']) || str(credential['accessToken']),
          refresh_token: str(credential['refresh_token']) || str(credential['refreshToken'])
        }),
        { chatgptAccountId: str(credential['chatgptAccountId']) || undefined }
      )
      return { ...account, handle: rec.email || account.handle, displayName: rec.displayName || account.displayName }
    }
    case 'grok': {
      const tokens: SandTokens = {
        accessToken: str(credential['accessToken']),
        refreshToken: str(credential['refreshToken']) || undefined,
        authId: str(credential['authId']) || undefined,
        selectedTeamId: str(credential['selectedTeamId']) || undefined,
        xaiIssuer: str(credential['xaiIssuer']) || undefined,
        xaiClientId: str(credential['xaiClientId']) || undefined,
        authKind: (str(credential['authKind']) as SandTokens['authKind']) || undefined
      }
      if (!tokens.accessToken) throw new Error('缺少 accessToken')
      await persistSandTokens(accountId, tokens)
      setGrokMainAuth({
        accountId,
        accessToken: tokens.accessToken,
        accountSlot: tokens.authId,
        teamId: tokens.selectedTeamId
      })
      return { ...account }
    }
    case 'heymomo': {
      const cookie = str(credential['cookie'])
      if (!cookie) throw new Error('缺少 cookie')
      saveHeyMomoAccount({ accountId, cookie, displayName: str(credential['displayName']) || account.displayName })
      return { ...account }
    }
    case 'hermes': {
      const baseUrl = str(credential['baseUrl'])
      if (!baseUrl) throw new Error('缺少 baseUrl')
      await saveHermesAccount({
        accountId,
        baseUrl,
        apiKey: str(credential['apiKey']) || undefined,
        model: str(credential['model']) || undefined,
        displayName: str(credential['displayName']) || account.displayName
      })
      return { ...account }
    }
    case 'antigravity': {
      const applied = await applyCookies(accountId, credential['cookies'], '.google.com')
      if (applied === 0) throw new Error('cookie 写入失败')
      return { ...account }
    }
    default:
      throw new Error('该平台暂不支持导入: ' + platformId)
  }
}

function windowOf(event: Electron.IpcMainInvokeEvent): BrowserWindow | undefined {
  return BrowserWindow.fromWebContents(event.sender) ?? undefined
}

let registered = false

export function registerAccountExportIpc(): void {
  if (registered) return
  registered = true

  ipcMain.handle(
    ACCOUNT_EXPORT_CHANNELS.exportAccounts,
    async (event, request: AccountExportRequest): Promise<AccountExportResult> => {
      const targets = Array.isArray(request?.targets) ? request.targets : []
      const accounts: ExportedAccount[] = []
      const skipped: AccountExportSkipped[] = []
      for (const target of targets) {
        try {
          accounts.push({ ...target, credential: await collectCredential(target) })
        } catch (error) {
          skipped.push({
            accountId: target.accountId,
            platformId: target.platformId,
            reason: error instanceof Error ? error.message : String(error)
          })
        }
      }
      if (accounts.length === 0) return { canceled: false, exported: 0, skipped }
      const win = windowOf(event)
      const options: Electron.SaveDialogOptions = {
        title: '导出账号凭证（含敏感凭证）',
        defaultPath: request.suggestedName || 'botark-accounts.json',
        filters: [{ name: 'JSON', extensions: ['json'] }]
      }
      const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) return { canceled: true, exported: 0, skipped }
      writeFileSync(result.filePath, JSON.stringify(buildAccountExportFile(accounts), null, 2) + '\n', {
        mode: 0o600
      })
      try {
        chmodSync(result.filePath, 0o600)
      } catch {
        /* best effort on filesystems without POSIX modes */
      }
      return { canceled: false, filePath: result.filePath, exported: accounts.length, skipped }
    }
  )

  ipcMain.handle(ACCOUNT_EXPORT_CHANNELS.importAccounts, async (event): Promise<AccountImportResult> => {
    const win = windowOf(event)
    const options: Electron.OpenDialogOptions = {
      title: '导入账号凭证',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    const filePath = result.filePaths[0]
    if (result.canceled || !filePath) return { canceled: true, imported: [], skipped: [] }
    const file = parseAccountExportFile(readFileSync(filePath, 'utf8'))
    const imported: ImportedAccount[] = []
    const skipped: AccountExportSkipped[] = []
    for (const account of file.accounts) {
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
    return { canceled: false, imported, skipped }
  })
}
