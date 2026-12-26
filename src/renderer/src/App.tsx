import { useEffect } from 'react'
import { AddBotDialog } from '@/components/add-bot/AddBotDialog'
import { ChatArea } from '@/components/chat/ChatArea'
import { QuotaStatsPage } from '@/components/quota/QuotaStatsPage'
import { RoomView } from '@/rooms/RoomView'
import { RoomInspectorPanel } from '@/rooms/RoomInspectorPanel'
import { useRooms } from '@/rooms/roomStore'
import { AppShell } from '@/components/layout/AppShell'
import { InfoPanel } from '@/components/info/InfoPanel'
import { hasSeenOnboarding, OnboardingDialog } from '@/components/onboarding/OnboardingGuide'
import { CommandPalette } from '@/components/palette/CommandPalette'
import { SettingsView } from '@/components/settings/SettingsView'
import { Sidebar } from '@/components/sidebar/Sidebar'
import { UpdateBanner } from '@/components/update/UpdateBanner'
import { useQuotaUsageCollector } from '@/lib/quotaUsageCollector'
import { useHarkPageKeepAlive } from '@/hooks/useHarkPageKeepAlive'
import { useGlobalShortcuts } from '@/lib/shortcuts'
import { startAdapterBridge } from '@/services/adapterBridge'
import { startMobileSyncBridge } from '@/services/mobileSyncBridge'
import { startAccountOpsRecorder } from '@/services/accountOpsRecorder'
import { startAccountOpsApplier } from '@/services/accountOpsApplier'
import { useBotStore } from '@/store/botStore'
import { startPrefsSync, usePrefsStore } from '@/store/prefsStore'
import { ErrorBoundary } from '@/components/ui/ErrorBoundary'
import { getBridge } from '@/lib/bridge'
import { restoreAutoGroupedBots, syncHarkPool } from '@/lib/harkPoolSync'
import { startHarkPoolWatch } from '@/lib/harkPoolWatch'
import { startAccountHotReloadWatch } from '@/lib/accountHotReload'
import { syncRemoteHarkAccounts } from '@/lib/remoteHarkSync'
import { startMetadataAutoSync } from '@/lib/remoteMetaSync'
import { syncRemoteMuseAccounts } from '@/lib/remoteMuseSync'
import { applySavedWorkspaceMetadata, startWorkspaceMetadataBridge } from '@/services/workspaceMetadataBridge'
import { collectFloatingTasks } from '@shared/floatingTasks'
import { focusComposerSoon } from '@/lib/focusComposer'
import { harkProjectTitle } from '@shared/harkProjects'

const HARK_REGISTER_STATUS = 'http://localhost:8920/api/register/status'
const HARK_POOL_LAST_JOB = 'botark:hark-pool-last-job'

