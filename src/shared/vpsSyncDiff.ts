import { SYNC_STAGING_GROUPS } from './workspaceMetadata'
import { normalizeParents } from './groupTree'
import { aioaOwnedGroupIds, aioaProtectedGroupIds, isAioaOwnedGroupId } from './workspaceAioa'

/**
 * Three-way diff between the desktop workspace, the VPS workspace and the
 * state both sides agreed on at the last sync. Every syncable fact is one
 * key in a flat map, so a group name, a group's parent, a bot's group, a
 * bot's name and each sibling order all go through the same merge rule.
 */
export interface SyncGroup {
  id: string
  name: string
  /** Parent group id; absent for top level. */
  parentId?: string
  /** Desktop-owned 本地使用中 marker group; synced separately, never in the two-way diff. */
  localUsage?: boolean
  /** Real group under the VPS HX-AIOA tree: its parent and sibling order are owned by the VPS. */
  aioaParent?: boolean
}

export interface SyncBot {
  /** Account handle, lower-cased; the key both instances share. */
  handle: string
  name: string
  groupId: string
}

/** One side's view. `groups` is in sidebar order; siblings keep that order. */
export interface SyncView {
  groups: SyncGroup[]
  bots: SyncBot[]
}

export type SyncKind = 'group' | 'group-parent' | 'group-order' | 'bot-name' | 'bot-group'
/** Who changed the value since the base; `both` is a conflict, also used when there is no base. */
export type SyncSide = 'local' | 'remote' | 'both'
export type SyncChoice = 'local' | 'remote' | 'skip'

/**
 * A value is a group name, a bot name, a group id, a parent id ('' for top
 * level), or one sibling list joined by newlines; null means absent.
 */
type Value = string | null
type Flat = Map<string, Value>
/** The last agreed values, keyed like the diff; stored as JSON on the desktop. */
export type SyncBase = Record<string, Value>

export interface SyncItem {
  key: string
  kind: SyncKind
  /** Group id for `group`/`group-parent`, parent id ('' top level) for `group-order`, handle for bots. */
  subject: string
  local: Value
  remote: Value
  side: SyncSide
  choice: SyncChoice
}

export interface SyncPlan {
  items: SyncItem[]
  local: Flat
  remote: Flat
  base: SyncBase | null
  /** Group order hints for groups outside the shared order. */
  localOrder: string[]
  remoteOrder: string[]
  /** Local group id to the id the same group has on the VPS. */
  remoteIdOf: Map<string, string>
  /** VPS group tree revision the remote view was read at, when it reports one. */
  remoteRev?: number
  /** Real groups nested under the VPS HX-AIOA roots: never sent with a parent or order. */
  aioaParentIds: string[]
}

const STAGING = new Set<string>(Object.values(SYNC_STAGING_GROUPS).map((name) => name.toLowerCase()))
/** Top-level sibling order; kept under its pre-nesting key so old bases still match. */
const ORDER_KEY = 'order'
/** Sibling order under one parent: `order:<parentId>`. */
const CHILD_ORDER = 'order:'
const PARENT = 'group-parent:'

function orderKeyOf(parent: string | null | undefined): string {
  return parent ? CHILD_ORDER + parent : ORDER_KEY
}

function isOrderKey(key: string): boolean {
  return key === ORDER_KEY || key.startsWith(CHILD_ORDER)
}
/** Base value for an item skipped before any base existed: it stays a conflict until decided. */
const UNKNOWN = '\u0000unknown'

/** The VPS view with each group renamed to the local id it matches by id, then by name. */
/** Drop the VPS HX-AIOA usage tree: the desktop never syncs, pulls or deletes it. */
export function localUsageGroupIds(groups: ReadonlyArray<SyncGroup & { localUsage?: boolean }>): Set<string> {
  const ids = new Set(groups.filter((g) => g.localUsage).map((g) => g.id))
  for (let grew = true; grew; ) {
    grew = false
    for (const g of groups) {
      if (g.parentId && ids.has(g.parentId) && !ids.has(g.id)) {
        ids.add(g.id)
        grew = true
      }
    }
  }
  return ids
}

