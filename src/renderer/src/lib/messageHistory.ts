import type { ChatMessage } from '@/types'

/** Hark's own "load older" page cursor: the oldest message already loaded. */
export interface MessageHistoryCursor {
  id: string
  createdAt: string
}

/** Per-bot state for the older-message pager (never persisted). */
export interface MessageHistoryState {
  cursor: MessageHistoryCursor | null
  hasMore: boolean
  loading: boolean
  error?: string
}

export const EMPTY_MESSAGE_HISTORY: MessageHistoryState = {
  cursor: null,
  hasMore: false,
  loading: false
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/**
 * Read the `older` edge returned by Hark's snapshot / history RPC.
 * The main process has already normalised it, but the renderer still guards
 * against a missing or malformed cursor so a bad page never disables retry.
 */
export function messageHistoryFromEdge(raw: unknown): MessageHistoryState {
  const edge = record(raw)
  const cursor = record(edge?.cursor)
  const id = typeof cursor?.id === 'string' ? cursor.id.trim() : ''
  const createdAtRaw = cursor?.createdAt
  const createdAt =
    typeof createdAtRaw === 'string'
      ? createdAtRaw.trim()
      : typeof createdAtRaw === 'number' && Number.isFinite(createdAtRaw)
        ? String(createdAtRaw)
        : ''
  const hasCursor = Boolean(id && createdAt)
  return {
    cursor: hasCursor ? { id, createdAt } : null,
    hasMore: edge?.hasMore === true && hasCursor,
    loading: false
  }
}

/**
 * Prepend one older page without duplicating bubbles already in the transcript.
 * Hark pages meet at the previous oldest message, so an overlap is normal.
 */
export function mergeOlderMessages(existing: ChatMessage[], older: ChatMessage[]): ChatMessage[] {
  if (older.length === 0) return existing
  const seen = new Set(existing.map((message) => message.id))
  const fresh = older.filter((message) => !seen.has(message.id))
  if (fresh.length === 0) return existing
  return [...fresh, ...existing].sort((a, b) => a.createdAt - b.createdAt)
}