export default function App() {
  const settingsOpen = useBotStore((s) => s.settingsOpen)
  const quotaStatsOpen = useBotStore((s) => s.quotaStatsOpen)
  const roomsOpen = useBotStore((s) => s.roomsOpen)
  const selectedRoomId = useBotStore((s) => s.selectedRoomId)
  const selectedBotId = useBotStore((s) => s.selectedBotId)
  const activeRoom = useRooms((s) => s.rooms.find((r) => r.id === selectedRoomId))
  useQuotaUsageCollector()
  useHarkPageKeepAlive()

  // Push the compact task list to the floating window whenever it changes.
  useEffect(() => {
    const floating = window.electron?.floating
    if (!floating?.publishTasks) return
    let scheduled = false
    let last = ''
    const publish = (): void => {
      scheduled = false
      const tasks = collectFloatingTasks(useBotStore.getState())
      const serialized = JSON.stringify(tasks)
      if (serialized === last) return
      last = serialized
      floating.publishTasks(tasks)
    }
    const schedule = (): void => {
      if (scheduled) return
      scheduled = true
      window.setTimeout(publish, 200)
    }
    publish()
    return useBotStore.subscribe(schedule)
  }, [])

  // A click in the floating task window asks the main renderer to switch to
  // that exact bot/project, not just raise the window.
  useEffect(() => {
    const floating = window.electron?.floating
    if (!floating?.onOpenTask) return
    return floating.onOpenTask((target) => {
      const state = useBotStore.getState()
      const bot = state.bots.find((candidate) => candidate.id === target.botId)
      if (!bot) return
      state.selectBot(bot.id)
      if (target.kind === 'hark' && target.projectId) {
        const project = bot.harkProjects?.find((item) => item.id === target.projectId)
        const title = project ? harkProjectTitle(project) : target.title || 'Hark 项目'
        void state
          .openHarkConversation(bot.id, target.projectId, title, 'project')
          .catch((error) => console.warn('[floating] open task failed', error))
          .finally(focusComposerSoon)
      } else {
        focusComposerSoon()
      }
    })
  }, [])

  useEffect(() => startWorkspaceMetadataBridge(), [])

  useEffect(() => startAccountOpsRecorder(), [])

  useEffect(() => startAccountOpsApplier(), [])

  useEffect(() => {
    const moved = restoreAutoGroupedBots()
    if (moved > 0) console.info('[hark-pool] restored auto-grouped bots', moved)
  }, [])

  // Details only make sense next to a selected bot, or next to an existing room.
  const infoOpen = useBotStore((s) => {
    if (s.settingsOpen || s.quotaStatsOpen || !s.infoPanelOpen) return false
    if (s.roomsOpen) return Boolean(activeRoom)
    return s.bots.some((b) => b.id === s.selectedBotId)
  })
  const setAddBotOpen = useBotStore((s) => s.setAddBotOpen)

  useEffect(() => startMetadataAutoSync(), [])

  useEffect(() => {
    const hark = getBridge()?.hark
    if (!hark?.remoteList) return
    const refresh = (): void => {
      void syncRemoteHarkAccounts()
        .catch((error) => console.warn('[hark-remote] sync failed', error))
        .then(() => applySavedWorkspaceMetadata())
        .catch((error) => console.warn('[workspace-metadata] load failed', error))
    }
    refresh()
    // The REST import handler broadcasts this event after each registration
    // machine push, so an already-open Web UI picks up the new account too.
    return hark.onEvent((event) => {
      if (event.type === 'remoteImport') refresh()
    })
  }, [])

  useEffect(() => {
    const muse = getBridge()?.muse
    if (!muse?.remoteList) return
    const refresh = (): void => {
      void syncRemoteMuseAccounts().catch((error) => console.warn('[muse-remote] sync failed', error))
    }
    refresh()
    return muse.onEvent((event) => {
      if (event.type === 'remoteImport') refresh()
    })
  }, [])

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('harkPoolSync') !== '1') return
    const timer = setTimeout(() => {
      void syncHarkPool()
        .then((result) => console.info('[hark-pool] auto sync', result))
        .catch((error) => console.warn('[hark-pool] auto sync failed', error))
    }, 2500)
    return () => clearTimeout(timer)
  }, [])

  useEffect(() => {
    const hark = getBridge()?.hark
    if (!hark?.importCredentials) return
    let alive = true
    let startedAt: number | undefined
    const poll = async (): Promise<void> => {
      try {
        const res = await fetch(HARK_REGISTER_STATUS, { cache: 'no-store' })
        if (!res.ok) return
        const status = (await res.json()) as {
          running?: boolean
          job_id?: string | null
          started_at?: number | null
          count?: number
        }
        if (!alive) return
        if (status.running) {
          if (typeof status.started_at === 'number') startedAt = status.started_at * 1000
          return
        }
        const jobId = typeof status.job_id === 'string' ? status.job_id : ''
        if (!jobId || !status.count) return
        let handled = ''
        try {
          handled = localStorage.getItem(HARK_POOL_LAST_JOB) || ''
        } catch {
          handled = ''
        }
        if (jobId === handled) return
        await syncHarkPool(undefined, { sinceMs: startedAt })
        try {
          localStorage.setItem(HARK_POOL_LAST_JOB, jobId)
        } catch {
          return
        }
      } catch {
        return
      }
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 5_000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [])

  useEffect(() => startHarkPoolWatch(), [])
  useEffect(() => startAccountHotReloadWatch(), [])

  useEffect(() => {
    const stop = startAdapterBridge()
    const stopMobileSync = startMobileSyncBridge()
    // After reload the zustand status may still say online, but adapters have
    // no live session — reconnect Muse/Grok/Hark so send does not fail.
    const { accounts, connectAccount, addBot, removeAccountFromBot } = useBotStore.getState()
    const orderedAccounts = Object.values(accounts)
      .filter((account) => !account.manualOffline)
      .sort((left, right) => {
        const rank = (a: (typeof accounts)[string]) =>
          a.status === 'offline' || a.status === 'error' ? 0 : 1
        const platformRank = (a: (typeof accounts)[string]) => (a.platformId === 'meta-muse' ? 0 : 1)
        return rank(left) - rank(right) || platformRank(left) - platformRank(right)
      })
    // Connect in batches of 10, offline/error accounts first. Firing 80 Hark
    // auth probes at once used to saturate the main process and still leave the
    // broken accounts last in line; four-at-a-time made later accounts wait too
    // long before they were observable. A single hung connect must not stall
    // the whole queue, so each attempt races a timeout.
    void (async () => {
      for (let index = 0; index < orderedAccounts.length; index += 10) {
        await Promise.all(
          orderedAccounts.slice(index, index + 10).map((account) =>
            Promise.race([
              connectAccount(account.id).catch(() => undefined),
              new Promise<void>((resolve) => window.setTimeout(resolve, 15_000))
            ])
          )
        )
      }
    })()
    // Bootstrap proxy: pull live nodes from node-maint and bind to accounts once accounts exist.
    void (async () => {
      const muse = getBridge()?.muse
      if (!muse?.syncNodeMaint || !muse?.assignProxyPool) return
      let tries = 0
      const run = async () => {
        const all = Object.values(useBotStore.getState().accounts)
        const ids = all
          .sort((left, right) => {
            const rank = (a: (typeof all)[number]) =>
              a.status === 'offline' || a.status === 'error' ? 0 : 1
            return rank(left) - rank(right)
          })
          .map((a) => a.id)
        if (ids.length === 0) {
          if (tries++ < 20) setTimeout(run, 1500)
          return
        }
        try {
          await muse.syncNodeMaint()
          if (muse.syncUrPool) void muse.syncUrPool().catch(() => undefined)
          // Pass broken accounts first so the limited live pool replaces their
          // dead proxies instead of handing new nodes to already-working rows.
          await muse.assignProxyPool(ids, [])
          // The initial connect pass ran before proxy assignment; retry the
          // accounts that were offline so they pick up their new proxy config.
          for (const account of all) {
            if (
              account.platformId === 'hark' &&
              !account.manualOffline &&
              (account.status === 'offline' || account.status === 'error')
            ) {
              void useBotStore.getState().connectAccount(account.id).catch(() => undefined)
            }
          }
        } catch {
          /* best effort */
        }
      }
      void run()
    })()
    // Enforce 1-account-per-bot across all bots (remove any extra attached accounts)
    for (const b of useBotStore.getState().bots) {
      if (b.accountIds.length > 1) {
        const keepId = b.activeAccountId && b.accountIds.includes(b.activeAccountId) ? b.activeAccountId : b.accountIds[0]!
        for (const id of b.accountIds) {
          if (id !== keepId) {
            removeAccountFromBot(b.id, id)
          }
        }
      }
    }
    // Auto-hydrate all pre-provisioned Dot accounts from dot-accounts.json (strictly 1 account = 1 bot)
    const dotBridge = typeof window !== 'undefined' ? window.electron?.dot : undefined
    if (dotBridge?.rpc) {
      void dotBridge
        .rpc({ accountId: 'acc_dot_default', op: 'listStoredAccounts' })
        .then((res) => {
          if (!res?.ok || !Array.isArray(res.data)) return
          const storedList = res.data as Array<{
            accountId: string
            handle?: string
            displayName?: string
            planType?: string
          }>
          const validIds = new Set(storedList.map((x) => x.accountId).filter(Boolean))
          // Remove any stale Dot bots/accounts whose account is no longer in dot-accounts.json
          if (validIds.size > 0) {
            useBotStore.setState((s) => {
              const nextAccounts = { ...s.accounts }
              for (const [id, acc] of Object.entries(nextAccounts)) {
                if (acc.platformId === 'dot' && !validIds.has(id)) {
                  delete nextAccounts[id]
                }
              }
              return {
                accounts: nextAccounts,
                bots: s.bots.filter((b) => {
                  if (b.platformId !== 'dot') return true
                  const accId = b.activeAccountId || b.accountIds[0]
                  return Boolean(accId && validIds.has(accId))
                })
              }
            })
          }
          for (const item of storedList) {
            const accId = item.accountId
            if (!accId) continue
            const label = item.handle || item.displayName || accId
            const curState = useBotStore.getState()
            const existingBotForAcc = curState.bots.find(
              (b) =>
                b.platformId === 'dot' &&
                (b.activeAccountId === accId || b.accountIds.includes(accId))
            )
            if (!existingBotForAcc) {
              const botId =
                accId === 'acc_dot_default'
                  ? 'bot_dot_default'
                  : `bot_${accId}`
              addBot({
                id: botId,
                platformId: 'dot',
                name: `Dot · ${label}`,
                emoji: '🪐',
                accounts: [
                  {
                    key: accId,
                    accountId: accId,
                    displayName: label,
                    handle: item.handle ?? label
                  }
                ],
                background: Boolean(curState.selectedBotId)
              })
            } else {
              void curState.connectAccount(accId)
            }
          }
        })
        .catch(() => undefined)
    }

    // Proxy assignment may finish after the initial connect pass. Retry Hark
    // accounts that are still offline once their pending flag clears; cap per
    // account so a genuinely expired session does not loop forever.
    const repairAttempts = new Map<string, number>()
    const repairTimer = window.setInterval(() => {
      const state = useBotStore.getState()
      for (const account of Object.values(state.accounts)) {
        if (account.platformId !== 'hark') continue
        if (account.status !== 'offline' && account.status !== 'error') continue
        if (account.pending || account.manualOffline) continue
        const attempts = repairAttempts.get(account.id) ?? 0
        if (attempts >= 3) continue
        repairAttempts.set(account.id, attempts + 1)
        void state.connectAccount(account.id).catch(() => undefined)
      }
    }, 5000)
    return () => {
      window.clearInterval(repairTimer)
      stopMobileSync()
      stop()
    }
  }, [])

  // Handle `--open-grok-login` startup trigger or first-visit full-screen guide
  useEffect(() => {
    const triggerGrokLoginFlow = () => {
      const state = useBotStore.getState()
      const offlineGrok = Object.values(state.accounts).find(
        (a) => a.platformId === 'grok' && (a.status === 'offline' || a.status === 'error')
      )
      if (offlineGrok) {
        const owner = state.bots.find((b) => b.accountIds.includes(offlineGrok.id))
        if (owner) state.selectBot(owner.id)
        void state.openGrokLogin(offlineGrok.id, false)
        return
      }
      state.setAddBotOpen(true, 'grok')
    }

    const params =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null
    if (params?.get('openGrokLogin') === '1') {
      const timer = setTimeout(triggerGrokLoginFlow, 220)
      return () => clearTimeout(timer)
    }

    if (!hasSeenOnboarding() && useBotStore.getState().bots.length > 0) {
      useBotStore.getState().setOnboardingOpen(true)
    }

    const onTrigger = () => triggerGrokLoginFlow()
    window.addEventListener('bothub:open-grok-login', onTrigger)
    return () => window.removeEventListener('bothub:open-grok-login', onTrigger)
  }, [])

  useEffect(() => startPrefsSync(), [])
  useGlobalShortcuts()

  // Test harness for CDP/E2E scripts (dev, or ?e2e=1 / localStorage BOTHUB_E2E).
  useEffect(() => {
    const e2e =
      import.meta.env.DEV ||
      (typeof window !== 'undefined' &&
        (new URLSearchParams(window.location.search).get('e2e') === '1' ||
          window.localStorage.getItem('BOTHUB_E2E') === '1'))
    if (!e2e) return
    void import("@adapters/registry").then(({ adapterRegistry }) => {
      ;(window as unknown as { __bothub?: unknown }).__bothub = {
        store: useBotStore,
        prefs: usePrefsStore,
        adapterRegistry
      }
    })
  }, [])

  return (
    <>
      <div className="relative isolate h-full">
        <UpdateBanner />
        <AppShell
          asideOpen={infoOpen}
          sidebar={<Sidebar onAddBot={() => setAddBotOpen(true)} />}
          main={
            <ErrorBoundary
              surface={settingsOpen ? '管理控制台' : quotaStatsOpen ? '额度统计' : roomsOpen ? '协作空间' : '对话区'}
              resetKey={settingsOpen ? 'settings' : quotaStatsOpen ? 'quota-stats' : roomsOpen ? `rooms:${selectedRoomId ?? ''}` : selectedBotId}
            >
              {settingsOpen ? <SettingsView /> : quotaStatsOpen ? <QuotaStatsPage /> : roomsOpen ? <RoomView id={selectedRoomId ?? ''} /> : <ChatArea />}
            </ErrorBoundary>
          }
          aside={
            <ErrorBoundary
              surface={roomsOpen && activeRoom ? '协作空间详情' : '右侧面板'}
              resetKey={roomsOpen ? `room:${selectedRoomId ?? ''}` : selectedBotId}
            >
              {roomsOpen && activeRoom ? <RoomInspectorPanel room={activeRoom} /> : <InfoPanel />}
            </ErrorBoundary>
          }
        />
      </div>
      <AddBotDialog />
      <OnboardingDialog />
      <CommandPalette />
    </>
  )
}