export function withoutAioaView(view: SyncView): SyncView {
  const localIds = localUsageGroupIds(view.groups)
  const owned = aioaOwnedGroupIds(
    view.groups
      .filter((group) => !localIds.has(group.id))
      .map((group) => ({
        id: group.id,
        name: group.name,
        ...(group.parentId ? { parentId: group.parentId } : {}),
        ...(group.localUsage ? { localUsage: true } : {})
      }))
  )
  const dropIds = new Set([...owned, ...localIds])
  if (dropIds.size === 0) return view
  return {
    // A real group that hung under a synthetic group comes out at top level and
    // is flagged so the diff leaves its parent and order to the VPS.
    groups: view.groups
      .filter((group) => !dropIds.has(group.id))
      .map((group) => {
        if (!group.parentId || !dropIds.has(group.parentId)) return group
        const { parentId: _drop, ...rest } = group
        return { ...rest, aioaParent: true }
      }),
    bots: view.bots.filter((bot) => !dropIds.has(bot.groupId))
  }
}

export function stripAioaFromSyncBase(base: SyncBase | null): SyncBase | null {
  if (!base) return base
  // The usage roots and every synthetic group v1.13.7 added live in the base
  // under their own ids; rebuild the tree they describe so the same rule the
  // views use also catches the platform/state groups, not just `g_<hex>`. Real
  // groups nested under the AIOA roots stay in the base, only without the
  // parent/order link the desktop cannot own.
  const groups = Object.entries(base).flatMap(([key, name]) => {
    if (!key.startsWith('group:') || typeof name !== 'string') return []
    const id = key.slice('group:'.length)
    const parent = base[PARENT + id]
    return [
      {
        id,
        name: name === UNKNOWN ? '' : name,
        ...(typeof parent === 'string' && parent && parent !== UNKNOWN ? { parentId: parent } : {})
      }
    ]
  })
  const owned = aioaOwnedGroupIds(groups)
  const protectedIds = aioaProtectedGroupIds(groups)
  if (owned.size === 0) return base
  const out: SyncBase = {}
  for (const [key, value] of Object.entries(base)) {
    if (key.startsWith('group:') && owned.has(key.slice('group:'.length))) continue
    if (key.startsWith(PARENT) && owned.has(key.slice(PARENT.length))) continue
    if (key.startsWith(CHILD_ORDER) && owned.has(key.slice(CHILD_ORDER.length))) continue
    if (key.startsWith(PARENT) && typeof value === 'string' && (owned.has(value) || protectedIds.has(key.slice(PARENT.length)))) continue
    // Keep a bot whose group is a real group nested under an AIOA root; drop
    // bots that sit directly in a synthetic group.
    if (key.startsWith('bot-group:') && value !== null && owned.has(value) && !(protectedIds.has(value) && !owned.has(value))) continue
    out[key] = value
  }
  // Bot assignments to a real group whose only parent link was stripped stay.
  for (const key of Object.keys(base)) {
    if (!key.startsWith('bot-group:')) continue
    const value: string | null | undefined = base[key]
    const groupKey = typeof value === 'string' ? 'group:' + value : ''
    if (groupKey && out[groupKey] !== undefined) out[key] = value
  }
  // Sibling lists no longer mention the removed ids.
  for (const [key, value] of Object.entries(out)) {
    if (!isOrderKey(key) || typeof value !== 'string' || value === UNKNOWN) continue
    out[key] = value.split('\n').filter((id) => !owned.has(id)).join('\n')
  }
  return out
}

