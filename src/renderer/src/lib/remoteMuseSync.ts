/**
 * Materialise Muse accounts pushed by the Muse registration service.
 * The registration service already wrote the hatch_sess cookie into the
 * account partition; the renderer only needs the account + bot entries.
 */
import type { MuseRemoteImportRecord } from '@shared/ipc'
import { museImportKey } from '@shared/museBatch'
import { getBridge } from '@/lib/bridge'
import { useBotStore } from '@/store/botStore'
import { SYNC_STAGING_GROUPS } from '@shared/workspaceMetadata'

function uniqueBotName(base: string, taken: string[]): string {
  const lower = new Set(taken.map((name) => name.toLowerCase()))
  if (!lower.has(base.toLowerCase())) return base
  for (let n = 2; ; n += 1) {
    const candidate = `${base} ${n}`
    if (!lower.has(candidate.toLowerCase())) return candidate
  }
}

export async function syncRemoteMuseAccounts(): Promise<{ added: number; existing: number }> {
  const muse = getBridge()?.muse
  if (!muse?.remoteList) return { added: 0, existing: 0 }
  const records = (await muse.remoteList()) as MuseRemoteImportRecord[]
  if (!Array.isArray(records) || records.length === 0) return { added: 0, existing: 0 }

  let added = 0
  let existing = 0
  for (const record of records) {
    if (!record || typeof record.accountId !== 'string' || !record.accountId) continue
    const state = useBotStore.getState()
    const alreadyBot = state.bots.some(
      (bot) => bot.platformId === 'meta-muse' && bot.accountIds.includes(record.accountId)
    )
    if (alreadyBot) {
      existing += 1
      continue
    }
    const local = (record.email || record.displayName || 'Muse').split('@')[0] || 'Muse'
    const importKey = await museImportKey(record.email)
    state.addBot({
      id: `bot_${record.accountId}`,
      platformId: 'meta-muse',
      name: uniqueBotName(`Muse · ${local}`, state.bots.map((bot) => bot.name)),
      accounts: [
        {
          key: record.accountId,
          accountId: record.accountId,
          displayName: record.displayName || record.email,
          handle: record.email,
          importKey
        }
      ],
      group: { kind: 'new', name: SYNC_STAGING_GROUPS.museImport },
      background: true
    })
    added += 1
  }
  return { added, existing }
}

