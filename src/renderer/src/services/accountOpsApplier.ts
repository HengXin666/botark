import { botAccountKey, type AccountOpInput } from '@shared/accountOps'
import { getBridge } from '@/lib/bridge'
import { useBotStore } from '@/store/botStore'
import { withoutRecording } from './accountOpsRecorder'
import { SYNC_STAGING_GROUPS } from '@shared/workspaceMetadata'


type ApplyOp = Pick<AccountOpInput, 'op' | 'account'> & Partial<AccountOpInput>

function botIdsByAccount(): Map<string, string> {
  const state = useBotStore.getState()
  const out = new Map<string, string>()
  for (const bot of state.bots) {
    const key = botAccountKey(bot, state.accounts)
    if (key && !out.has(key.account)) out.set(key.account, bot.id)
  }
  return out
}

/** Replay ops from the log in order; every step converges, so a replay twice is harmless. */
export function applyAccountOps(ops: ApplyOp[], localIds: Record<string, string>): void {
  withoutRecording(() => {
    for (const op of ops) {
      const state = useBotStore.getState()
      const botId = botIdsByAccount().get(op.account)
      if (op.op === 'delete') {
        if (botId) void state.removeBot(botId)
        continue
      }
      const name = op.name?.trim()
      if (!name) continue
      if (botId) {
        if (state.bots.find((bot) => bot.id === botId)?.name !== name) state.renameBot(botId, name)
        continue
      }
      const accountId = localIds[op.account]
      if (op.op !== 'add' || !accountId || !op.platformId || !op.handle) continue
      state.addBot({
        id: `bot_${accountId}`,
        platformId: op.platformId as Parameters<typeof state.addBot>[0]['platformId'],
        name,
        emoji: '✨',
        accounts: [{ key: accountId, accountId, displayName: name, handle: op.handle }],
        group: { kind: 'new', name: SYNC_STAGING_GROUPS.accountLog },
        background: true
      })
    }
  })
}

/** Bring the workspace in line with the log: its names, its deletes, and adds this node can open. */
export async function reconcileWithAccountLog(): Promise<void> {
  const accountOps = getBridge()?.accountOps
  if (!accountOps?.snapshot) return
  const snapshot = await accountOps.snapshot()
  const localIds: Record<string, string> = {}
  const ops: ApplyOp[] = []
  for (const entry of snapshot.entries) {
    if (entry.localAccountId) localIds[entry.account] = entry.localAccountId
    ops.push({ op: 'add', ...entry })
  }
  for (const account of snapshot.deleted) ops.push({ op: 'delete', account })
  applyAccountOps(ops, localIds)
}

/** Replay replicated ops as they arrive, and reconcile once the workspace has loaded. */
export function startAccountOpsApplier(): () => void {
  const accountOps = getBridge()?.accountOps
  if (!accountOps?.onApply) return () => undefined
  const unsubscribe = accountOps.onApply((batch) => applyAccountOps(batch.ops, batch.localIds))
  const reconcile = (): void => {
    void reconcileWithAccountLog().catch((error) => console.warn('[account-ops] reconcile failed', error))
  }
  if (useBotStore.persist.hasHydrated()) reconcile()
  else useBotStore.persist.onFinishHydration(reconcile)
  return unsubscribe
}
