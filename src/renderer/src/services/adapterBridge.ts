import { adapterRegistry } from "@adapters/registry"
import type { AdapterEvent } from "@adapters/types"
import { useBotStore } from "@/store/botStore"
import { ReplyWatchdog } from "@/store/replyWatchdog"
import { harkProjectTitle } from "@shared/harkProjects"
import { focusComposerSoon } from "@/lib/focusComposer"

const STALLED_TEXT = "很久没有收到回复，已停止等待；可以刷新会话或再发一次"
const watchdog = new ReplyWatchdog()

/** Typing is keyed by bot id; events may carry a bot id or an account id. */
function botIdFor(idOrAccount: string): string {
  const { bots } = useBotStore.getState()
  if (bots.some((b) => b.id === idOrAccount)) return idOrAccount
  const bySession = bots.find((b) => b.activeSessionId === idOrAccount)
  if (bySession) return bySession.id
  return bots.find((b) => b.accountIds.includes(idOrAccount))?.id ?? idOrAccount
}

function touchAccount(accountId: string): void {
  for (const b of useBotStore.getState().bots) if (b.accountIds.includes(accountId)) watchdog.touch(b.id)
}

/** Clear stale "thinking" and flag the unanswered message. */
function checkStalledReplies(): void {
  const store = useBotStore.getState()
  const typingIds = Object.keys(store.typing).filter((id) => store.typing[id])
  const stalled = watchdog.stalled(typingIds, (botId) => {
    const bot = store.bots.find((b) => b.id === botId)
    return Boolean(bot && store.activity[bot.activeAccountId]?.busy)
  })
  for (const botId of stalled) {
    watchdog.forget(botId)
    store.setTyping(botId, false)
    const list = store.messages[botId] ?? []
    const lastUser = [...list].reverse().find((m) => m.role === "user")
    const lastIsUser = list[list.length - 1]?.role === "user"
    if (lastUser && lastIsUser && lastUser.delivery === "sent") {
      useBotStore.setState((s) => ({
        messages: {
          ...s.messages,
          [botId]: (s.messages[botId] ?? []).map((m) =>
            m.id === lastUser.id ? { ...m, delivery: "no-reply" as const, error: STALLED_TEXT } : m
          )
        }
      }))
    }
  }
}

function electronBridge(): Window["electron"] | undefined {
  return typeof window !== "undefined" ? window.electron : undefined
}

function isRoomTurn(conversationId?: string): boolean {
  return Boolean(conversationId?.startsWith("room-turn-"))
}

