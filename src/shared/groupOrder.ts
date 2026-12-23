/**
 * Sidebar section order is the order of the `groups` array: the store
 * persists it, the sidebar renders it, and metadata sync sends it as is.
 */

/** `items` with the one whose id is `id` moved to `toIndex` (clamped); the same array when nothing moves. */
export function moveById<T extends { id: string }>(items: T[], id: string, toIndex: number): T[] {
  const from = items.findIndex((item) => item.id === id)
  if (from < 0) return items
  const to = Math.max(0, Math.min(items.length - 1, Math.trunc(toIndex)))
  if (to === from) return items
  const next = items.slice()
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved!)
  return next
}

/**
 * Put the items `ordered` names into that order, inside the slots they
 * already hold. Items it does not name keep their slot, so a section made
 * only on the receiver stays where its owner put it.
 */
export function orderLike<T extends { id: string }>(
  items: T[],
  ordered: ReadonlyArray<{ id?: unknown; order?: unknown }>
): T[] {
  // HX-AIOA #906 sends a numeric order beside every group; respect it when
  // present and fall back to the patch array order for old senders.
  const rows = ordered.map((row, at) => ({
    id: typeof row?.id === 'string' ? row.id.trim() : '',
    at,
    order: typeof row?.order === 'number' && Number.isFinite(row.order) ? row.order : at
  }))
  rows.sort((a, b) => a.order - b.order || a.at - b.at)
  const rank = new Map<string, number>()
  for (const row of rows) {
    if (row.id && !rank.has(row.id)) rank.set(row.id, rank.size)
  }
  const named = items.filter((item) => rank.has(item.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!)
  let slot = 0
  const next = items.map((item) => (rank.has(item.id) ? named[slot++]! : item))
  return next.every((item, index) => item === items[index]) ? items : next
}
