/**
 * Hark conversation history paging. The initial sync snapshot only carries the
 * newest window plus `hasMore` / `oldestCursor`; older pages come from
 * `GET /api/messages/history?before=<id>&beforeCreatedAt=<createdAt>`
 * (same contract the Hark web app uses when scrolling up).
 */
export type HarkHistoryCursor = { id: string; createdAt: string }
export type HarkHistoryEdge = { cursor: HarkHistoryCursor | null; hasMore: boolean }

const CURSOR_MAX = 512

function obj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function scalar(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

export function parseHistoryCursor(raw: unknown): HarkHistoryCursor | null {
  const value = obj(raw)
  if (!value) return null
  const id = scalar(value['id'])
  const createdAt = scalar(value['createdAt'])
  return id && createdAt ? { id, createdAt } : null
}

export function edgeOf(raw: unknown, fallback?: Record<string, unknown>): HarkHistoryEdge {
  const value = obj(raw)
  if (value) return { cursor: parseHistoryCursor(value['cursor']), hasMore: value['hasMore'] === true }
  return {
    cursor: parseHistoryCursor(fallback?.['nextCursor']),
    hasMore: fallback?.['hasMore'] === true
  }
}

/** `hasMore` / `oldestCursor` sit on the snapshot frame itself (not under data). */
export function snapshotHistoryEdge(rawFrame: string): HarkHistoryEdge | null {
  let frame: Record<string, unknown> | null
  try {
    frame = obj(JSON.parse(rawFrame))
  } catch {
    return null
  }
  if (!frame || frame['type'] !== 'snapshot') return null
  const cursor = parseHistoryCursor(frame['oldestCursor'])
  return { cursor, hasMore: frame['hasMore'] === true && cursor !== null }
}

/**
 * Opaque REST cursor (`before` / `nextBefore`), base64url JSON. `at` is Hark's own
 * page cursor (absent = the newest snapshot window); `skip` counts the newest
 * messages of that page already handed out, so a page larger than `limit` is
 * served in slices without guessing Hark's cursor format.
 */
export type RestHistoryCursor = { at: HarkHistoryCursor | null; skip: number }

export function encodeHistoryCursor(cursor: RestHistoryCursor): string {
  const body = { ...(cursor.at ? { id: cursor.at.id, createdAt: cursor.at.createdAt } : {}), ...(cursor.skip ? { skip: cursor.skip } : {}) }
  return Buffer.from(JSON.stringify(body), 'utf8').toString('base64url')
}

export function decodeHistoryCursor(raw: string | null): RestHistoryCursor | null {
  if (!raw || raw.length > CURSOR_MAX || !/^[A-Za-z0-9_-]+$/.test(raw)) return null
  try {
    const value = obj(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')))
    if (!value) return null
    const skip = typeof value['skip'] === 'number' && Number.isInteger(value['skip']) && value['skip'] > 0 ? value['skip'] : 0
    const at = parseHistoryCursor(value)
    if (!at && (value['id'] !== undefined || value['createdAt'] !== undefined)) return null
    if (!at && !skip) return null
    return { at, skip }
  } catch {
    return null
  }
}

/** Newest `limit` of a page after dropping the `skip` newest, plus the cursor for the next older slice. */
export function slicePage<T>(
  messages: T[],
  older: HarkHistoryEdge,
  limit: number,
  from: RestHistoryCursor = { at: null, skip: 0 }
): { messages: T[]; hasMore: boolean; nextBefore: string | null } {
  const end = Math.max(0, messages.length - from.skip)
  const start = Math.max(0, end - limit)
  const shown = messages.slice(start, end)
  let next: RestHistoryCursor | null = null
  if (start > 0) next = { at: from.at, skip: from.skip + shown.length }
  else if (older.hasMore && older.cursor) next = { at: older.cursor, skip: 0 }
  return { messages: shown, hasMore: next !== null, nextBefore: next ? encodeHistoryCursor(next) : null }
}
