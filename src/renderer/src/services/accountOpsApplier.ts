import { botAccountKey, type AccountOpInput } from '@shared/accountOps'
import {
  looksLikeStrippedWorkspace,
  placementForRemoteGroup,
  recoverGroupsFromRemote,
  type RemoteGroupView
} from '@shared/groupRecovery'
import type { RemoteWorkspaceSnapshot } from '@shared/fleetDiff'
import { getBridge } from '@/lib/bridge'
import { useBotStore } from '@/store/botStore'
import { withoutRecording } from './accountOpsRecorder'


type ApplyOp = Pick<AccountOpInput, 'op' | 'account'> & Partial<AccountOpInput>

export interface PlacementContext {
  groups: RemoteGroupView[]
  botsByHandle: Map<string, { groupId: string; name?: string }>
}

function botIdsByAccount(): Map<string, string> {
  const state = useBotStore.getState()
  const out = new Map<string, string>()
  for (const bot of state.bots) {
    const key = botAccountKey(bot, state.accounts)
    if (key && !out.has(key.account)) out.set(key.account, bot.id)
  }
  return out
}

/** Read VPS group tree + per-handle placement, or null when mirror is not configured/reachable. */
export async function fetchRemotePlacement(): Promise<{ raw: RemoteWorkspaceSnapshot; ctx: PlacementContext } | null> {
  const bridge = getBridge()?.hark
  if (!bridge?.mirrorPull) return null
  try {
    const settings = bridge.mirrorSettings ? await bridge.mirrorSettings() : { url: '', token: '' }
    if (!settings.url || !settings.token) return null
    const raw = await bridge.mirrorPull({ url: settings.url, token: settings.token })
    if (!raw || !Array.isArray(raw.groups) || !Array.isArray(raw.bots)) return null
    const botsByHandle = new Map<string, { groupId: string; name?: string }>()
    for (const b of raw.bots) {
      const h = (b.handle || '').trim().toLowerCase()
      if (h && !botsByHandle.has(h)) botsByHandle.set(h, { groupId: b.groupId, name: b.name })
    }
    return { raw, ctx: { groups: raw.groups, botsByHandle } }
  } catch {
    return null
  }
}

/** Recover local group tree and existing bot groupIds from a VPS snapshot (never touches AIOA groups). */
export function applyRecoveredGroups(raw: RemoteWorkspaceSnapshot): void {
  withoutRecording(() => {
    const state = useBotStore.getState()
    const localBotsWithHandle = state.bots.map((bot) => ({
      id: bot.id,
      groupId: bot.groupId,
      handle: botAccountKey(bot, state.accounts)?.handle ?? ''
    }))
    const { groups, botGroupByLocalBotId } = recoverGroupsFromRemote(
      state.groups.map((g) => ({ id: g.id, name: g.name, ...(g.parentId ? { parentId: g.parentId } : {}) })),
      localBotsWithHandle,
      raw.groups,
      raw.bots
    )
    if (groups.length === 0) return
    const nextBots = state.bots.map((bot) => {
      const gid = botGroupByLocalBotId.get(bot.id)
      return gid && bot.groupId !== gid ? { ...bot, groupId: gid } : bot
    })
    const validGroupIds = new Set(groups.map((g) => g.id))
    // Never drop a bot whose group is not in the recovered list (e.g. a VPS AIOA group): keep its group object.
    const extraGroups = state.groups.filter((g) => !validGroupIds.has(g.id) && nextBots.some((b) => b.groupId === g.id))
    useBotStore.setState({ groups: [...groups, ...extraGroups] as typeof state.groups, bots: nextBots })
  })
}

/** Replay ops from the log in order; every step converges, so a replay twice is harmless. */
export function applyAccountOps(
  ops: ApplyOp[],
  localIds: Record<string, string>,
  placement?: PlacementContext
): void {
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
      const localGroups = state.groups.map((g) => ({ id: g.id, name: g.name, ...(g.parentId ? { parentId: g.parentId } : {}) }))
      const resolved = placementForRemoteGroup(op.handle, localGroups, placement?.groups ?? [], placement?.botsByHandle ?? new Map())
      if (resolved.groupId && localGroups.some((g) => g.id === resolved.groupId)) {
        state.addBot({
          id: `bot_${accountId}`,
          platformId: op.platformId as Parameters<typeof state.addBot>[0]['platformId'],
          name,
          emoji: '✨',
          accounts: [{ key: accountId, accountId, displayName: name, handle: op.handle }],
          group: { kind: 'existing', groupId: resolved.groupId },
          background: true,
          skipConnect: true
        })
        continue
      }
      // Group does not exist locally yet: create it with the remote group id/name.
      const cg = resolved.createGroup ?? { id: 'g-work', name: 'Workspace' }
      state.addBot({
        id: `bot_${accountId}`,
        platformId: op.platformId as Parameters<typeof state.addBot>[0]['platformId'],
        name,
        emoji: '✨',
        accounts: [{ key: accountId, accountId, displayName: name, handle: op.handle }],
        group: { kind: 'new', name: cg.name },
        background: true,
        skipConnect: true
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

  const state = useBotStore.getState()
  const stripped = looksLikeStrippedWorkspace(state.groups, state.bots)
  // Fetch VPS placement when we need to rebuild from an empty/stripped tree, or when adds are coming.
  const remote = await fetchRemotePlacement()
  if (remote && stripped) {
    applyRecoveredGroups(remote.raw)
  }
  applyAccountOps(ops, localIds, remote?.ctx)
}

/** Replay replicated ops as they arrive, and reconcile once the workspace has loaded. */
export function startAccountOpsApplier(): () => void {
  const accountOps = getBridge()?.accountOps
  if (!accountOps?.onApply) return () => undefined
  let ready = useBotStore.persist.hasHydrated()
  let stopped = false
  let chain: Promise<void> = Promise.resolve()
  const buffered: Array<{ ops: ApplyOp[]; localIds: Record<string, string> }> = []

  const enqueue = (job: () => Promise<void>): void => {
    chain = chain.then(async () => {
      if (stopped) return
      await job()
    }).catch((error) => console.warn('[account-ops] apply failed', error))
  }

  const flushBuffered = (): void => {
    if (!ready || stopped) return
    const batches = buffered.splice(0, buffered.length)
    if (batches.length === 0) return
    enqueue(async () => {
      for (const batch of batches) applyAccountOps(batch.ops, batch.localIds)
    })
  }

  const unsubscribe = accountOps.onApply((batch) => {
    if (!ready) {
      buffered.push({ ops: batch.ops, localIds: batch.localIds })
      return
    }
    enqueue(async () => {
      applyAccountOps(batch.ops, batch.localIds)
    })
  })

  const reconcile = (): void => {
    ready = true
    enqueue(async () => {
      await reconcileWithAccountLog()
      flushBuffered()
    })
  }
  if (ready) reconcile()
  else useBotStore.persist.onFinishHydration(reconcile)
  return () => {
    stopped = true
    unsubscribe()
  }
}
