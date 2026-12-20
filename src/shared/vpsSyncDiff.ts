import { SYNC_STAGING_GROUPS } from './workspaceMetadata'

/**
 * Three-way diff between the desktop workspace, the VPS workspace and the
 * state both sides agreed on at the last sync. Every syncable fact is one
 * key in a flat map, so a group name, a bot's group, a bot's name and the
 * group order all go through the same merge rule.
 */
export interface SyncGroup {
  id: string
  name: string
}

export interface SyncBot {
  /** Account handle, lower-cased; the key both instances share. */
  handle: string
  name: string
  groupId: string
}

/** One side's view. `groups` is in sidebar order. */
export interface SyncView {
  groups: SyncGroup[]
  bots: SyncBot[]
}

export type SyncKind = 'group' | 'group-order' | 'bot-name' | 'bot-group'
/** Who changed the value since the base; `both` is a conflict, also used when there is no base. */
export type SyncSide = 'local' | 'remote' | 'both'
export type SyncChoice = 'local' | 'remote' | 'skip'

/** A value is a group name, a bot name, a group id, or the group order joined by newlines; null means absent. */
type Value = string | null
type Flat = Map<string, Value>
/** The last agreed values, keyed like the diff; stored as JSON on the desktop. */
export type SyncBase = Record<string, Value>

export interface SyncItem {
  key: string
  kind: SyncKind
  /** Group id for `group`, account handle for the bot kinds. */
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
}

const STAGING = new Set<string>(Object.values(SYNC_STAGING_GROUPS).map((name) => name.toLowerCase()))
const ORDER_KEY = 'order'
/** Base value for an item skipped before any base existed: it stays a conflict until decided. */
const UNKNOWN = '\u0000unknown'

/** The VPS view with each group renamed to the local id it matches by id, then by name. */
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
      groups: remote.groups.map((group) => ({ id: toLocal.get(group.id)!, name: group.name })),
      bots: remote.bots.map((bot) => ({ ...bot, groupId: toLocal.get(bot.groupId) ?? bot.groupId }))
    }
  }
}

function flatten(view: SyncView, handles: ReadonlySet<string>, ordered: ReadonlySet<string>): Flat {
  const flat: Flat = new Map()
  for (const group of view.groups) flat.set('group:' + group.id, group.name)
  for (const bot of view.bots) {
    if (!handles.has(bot.handle)) continue
    flat.set('bot-name:' + bot.handle, bot.name)
    flat.set('bot-group:' + bot.handle, bot.groupId)
  }
  flat.set(ORDER_KEY, view.groups.filter((group) => ordered.has(group.id)).map((group) => group.id).join('\n'))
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

/** Order is compared over the groups the base knew, so a group added since then is not a reorder. */
function orderSide(local: Value, remote: Value, base: string): SyncSide {
  const ids = new Set(base.split('\n'))
  const l = orderWithin(local, ids)
  const r = orderWithin(remote, ids)
  if (l === base && r !== base) return 'remote'
  if (r === base && l !== base) return 'local'
  return l === base ? 'local' : 'both'
}

function kindOf(key: string): { kind: SyncKind; subject: string } {
  if (key === ORDER_KEY) return { kind: 'group-order', subject: '' }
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

/**
 * Diff the two views. Only bots both sides hold are compared: a VPS-only
 * account cannot be pulled and a desktop-only one is imported, not merged.
 */
export function planSync(local: SyncView, remoteRaw: SyncView, base: SyncBase | null): SyncPlan {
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
  const b: SyncBase | null = base ? { ...base, [ORDER_KEY]: orderWithin(base[ORDER_KEY], ordered) } : null
  const items: SyncItem[] = []
  for (const key of new Set([...l.keys(), ...r.keys()])) {
    const lv = l.get(key) ?? null
    const rv = r.get(key) ?? null
    if (lv === rv || isPlumbing(key, lv, rv)) continue
    const known = b ? (key in b ? b[key]! : null) : undefined
    const side =
      key === ORDER_KEY && typeof known === 'string' && known !== UNKNOWN
        ? orderSide(lv, rv, known)
        : sideOf(lv, rv, known === UNKNOWN ? undefined : known)
    items.push({ key, ...kindOf(key), local: lv, remote: rv, side, choice: side === 'both' ? 'skip' : side })
  }
  return {
    items,
    local: l,
    remote: r,
    base: b,
    localOrder: local.groups.map((group) => group.id),
    remoteOrder: remote.groups.map((group) => group.id),
    remoteIdOf
  }
}

/** What an unattended push may do: send local-only changes, leave the rest for the person. */
export function autoChoices(items: SyncItem[]): SyncItem[] {
  return items.map((item) => ({ ...item, choice: item.side === 'local' ? 'local' : 'skip' }))
}

/** Items an unattended push leaves for the person to decide. */
export function pendingItems(items: SyncItem[]): SyncItem[] {
  return items.filter((item) => item.side !== 'local')
}

function unflatten(flat: Flat, hints: string[][], handles: Iterable<string>): SyncView {
  const names = new Map<string, string>()
  for (const [key, value] of flat) if (key.startsWith('group:') && value !== null) names.set(key.slice(6), value)
  const order: string[] = []
  const seen = new Set<string>()
  for (const id of [...(flat.get(ORDER_KEY) ?? '').split('\n'), ...hints.flat()]) {
    if (!id || seen.has(id) || !names.has(id)) continue
    seen.add(id)
    order.push(id)
  }
  const bots: SyncBot[] = []
  for (const handle of handles) {
    const name = flat.get('bot-name:' + handle)
    const groupId = flat.get('bot-group:' + handle)
    if (name && groupId) bots.push({ handle, name, groupId })
  }
  return { groups: order.map((id) => ({ id, name: names.get(id)! })), bots }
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
  const handles = new Set<string>()
  for (const key of local.keys()) if (key.startsWith('bot-name:')) handles.add(key.slice(9))
  const hints = [plan.localOrder, plan.remoteOrder]
  const deleteGroupIds = items
    .filter((item) => item.kind === 'group' && item.remote !== null && push.get(item.key) === null)
    .map((item) => plan.remoteIdOf.get(item.subject) ?? item.subject)
  return {
    local: unflatten(local, hints, handles),
    push: unflatten(push, [plan.remoteOrder, plan.localOrder], handles),
    deleteGroupIds,
    base
  }
}