function handleEvent(event: AdapterEvent): void {
  const store = useBotStore.getState()
  // Room turns are consumed by roomStore directly. Letting them reach the
  // normal bot store would duplicate every room reply into a member's private
  // chat (conversationId is a synthetic "room-turn-*" id).
  if (event.type === "message" && isRoomTurn(event.message.conversationId)) return
  if ((event.type === "typing" || event.type === "message_delta") && isRoomTurn(event.conversationId)) return
  if (event.type === "message") watchdog.touch(botIdFor(event.message.conversationId))
  else if (event.type === "typing" || event.type === "message_delta") watchdog.touch(botIdFor(event.conversationId))
  else if (event.type === "activity") touchAccount(event.accountId)
  switch (event.type) {
    case "message":
      // Typing state is driven solely by the adapter's typing events, so a
      // reply does not hide the indicator while another one is pending.
      store.receiveMessage(event.message)
      break
    case "typing":
      store.setTyping(botIdFor(event.conversationId), event.isTyping)
      break
    case "status":
      store.setAccountStatus(event.accountId, event.status, event.detail)
      break
    case "message_delta":
      if (!event.silent) store.setTyping(botIdFor(event.conversationId), true)
      if (
        event.text ||
        event.widgets?.length ||
        event.richWidgets?.length ||
        event.tools?.length ||
        event.media?.length
      ) {
        store.applyMessageDelta(
          event.messageId,
          botIdFor(event.conversationId),
          event.accountId,
          event.text || "",
          event.widgets,
          event.tools,
          event.media,
          event.richWidgets,
          event.sessionId
        )
      }
      break
    case "approvals":
      if (event.pending.length > 0) store.setAccountStatus(event.accountId, "attention")
      break
    case "login":
      store.setAccountStatus(event.accountId, event.signedIn ? "online" : "offline")
      break
    case "harkStatus": {
      useBotStore.setState((state) => ({
        bots: state.bots.map((bot) =>
          bot.platformId === 'hark' && bot.activeAccountId === event.accountId
            ? {
                ...bot,
                harkProjectStatuses: event.statuses,
                harkProjects: bot.harkProjects?.map((project) => ({
                  ...project,
                  status: event.statuses[project.id] ?? project.status
                }))
              }
            : bot
        )
      }))
      break
    }
    case "harkCompleted": {
      for (const bot of store.bots) {
        if (bot.platformId === 'hark' && bot.accountIds.includes(event.accountId)) {
          store.markHarkProjectCompleted(bot.id, event.conversationId)
        }
      }
      const activeBot = store.bots.find(
        (bot) => bot.activeAccountId === event.accountId && bot.activeSessionId === event.conversationId
      )
      if (activeBot) {
        void store
          .openHarkConversation(
            activeBot.id,
            event.conversationId,
            activeBot.activeSessionTitle ?? 'Hark 项目',
            activeBot.activeSessionKind ?? 'project'
          )
          .catch(() => undefined)
      }
      break
    }
    case "activity":
      store.setActivity(event.accountId, {
        code: event.activity.code,
        text: event.activity.text,
        emoji: event.activity.emoji,
        busy: event.activity.busy,
        subagents: event.activity.subagents,
        ctaLabel: event.activity.ctaLabel
      })
      break
  }
}

/**
 * Pipe events from every registered platform adapter into the store.
 * Also listen for main-process Grok auth capture (login window).
 * Returns a cleanup function that unsubscribes all listeners.
 */