export function alignRemote(
  local: SyncView,
  remote: SyncView,
  known: SyncGroup[] = []
): { view: SyncView; remoteIdOf: Map<string, string> } {
  // Base groups count too, so a group deleted locally still finds its VPS copy.
  const mine = [...local.groups, ...known]
  const localIds = new Set(mine.map((group) => group.id))
  const localByName = new Map<string, string>()
  for (const group of mine) {
    const key = group.name.toLowerCase()
    if (!localByName.has(key)) localByName.set(key, group.id)
  }
  const toLocal = new Map<string, string>()
  const remoteIdOf = new Map<string, string>()
  for (const group of remote.groups) {
    const byName = localByName.get(group.name.toLowerCase())
    const id = localIds.has(group.id) ? group.id : byName && !remoteIdOf.has(byName) ? byName : group.id
    toLocal.set(group.id, id)
    remoteIdOf.set(id, group.id)
  }
  return {
    remoteIdOf,
    view: {
      groups: remote.groups.map((group) => ({
        id: toLocal.get(group.id)!,
        name: group.name,
        ...(group.parentId ? { parentId: toLocal.get(group.parentId) ?? group.parentId } : {})
      })),
      bots: remote.bots.map((bot) => ({ ...bot, groupId: toLocal.get(bot.groupId) ?? bot.groupId }))
    }
  }
}

function flatten(view: SyncView, handles: ReadonlySet<string>, ordered: ReadonlySet<string>): Flat {
  const flat: Flat = new Map()
  const groups = normalizeParents(view.groups)
  const lists = new Map<string, string[]>([[ORDER_KEY, []]])
  for (const group of groups) {
    flat.set('group:' + group.id, group.name)
    // A real group under the VPS AIOA tree keeps only its name in the diff:
    // its parent and sibling order belong to the VPS workspace.
    if (group.aioaParent) continue
    flat.set(PARENT + group.id, group.parentId ?? '')
    if (!ordered.has(group.id)) continue
    const key = orderKeyOf(group.parentId)
    lists.set(key, [...(lists.get(key) ?? []), group.id])
  }
  for (const bot of view.bots) {
    if (!handles.has(bot.handle)) continue
    flat.set('bot-name:' + bot.handle, bot.name)
    flat.set('bot-group:' + bot.handle, bot.groupId)
  }
  for (const [key, ids] of lists) flat.set(key, ids.join('\n'))
  return flat
}

function orderWithin(order: Value | undefined, ids: ReadonlySet<string>): Value {
  return typeof order === 'string' ? order.split('\n').filter((id) => ids.has(id)).join('\n') : null
}

/** A base from a view both sides held, such as the last payload pushed before bases existed. */
export function baseFromView(view: SyncView): SyncBase {
  const flat = flatten(view, new Set(view.bots.map((bot) => bot.handle)), new Set(view.groups.map((group) => group.id)))
  return Object.fromEntries(flat)
}

function idsOf(value: Value | undefined): string[] {
  return typeof value === 'string' && value ? value.split('\n') : []
}

/**
 * A sibling order is compared over the groups the base and both sides hold
 * in that list, so a group added, removed or moved to another parent (its
 * own item) is not taken for a reorder. When only membership differs, the
 * side whose members moved away from the base owns the list.
 */
function orderSide(local: Value, remote: Value, base: string): SyncSide {
  const baseIds = idsOf(base)
  const l = idsOf(local)
  const r = idsOf(remote)
  const common = new Set(baseIds.filter((id) => l.includes(id) && r.includes(id)))
  const b = baseIds.filter((id) => common.has(id)).join('\n')
  const lp = l.filter((id) => common.has(id)).join('\n')
  const rp = r.filter((id) => common.has(id)).join('\n')
  if (lp === b && rp !== b) return 'remote'
  if (rp === b && lp !== b) return 'local'
  if (lp !== b) return 'both'
  const same = (ids: string[]): boolean => ids.length === baseIds.length && ids.every((id) => baseIds.includes(id))
  return same(l) && !same(r) ? 'remote' : 'local'
}

