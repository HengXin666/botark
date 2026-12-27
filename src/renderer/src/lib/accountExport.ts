// Right-click account/group credential export + import, shared by sidebar menus.
import {
  ACCOUNT_EXPORT_WARNING,
  accountExportFileName,
  type AccountExportTarget
} from '@shared/accountExport'
import { subtreeIds } from '@shared/groupTree'
import type { PlatformId } from '@adapters/types'
import { getBridge } from '@/lib/bridge'
import { useBotStore } from '@/store/botStore'
import type { Bot } from '@/types'

function targetsForBots(bots: Bot[], groupNameOf: (bot: Bot) => string | undefined): AccountExportTarget[] {
  const state = useBotStore.getState()
  const seen = new Set<string>()
  const targets: AccountExportTarget[] = []
  for (const bot of bots) {
    for (const accountId of bot.accountIds) {
      if (seen.has(accountId)) continue
      seen.add(accountId)
      const account = state.accounts[accountId]
      targets.push({
        accountId,
        platformId: bot.platformId,
        botName: bot.name,
        groupName: groupNameOf(bot),
        handle: account?.handle,
        displayName: account?.displayName
      })
    }
  }
  return targets
}

async function runExport(targets: AccountExportTarget[], label: string): Promise<void> {
  const bridge = getBridge()?.accountExport
  if (!bridge) {
    window.alert('账号凭证导出仅桌面客户端可用')
    return
  }
  if (targets.length === 0) {
    window.alert('没有可导出的账号')
    return
  }
  const ok = window.confirm(
    `导出 ${targets.length} 个账号的凭证到 JSON 文件?\n\n${ACCOUNT_EXPORT_WARNING}`
  )
  if (!ok) return
  try {
    const result = await bridge.exportAccounts({
      targets,
      suggestedName: accountExportFileName(label, targets.length)
    })
    if (result.canceled) return
    const skipped = result.skipped.length
      ? `\n跳过 ${result.skipped.length} 个: ` +
        result.skipped.map((s) => `${s.platformId} (${s.reason})`).join('; ')
      : ''
    window.alert(
      result.exported > 0
        ? `已导出 ${result.exported} 个账号凭证到:\n${result.filePath ?? ''}${skipped}`
        : `没有账号导出成功${skipped}`
    )
  } catch (error) {
    window.alert('导出失败: ' + (error instanceof Error ? error.message : String(error)))
  }
}

export function exportBotAccount(bot: Bot): void {
  const state = useBotStore.getState()
  const groupName = state.groups.find((g) => g.id === bot.groupId)?.name
  void runExport(targetsForBots([bot], () => groupName), bot.name)
}

export function exportGroupAccounts(groupId: string): void {
  const state = useBotStore.getState()
  const group = state.groups.find((g) => g.id === groupId)
  const ids = subtreeIds(state.groups, groupId)
  const bots = state.bots.filter((bot) => ids.has(bot.groupId))
  void runExport(
    targetsForBots(bots, (bot) => state.groups.find((g) => g.id === bot.groupId)?.name),
    group?.name || 'group'
  )
}

export async function importAccountFile(groupId?: string): Promise<void> {
  const bridge = getBridge()?.accountExport
  if (!bridge) {
    window.alert('账号凭证导入仅桌面客户端可用')
    return
  }
  try {
    // Accounts already on this client are skipped in main before any credential is written.
    const existingAccountIds = [...new Set(useBotStore.getState().bots.flatMap((bot) => bot.accountIds))]
    const result = await bridge.importAccounts({ existingAccountIds })
    if (result.canceled) return
    let added = 0
    let existing = result.existing.length
    for (const account of result.imported) {
      const state = useBotStore.getState()
      if (state.bots.some((bot) => bot.accountIds.includes(account.accountId))) {
        existing += 1
        continue
      }
      state.addBot({
        platformId: account.platformId as PlatformId,
        name: account.botName || account.displayName || account.handle || account.accountId,
        accounts: [
          {
            key: account.accountId,
            accountId: account.accountId,
            displayName: account.displayName || account.handle || account.accountId,
            handle: account.handle || ''
          }
        ],
        group: groupId
          ? { kind: 'existing', groupId }
          : account.groupName
            ? { kind: 'new', name: account.groupName }
            : undefined,
        background: true
      })
      added += 1
    }
    const failed = result.skipped.length
      ? `\n失败 ${result.skipped.length} 个: ` +
        result.skipped.map((s) => `${s.platformId} (${s.reason})`).join('; ')
      : ''
    const kept = existing > 0 ? ' (未覆盖原凭证)' : ''
    window.alert(`导入完成: 新增 ${added} 个, 已存在跳过 ${existing} 个${kept}${failed}`)
  } catch (error) {
    window.alert('导入失败: ' + (error instanceof Error ? error.message : String(error)))
  }
}