export function startAdapterBridge(): () => void {
  const unsubscribers = adapterRegistry.list().map((adapter) => adapter.subscribe(handleEvent))

  const bridge = electronBridge()
  if (bridge?.grok?.onEvent) {
    unsubscribers.push(
      bridge.grok.onEvent((event) => {
        const store = useBotStore.getState()
        if (event.type === "auth") {
          if (event.signedIn) {
            if (store.accounts[event.accountId]) {
              void store
                .setGrokAccessToken(
                  event.accountId,
                  event.accessToken,
                  event.accountSlot,
                  event.machineId
                )
                .catch(() => undefined)
            }
          } else if (store.accounts[event.accountId]) {
            store.setAccountStatus(
              event.accountId,
              "offline",
              event.windowClosed ? "登录窗口已关闭，未完成授权" : "已退出 Grok Bot"
            )
          }
          return
        }
        if (event.type === "roster_changed") {
          if (store.accounts[event.accountId]) {
            void store.syncGrokAccountBots(event.accountId).catch(() => undefined)
          }
          return
        }
        const matchGrokBots = (accountId: string, agentId: string) => {
          const exact = store.bots.filter(
            (b) =>
              b.platformId === "grok" &&
              b.accountIds.includes(accountId) &&
              b.selectedAgentId === agentId
          )
          if (exact.length > 0) return exact
          return store.bots.filter(
            (b) =>
              b.platformId === "grok" &&
              b.accountIds.includes(accountId) &&
              !b.selectedAgentId
          )
        }
        if (event.type === "activity") {
          touchAccount(event.accountId)
          store.setActivity(
            event.accountId,
            event.busy
              ? {
                  code: event.activityCode,
                  text: event.activityText ?? "正在运行…",
                  emoji: event.activityEmoji ?? null,
                  busy: true,
                  subagents: event.hasRunningSubagents ? 1 : undefined
                }
              : null
          )
          for (const targetBot of matchGrokBots(event.accountId, event.agentId)) {
            store.setTyping(targetBot.id, event.busy)
          }
          return
        }
        if (event.type === "turn_failed") {
          store.setActivity(event.accountId, null)
          for (const targetBot of matchGrokBots(event.accountId, event.agentId)) {
            store.setTyping(targetBot.id, false)
            store.receiveMessage({
              id: `grok_err_${event.turnId || Date.now()}`,
              conversationId: targetBot.id,
              accountId: event.accountId,
              text: `⚠️ **Grok Bot 执行中断 (${event.code})**：${event.summary}`,
              createdAt: Date.now()
            })
          }
          return
        }
        if (event.type === "message_deleted") {
          for (const targetBot of matchGrokBots(event.accountId, event.agentId)) {
            store.deleteMessages(targetBot.id, event.messageIds)
          }
          return
        }
        if (event.type === "stream") {
          // Route strictly to `(accountId, selectedAgentId)` or explicit `conversationId`
          const targets = event.conversationId
            ? store.bots.filter(
                (b) =>
                  b.id === event.conversationId &&
                  (!b.selectedAgentId || b.selectedAgentId === event.agentId)
              )
            : matchGrokBots(event.accountId, event.agentId)
          if (targets.length === 0) return
          const hasPayload = Boolean(
            event.text ||
              event.widgets?.length ||
              event.richWidgets?.length ||
              event.tools?.length ||
              event.media?.length
          )
          for (const matchingBot of targets) {
            const convId = matchingBot.id
            watchdog.touch(botIdFor(convId))
            if (!event.done) {
              store.setTyping(convId, true)
              if (hasPayload) {
                store.applyMessageDelta(
                  event.messageId,
                  convId,
                  event.accountId,
                  event.text || "",
                  event.widgets,
                  event.tools,
                  event.media,
                  event.richWidgets
                )
              }
            } else {
              store.setTyping(convId, false)
              if (hasPayload) {
                store.receiveMessage({
                  id: event.messageId,
                  conversationId: convId,
                  accountId: event.accountId,
                  text: event.text || "",
                  createdAt: Date.now(),
                  widgets: event.widgets,
                  tools: event.tools,
                  media: event.media,
                  richWidgets: event.richWidgets
                })
              }
            }
          }
          return
        }
      })
    )
  }

  if (bridge?.hark?.onEvent) {
    unsubscribers.push(
      bridge.hark.onEvent((event) => {
        if (event.type !== "openConversation") return
        const store = useBotStore.getState()
        const bot = store.bots.find(
          (b) => b.platformId === "hark" && b.accountIds.includes(event.accountId)
        )
        if (!bot) return
        store.selectBot(bot.id)
        void (async () => {
          const cached = bot.harkProjects?.find((p) => p.id === event.conversationId)
          let title = cached ? harkProjectTitle(cached) : "Hark 项目"
          let kind: "main" | "project" = cached?.kind === "main" ? "main" : "project"
          if (!cached) {
            try {
              const res = await bridge.hark!.rpc({ accountId: event.accountId, op: "listConversations" })
              if (res.ok && res.data && typeof res.data === "object") {
                const list = (res.data as {
                  conversations?: Array<{ id?: string; title?: string | null; kind?: string }>
                }).conversations
                const found = list?.find((c) => c.id === event.conversationId)
                if (found?.title?.trim()) title = found.title.trim()
                if (found?.kind === "main") kind = "main"
              }
            } catch {
              /* title is cosmetic */
            }
          }
          await store.openHarkConversation(bot.id, event.conversationId, title, kind).catch(() => undefined)
          focusComposerSoon()
        })()
      })
    )
  }

  const watchdogTimer = setInterval(checkStalledReplies, 15_000)

  return () => {
    clearInterval(watchdogTimer)
    for (const unsubscribe of unsubscribers) unsubscribe()
  }
}