function kindOf(key: string): { kind: SyncKind; subject: string } {
  if (key === ORDER_KEY) return { kind: 'group-order', subject: '' }
  if (key.startsWith(CHILD_ORDER)) return { kind: 'group-order', subject: key.slice(CHILD_ORDER.length) }
  const at = key.indexOf(':')
  return { kind: key.slice(0, at) as SyncKind, subject: key.slice(at + 1) }
}

function sideOf(local: Value, remote: Value, base: Value | undefined): SyncSide {
  if (base === undefined) return 'both'
  if (local === base) return 'remote'
  if (remote === base) return 'local'
  return 'both'
}

/** Remote-only staging groups are sync plumbing that pruning owns, never a user decision. */
function isPlumbing(key: string, local: Value, remote: Value): boolean {
  return key.startsWith('group:') && local === null && remote !== null && STAGING.has(remote.toLowerCase())
}

/** A parent travels with its group while the group exists on one side only. */
function parentRidesGroup(key: string, l: Flat, r: Flat): boolean {
  if (!key.startsWith(PARENT)) return false
  const group = 'group:' + key.slice(PARENT.length)
  return !l.has(group) || !r.has(group)
}

/**
 * Diff the two views. Only bots both sides hold are compared: a VPS-only
 * account cannot be pulled and a desktop-only one is imported, not merged.
 */
export function planSync(local: SyncView, remoteRaw: SyncView, base: SyncBase | null): SyncPlan {
  // The VPS AIOA tree: synthetic groups plus every real group nested under an
  // AIOA root. The synthetic part is dropped from both views; the real groups
  // stay syncable by name and bots, but their parent and sibling order are
  // owned by the VPS and never enter the diff.
  const protectedIds = aioaProtectedGroupIds(remoteRaw.groups)
  // Real groups under an AIOA root stay syncable by name and bots, but their
  // parent and sibling order belong to the VPS. Flag the desktop's copies of
  // those groups the same way so neither side sends a parent for them.
  const protectedNames = new Set(
    remoteRaw.groups
      .filter((group) => protectedIds.has(group.id) && !aioaOwnedGroupIds([group]).has(group.id))
      .map((group) => group.name.trim().toLowerCase())
  )
  const flagProtected = (view: SyncView): SyncView => ({
    ...view,
    groups: view.groups.map((group) =>
      group.parentId && protectedIds.has(group.parentId)
        ? { ...group, parentId: undefined, aioaParent: true }
        : group
    )
  })
  local = withoutAioaView(flagProtected(local))
  remoteRaw = withoutAioaView(remoteRaw)
  // Local copies of a protected real group may lack the AIOA parent link
  // (the desktop lost it); freeze their parent/order too, matched by name.
  local = {
    ...local,
    groups: local.groups.map((group) =>
      protectedNames.has(group.name.trim().toLowerCase()) ? { ...group, parentId: undefined, aioaParent: true } : group
    )
  }
  base = stripAioaFromSyncBase(base)
  const known = Object.entries(base ?? {}).flatMap(([key, name]) =>
    key.startsWith('group:') && typeof name === 'string' && name !== UNKNOWN ? [{ id: key.slice(6), name }] : []
  )
  const { view: remote, remoteIdOf } = alignRemote(local, remoteRaw, known)
  const remoteHandles = new Set(remote.bots.map((bot) => bot.handle))
  const shared = new Set(local.bots.map((bot) => bot.handle).filter((handle) => remoteHandles.has(handle)))
  const remoteGroupIds = new Set(remote.groups.map((group) => group.id))
  const ordered = new Set(local.groups.map((group) => group.id).filter((id) => remoteGroupIds.has(id)))
  const l = flatten(local, shared, ordered)
  const r = flatten(remote, shared, ordered)
  let b: SyncBase | null = null
  if (base) {
    b = { ...base }
    for (const key of Object.keys(b)) if (isOrderKey(key) && b[key] !== UNKNOWN) b[key] = orderWithin(b[key], ordered)
    if (!(ORDER_KEY in b)) b[ORDER_KEY] = null
  }
  const items: SyncItem[] = []
  for (const key of new Set([...l.keys(), ...r.keys()])) {
    const lv = l.get(key) ?? null
    const rv = r.get(key) ?? null
    if (lv === rv || isPlumbing(key, lv, rv) || parentRidesGroup(key, l, r)) continue
    // Parent and sibling order of a real group under the AIOA tree stay with
    // the VPS: never plan those keys as changes.
    if (
      (key.startsWith(PARENT) && protectedNames.has((local.groups.find((g) => g.id === key.slice(PARENT.length))?.name ?? '').trim().toLowerCase())) ||
      (key.startsWith(CHILD_ORDER) && protectedNames.has((local.groups.find((g) => g.id === key.slice(CHILD_ORDER.length))?.name ?? '').trim().toLowerCase()))
    ) continue
    // A base from before nesting knew its groups only at top level.
    const legacyParent = key.startsWith(PARENT) && b && !(key in b) && 'group:' + key.slice(PARENT.length) in b
    const known = b ? (key in b ? b[key]! : legacyParent ? '' : null) : undefined
    const side =
      isOrderKey(key) && typeof known === 'string' && known !== UNKNOWN
        ? orderSide(lv, rv, known)
        : sideOf(lv, rv, known === UNKNOWN ? undefined : known)
    // A real group the VPS lost is never silently dropped on the desktop:
    // push the local row back instead of reporting a local-only deletion.
    if (key.startsWith('group:') && lv !== null && rv === null) {
      items.push({ key, ...kindOf(key), local: lv, remote: rv, side: 'local', choice: 'local' })
      continue
    }
    items.push({ key, ...kindOf(key), local: lv, remote: rv, side, choice: side === 'both' ? 'skip' : side })
  }
  return {
    items,
    local: l,
    remote: r,
    base: b,
    localOrder: local.groups.map((group) => group.id),
    remoteOrder: remote.groups.map((group) => group.id),
    remoteIdOf,
    aioaParentIds: [...protectedIds]
  }
}

