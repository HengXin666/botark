import { useSyncExternalStore } from 'react'
import { getBridge } from '@/lib/bridge'
import {
  indexSessionOrigins,
  sessionOriginKey,
  type SessionOrigin,
  type SessionOriginsBridge
} from '@shared/sessionOrigin'
import type { Bot } from '@/types'

/**
 * 渲染进程里的会话来源表: 启动时向主进程要一次, 之后跟着 `changed` 广播更新。
 * 用来给「由 Agent 经 API 驱动」的会话加标记。
 */

let snapshot: Record<string, SessionOrigin> = {}
let started = false
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function setSessionOrigins(origins: readonly SessionOrigin[]): void {
  snapshot = indexSessionOrigins(origins)
  emit()
}

/** 测试用: 清空并允许重新接上 bridge */
export function resetSessionOrigins(): void {
  snapshot = {}
  started = false
  emit()
}

function start(bridge: SessionOriginsBridge | undefined = getBridge()?.sessionOrigins): void {
  if (started || !bridge) return
  started = true
  bridge.onChanged((origins) => setSessionOrigins(Array.isArray(origins) ? origins : []))
  void bridge
    .list()
    .then((origins) => setSessionOrigins(Array.isArray(origins) ? origins : []))
    .catch(() => undefined)
}

function subscribe(listener: () => void): () => void {
  start()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getSessionOriginsSnapshot(): Record<string, SessionOrigin> {
  return snapshot
}

export function useSessionOrigins(): Record<string, SessionOrigin> {
  return useSyncExternalStore(subscribe, getSessionOriginsSnapshot, getSessionOriginsSnapshot)
}

export function sessionOriginFor(
  origins: Record<string, SessionOrigin>,
  accountId: string | null | undefined,
  sessionId: string | null | undefined
): SessionOrigin | null {
  if (!accountId || !sessionId) return null
  return origins[sessionOriginKey(accountId, sessionId)] ?? null
}

/** Bot 当前会话的来源 (Bot 列表 / 聊天头按「当前会话」标记) */
export function botSessionOrigin(
  origins: Record<string, SessionOrigin>,
  bot: Pick<Bot, 'activeAccountId' | 'activeSessionId'>
): SessionOrigin | null {
  return sessionOriginFor(origins, bot.activeAccountId, bot.activeSessionId)
}

export function useBotSessionOrigin(bot: Pick<Bot, 'activeAccountId' | 'activeSessionId'>): SessionOrigin | null {
  return botSessionOrigin(useSessionOrigins(), bot)
}

/** 用户在界面里发了消息: 已标为 API 的会话记一笔「界面也发过」, 本地立刻生效 */
export function markSessionUiSent(accountId: string | null | undefined, sessionId: string | null | undefined): void {
  if (!accountId || !sessionId) return
  const key = sessionOriginKey(accountId, sessionId)
  const prev = snapshot[key]
  if (!prev) return
  snapshot = { ...snapshot, [key]: { ...prev, lastUiAt: Date.now() } }
  emit()
  void getBridge()?.sessionOrigins?.markUi(accountId, sessionId).catch(() => undefined)
}
