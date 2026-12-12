import type { ChatMediaPart } from '@/types'

export interface FetchedMedia {
  dataBase64: string
  mimeType: string
  filename?: string
}

interface CacheEntry extends FetchedMedia {
  bytes: number
  touchedAt: number
}

const MAX_ENTRIES = 160
/** Keep the in-memory copy bounded; large videos should not pin the renderer. */
const MAX_BYTES = 128 * 1024 * 1024

const cache = new Map<string, CacheEntry>()
const inflight = new Map<string, Promise<FetchedMedia | null>>()

function normalizeHttpUrl(raw: string): string {
  try {
    const url = new URL(raw)
    // Signed CDN URLs rotate their query string; the object path is the identity.
    return url.origin + url.pathname
  } catch {
    return raw
  }
}

export function mediaCacheKey(accountId: string | undefined, part: ChatMediaPart): string {
  const raw = (part.path || '').trim()
  const normalized = /^https?:\/\//i.test(raw) ? normalizeHttpUrl(raw) : raw
  return [accountId || '', normalized, part.name || '', part.mimeType || ''].join('|')
}

function trimCache(): void {
  let bytes = 0
  for (const entry of cache.values()) bytes += entry.bytes
  while (cache.size > MAX_ENTRIES || bytes > MAX_BYTES) {
    const oldest = cache.keys().next().value
    if (!oldest) break
    const entry = cache.get(oldest)
    cache.delete(oldest)
    bytes -= entry?.bytes ?? 0
  }
}

/**
 * Deduplicates simultaneous media loads and keeps successful responses in a
 * small LRU. Chat bubbles remount whenever the user switches pages; without
 * this every switch re-downloaded the same image through the platform IPC.
 * data: URLs are already inline and are deliberately not duplicated here.
 */
export async function fetchCachedPlatformMedia(
  accountId: string | undefined,
  part: ChatMediaPart,
  loader: () => Promise<FetchedMedia | null>
): Promise<FetchedMedia | null> {
  if (!accountId || /^data:/i.test(part.path || '')) return loader()
  const key = mediaCacheKey(accountId, part)
  const hit = cache.get(key)
  if (hit) {
    hit.touchedAt = Date.now()
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }
  const pending = inflight.get(key)
  if (pending) return pending
  const task = loader()
    .then((data) => {
      if (!data?.dataBase64) return null
      const bytes = Math.floor(data.dataBase64.length * 0.75)
      if (bytes > MAX_BYTES) return data
      const entry: CacheEntry = { ...data, bytes, touchedAt: Date.now() }
      cache.set(key, entry)
      trimCache()
      return data
    })
    .finally(() => {
      inflight.delete(key)
    })
  inflight.set(key, task)
  return task
}

export function clearMediaCache(): void {
  cache.clear()
  inflight.clear()
}

export function mediaCacheStats(): { entries: number; bytes: number } {
  let bytes = 0
  for (const entry of cache.values()) bytes += entry.bytes
  return { entries: cache.size, bytes }
}