/**
 * What an unattended sync may do: push local-only changes, pull VPS-only
 * changes, and leave changes both sides made for the person.
 */
export function autoChoices(items: SyncItem[]): SyncItem[] {
  return items.map((item) => ({ ...item, choice: item.side === 'both' ? 'skip' : item.side }))
}

/** Items an unattended sync leaves for the person to decide: both sides changed them. */
export function pendingItems(items: SyncItem[]): SyncItem[] {
  return items.filter((item) => item.side === 'both')
}

function unflatten(flat: Flat, hints: string[][], handles: Iterable<string>): SyncView {
  const names = new Map<string, string>()
  for (const [key, value] of flat) if (key.startsWith('group:') && value !== null) names.set(key.slice(6), value)
  // Every known group once, in hint order, with the parent the flat map gives it.
  const rough: SyncGroup[] = []
  const seen = new Set<string>()
  for (const id of [...hints.flat(), ...names.keys()]) {
    if (!id || seen.has(id) || !names.has(id)) continue
    seen.add(id)
    const parent = flat.get(PARENT + id)
    rough.push({ id, name: names.get(id)!, ...(parent ? { parentId: parent } : {}) })
  }
  const groups = normalizeParents(rough)
  const kids = new Map<string | null, SyncGroup[]>()
  for (const group of groups) {
    const key = group.parentId ?? null
    kids.set(key, [...(kids.get(key) ?? []), group])
  }
  const order: SyncGroup[] = []
  const walk = (parent: string | null): void => {
    const children = kids.get(parent) ?? []
    const listed = idsOf(flat.get(orderKeyOf(parent)))
    const ranked = [
      ...listed.flatMap((id) => children.filter((group) => group.id === id)),
      ...children.filter((group) => !listed.includes(group.id))
    ]
    for (const group of ranked) {
      order.push(group)
      walk(group.id)
    }
  }
  walk(null)
  const bots: SyncBot[] = []
  for (const handle of handles) {
    const name = flat.get('bot-name:' + handle)
    const groupId = flat.get('bot-group:' + handle)
    if (name && groupId) bots.push({ handle, name, groupId })
  }
  return { groups: order, bots }
}

export interface SyncResolution {
  /** Desktop workspace after the "use VPS" picks; shared bots only. */
  local: SyncView
  /** What to send: VPS values stay where the pick was "use VPS" or "skip". */
  push: SyncView
  /** Local group ids the push deletes on the VPS, already translated to VPS ids. */
  deleteGroupIds: string[]
  /** The next base: agreed values, and the old base for skipped items so they come back. */
  base: SyncBase
}

export function resolveSync(plan: SyncPlan, items: SyncItem[]): SyncResolution {
  const local: Flat = new Map(plan.local)
  const push: Flat = new Map()
  const decided = new Set(items.map((item) => item.key))
  // Undecided keys are equal on both sides, or staging plumbing the push must leave out so it is pruned.
  for (const key of new Set([...plan.local.keys(), ...plan.remote.keys()])) {
    if (!decided.has(key)) push.set(key, plan.local.get(key) ?? null)
  }
  const base: SyncBase = { ...plan.base }
  for (const [key, value] of push) base[key] = value
  for (const item of items) {
    if (item.choice === 'skip') {
      push.set(item.key, item.remote)
      if (!plan.base || !(item.key in plan.base)) base[item.key] = UNKNOWN
      else base[item.key] = plan.base[item.key]!
      continue
    }
    const value = item.choice === 'local' ? item.local : item.remote
    local.set(item.key, value)
    push.set(item.key, value)
    base[item.key] = value
  }
  // A group on one side only brings its parent along with whichever side won.
  for (const item of items) {
    if (item.kind !== 'group') continue
    const key = PARENT + item.subject
    if (!parentRidesGroup(key, plan.local, plan.remote)) continue
    const remote = plan.remote.get(key) ?? null
    if (item.choice === 'skip') {
      push.set(key, remote)
      if (plan.base && key in plan.base) base[key] = plan.base[key]!
      else delete base[key]
      continue
    }
    const value = item.choice === 'local' ? (plan.local.get(key) ?? null) : remote
    local.set(key, value)
    push.set(key, value)
    base[key] = value
  }
  const handles = new Set<string>()
  for (const key of local.keys()) if (key.startsWith('bot-name:')) handles.add(key.slice(9))
  const hints = [plan.localOrder, plan.remoteOrder]
  const deleteGroupIds = items
    .filter((item) => item.kind === 'group' && item.remote !== null && push.get(item.key) === null)
    .map((item) => plan.remoteIdOf.get(item.subject) ?? item.subject)
    .filter((id) => !isAioaOwnedGroupId(id) && !plan.aioaParentIds.includes(id))
  return {
    local: unflatten(local, hints, handles),
    push: unflatten(push, [plan.remoteOrder, plan.localOrder], handles),
    deleteGroupIds,
    base
  }
}

/** Even with nothing apparently moved, re-plan this often: bot renames on the VPS do not bump groupsRev. */
export const SYNC_FORCE_AFTER_MS = 30 * 60_000

/** What the desktop remembers about the last finished sync with one VPS. */
export interface SyncState {
  /** VPS groupsRev after that sync; null when the VPS does not report one. */
  rev: number | null
  /** Local groups, names and assignments at that time. */
  signature: string
  at: number
}

/**
 * True when neither side can have moved since the last finished sync: the
 * VPS groupsRev and the local signature are the same, and it is recent.
 */
export function syncUnchanged(state: SyncState | undefined, rev: number | null, signature: string, now: number): boolean {
  if (!state || rev === null || state.rev !== rev) return false
  return state.signature === signature && now - state.at < SYNC_FORCE_AFTER_MS
}
