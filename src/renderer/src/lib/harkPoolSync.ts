import { getBridge } from '@/lib/bridge'
import { useBotStore } from '@/store/botStore'
import { findHarkAccountId, harkPoolAccountId, parseHarkPoolAccounts, type HarkPoolAccount } from '@shared/harkPool'

const GATEWAY = 'http://localhost:8920'
const IMPORT_CONCURRENCY = 8
const RESTORE_KEY = 'botark:auto-group-restore-v2'
const QUOTA_GROUP_NAMES = ['无月额度', '月额度(耗尽)']

interface LegacyGroup {
  id: string
  name: string
  bots: string[]
}

/** Bot ids in the workspace snapshot taken before the quota sync was added. */
const LEGACY_GROUPS: LegacyGroup[] = [
  {
    id: 'g-work',
    name: 'Workspace',
    bots: [
      'bot_acc_tmpusp9kc4yie_vking_cc',
      'bot_acc_tmpust2fgec8p_vking_cc',
      'bot_acc_tmpusvbw06ogb_weiyuabc_com',
      'bot_acc_tmpusxmfwd4ih_vking_cc',
      'bot_acc_us1hsm4py020ghr2q8_loliko_top',
      'bot_acc_us2bw9gptu3vybg0de_loliko_top',
      'bot_acc_us33doxq97t5hvogy5_loliko_top',
      'bot_acc_us35vhjs54000m363a_loliko_top',
      'bot_acc_us3sltj7mrov13xt4h_loliko_top',
      'bot_acc_us5krx4rhr1rt6f9jv_loliko_top',
      'bot_acc_us807sozd6h9yec1a1_loliko_top',
      'bot_acc_us97sexqj8aoecgxhu_loliko_top',
      'bot_acc_usc0sevij2l5mqpvy0_loliko_top',
      'bot_acc_usc8yzm6cy8dlodao2_loliko_top',
      'bot_acc_uscb8hhnrscripf6pt_loliko_top',
      'bot_acc_useao4ekber2x3dgo0_loliko_top',
      'bot_acc_ushur126k7kaijuldr_loliko_top',
      'bot_acc_usi3i2hruzxh1qtoac_loliko_top',
      'bot_acc_usjxbrszixugnso99k_loliko_top',
      'bot_acc_usk1dizq2r0a7b0c6u_loliko_top',
      'bot_acc_usk388p269pkec3p5q_loliko_top',
      'bot_acc_uskg75zzwlx3c5uypp_loliko_top',
      'bot_acc_usku5cmblx_kaion_bond'
    ]
  },
  {
    id: 'grp_mwqbwbpr30ir5q0',
    name: 'Pro2',
    bots: [
      'bot_acc_hk052n7xhb_crying_top',
      'bot_acc_hknjunvyj7_kaion_bond',
      'bot_acc_hkup0177fr_crying_top',
      'bot_acc_tmphke4kksspb_vking_cc',
      'bot_acc_tmphknyh5fm1u_vking_cc',
      'bot_acc_tmphkpmjo1gg2_ashotmail_shop',
      'bot_acc_tmphks09ifh0o_vking_cc'
    ]
  },
  {
    id: 'grp_mwrf7gb41twrksl',
    name: 'Pro1',
    bots: [
      'bot_acc_hk4tb72psp_crying_top',
      'bot_acc_hkj2thyxtl_ljyyt_bond',
      'bot_acc_hkl8ujcli3_ljyyt_bond',
      'bot_acc_hkoatjfvl1_crying_top',
      'bot_acc_tmphk1s3we5u5_ashotmail_shop',
      'bot_acc_tmphk2mfvys3e_ashotmail_shop',
      'bot_acc_tmphka6xb2k8o_weiyuabc_com',
      'bot_acc_tmphkbbiquxpd_ashotmail_shop',
      'bot_acc_tmphkdntabuxh_ashotmail_shop',
      'bot_acc_tmphknygqg5jg_ashotmail_shop',
      'bot_acc_tmphkqexll6j5_vking_cc',
      'bot_acc_tmphkst47f0oh_vking_cc',
      'bot_acc_tmphkx7e9du61_vking_cc',
      'bot_acc_tmphkzj5zd0f3_ashotmail_shop',
      'bot_acc_tmpus12iypmyf_ashotmail_shop',
      'bot_acc_tmpus1w86m31b_ashotmail_shop',
      'bot_acc_tmpus3ykmxprr_weiyuabc_com',
      'bot_acc_tmpus4hq1ft7y_weiyuabc_com',
      'bot_acc_tmpus5gnd1y7g_vking_cc',
      'bot_acc_tmpus839a1l41_ashotmail_shop',
      'bot_acc_tmpus8dhlyy8r_weiyuabc_com',
      'bot_acc_tmpus92y3r3ls_vking_cc',
      'bot_acc_tmpus9oc9v1h4_ashotmail_shop',
      'bot_acc_tmpusasrdqven_ashotmail_shop',
      'bot_acc_tmpuseqc2zy18_vking_cc',
      'bot_acc_tmpusg9k787av_vking_cc',
      'bot_acc_tmpusi4qusuzz_vking_cc',
      'bot_acc_tmpusmc9nlv2k_ashotmail_shop',
      'bot_acc_usj5w585rxcpqproc5_loliko_top',
      'bot_acc_usl5s4yf5p_ljyyt_bond',
      'bot_acc_usngxr55t0k2bbayw4_loliko_top',
      'bot_acc_uso01wcxofxicovlow_loliko_top',
      'bot_acc_uso053o2nj30tfjmlv_loliko_top',
      'bot_acc_usoan3r0jn_ljyyt_bond',
      'bot_acc_usqji62uzp9y5zxqm6_loliko_top',
      'bot_acc_usqu9fghi8ydg9bck4_loliko_top',
      'bot_acc_usr9syuzya2moix1me_loliko_top',
      'bot_acc_ussxntm0so_kaion_bond',
      'bot_acc_ustbhh647ta1y8o5t0_loliko_top',
      'bot_acc_ustwhh8i6n_ljyyt_bond',
      'bot_acc_usvow29qzya47wff1y_loliko_top',
      'bot_acc_usvzm1mi8le2n0i60h_loliko_top',
      'bot_acc_usw1vo61vu_crying_top',
      'bot_acc_usw6rotnzq_crying_top',
      'bot_acc_uswa7y2lsmwi3sht9x_loliko_top',
      'bot_acc_uswd45fbcstee7ko7t_loliko_top',
      'bot_acc_uswsc6not7_crying_top',
      'bot_acc_usx35eux70_crying_top',
      'bot_acc_usxq0rvv6n_kaion_bond',
      'bot_acc_usyvnsh6hntnievldn_loliko_top'
    ]
  }
]

const LEGACY_GROUP_BY_BOT = new Map<string, string>(
  LEGACY_GROUPS.flatMap((group) => group.bots.map((botId) => [botId, group.name] as [string, string]))
)

export interface HarkPoolSyncResult {
  added: number
  moved: number
  kept: number
  placed_none: number
  existing: number
  refreshed: number
  failed: number
  skipped: number
}

type HarkPoolSyncProgress = (text: string) => void

function defaultGroupId(): string {
  const state = useBotStore.getState()
  const preferred = state.groups.find(
    (group) => group.id === 'g-work' || group.name.trim().toLowerCase() === 'workspace'
  )
  return preferred?.id ?? state.addGroup('Workspace')
}

function normalizeGroupName(name: string): string {
  return name.trim().toLowerCase()
}

/**
 * Restore the pre-sync membership of every bot that exists in the saved
 * 2026-11-26 workspace snapshot, then drop the two quota groups. New bots keep
 * their hand-made group, or fall back to Workspace when the old sync placed them
 * in Pro1/Pro2. A missing Pro1/Pro2 group is rebuilt because an earlier bad
 * restore could have removed it.
 */
export function restoreAutoGroupedBots(): number {
  if (typeof localStorage === 'undefined') return 0
  const state = useBotStore.getState()
  const hasQuotaGroup = state.groups.some((group) =>
    QUOTA_GROUP_NAMES.includes(group.name.trim())
  )
  if (localStorage.getItem(RESTORE_KEY) && !hasQuotaGroup) return 0
  if (!state.bots.some((bot) => LEGACY_GROUP_BY_BOT.has(bot.id))) {
    localStorage.setItem(RESTORE_KEY, '1')
    return 0
  }
  const proGroupsMissing =
    !state.groups.some((group) => normalizeGroupName(group.name) === 'pro1') ||
    !state.groups.some((group) => normalizeGroupName(group.name) === 'pro2')
  const groups = [...state.groups]
  const byName = new Map(groups.map((group) => [normalizeGroupName(group.name), group]))
  const ensureGroup = (id: string, name: string): string => {
    const existing = groups.find((group) => group.id === id) ?? byName.get(normalizeGroupName(name))
    if (existing) {
      byName.set(normalizeGroupName(name), existing)
      return existing.id
    }
    groups.push({ id, name })
    byName.set(normalizeGroupName(name), { id, name })
    return id
  }
  const workspaceId = ensureGroup('g-work', 'Workspace')
  ensureGroup('grp_mwqbwbpr30ir5q0', 'Pro2')
  ensureGroup('grp_mwrf7gb41twrksl', 'Pro1')
  const groupIdByName = new Map(groups.map((group) => [normalizeGroupName(group.name), group.id]))
  const groupById = new Map(groups.map((group) => [group.id, group]))
  const quotaIds = new Set(
    groups.filter((group) => QUOTA_GROUP_NAMES.includes(group.name.trim())).map((group) => group.id)
  )
  let moved = 0
  const bots = state.bots.map((bot) => {
    const currentName = groupById.get(bot.groupId)?.name.trim().toLowerCase() ?? ''
    const inQuota = quotaIds.has(bot.groupId)
    const inPro = currentName === 'pro1' || currentName === 'pro2'
    const originalName = LEGACY_GROUP_BY_BOT.get(bot.id)
    let targetId = bot.groupId
    if (originalName && (inQuota || inPro || (proGroupsMissing && currentName === 'workspace'))) {
      targetId = groupIdByName.get(normalizeGroupName(originalName)) ?? bot.groupId
    } else if (!originalName && (inQuota || inPro)) {
      targetId = workspaceId
    }
    if (targetId === bot.groupId) return bot
    moved += 1
    return { ...bot, groupId: targetId }
  })
  useBotStore.setState({
    bots,
    groups: groups.filter((group) => !quotaIds.has(group.id)),
    collapsedGroups: Object.fromEntries(
      Object.entries(state.collapsedGroups).filter(([id]) => !quotaIds.has(id))
    )
  })
  localStorage.setItem(RESTORE_KEY, '1')
  return moved
}

export interface HarkPoolSyncOptions {
  sinceMs?: number
  /** Only import these pool emails (lowercase). Used by the pool watcher. */
  emails?: string[]
}

let syncTail: Promise<void> = Promise.resolve()

/** Serialise pool syncs: the registration watcher and the pool watcher can overlap. */
export function syncHarkPool(
  onProgress?: HarkPoolSyncProgress,
  options: HarkPoolSyncOptions = {}
): Promise<HarkPoolSyncResult> {
  const run = syncTail.then(() => doSyncHarkPool(onProgress, options))
  syncTail = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

/** Pull the local Hark pool and import new sessions without moving existing bots. */
async function doSyncHarkPool(
  onProgress?: HarkPoolSyncProgress,
  options: HarkPoolSyncOptions = {}
): Promise<HarkPoolSyncResult> {
  const hark = getBridge()?.hark
  if (!hark?.importCredentials) throw new Error('仅桌面版可用')
  onProgress?.('正在读取 Hark 号池...')
  const exportRes = await fetch(GATEWAY + '/api/accounts/export?with_token=1')
  if (!exportRes.ok) throw new Error(`Hark 网关返回 ${exportRes.status}`)
  const parsed = parseHarkPoolAccounts(await exportRes.json())
  if (parsed.accounts.length === 0) throw new Error('号池为空或没有可导入的会话')
  let accounts = options.sinceMs === undefined
    ? parsed.accounts
    : parsed.accounts.filter((account) => typeof account.startedAt !== 'number' || account.startedAt >= options.sinceMs!)
  if (options.emails) {
    const wanted = new Set(options.emails.map((email) => email.trim().toLowerCase()).filter(Boolean))
    accounts = accounts.filter((account) => wanted.has(account.email))
  }

  const groupId = defaultGroupId()
  let added = 0
  let failed = 0
  let existing = 0
  const pending: HarkPoolAccount[] = []

  for (const account of accounts) {
    const known = findHarkAccountId(useBotStore.getState().accounts, account.email)
    if (known || useBotStore.getState().accounts[harkPoolAccountId(account.email)]) {
      existing += 1
      continue
    }
    pending.push(account)
  }

  for (let start = 0; start < pending.length; start += IMPORT_CONCURRENCY) {
    const batch = pending.slice(start, start + IMPORT_CONCURRENCY)
    onProgress?.(`正在导入 ${start + 1}-${start + batch.length}/${pending.length}`)
    const results = await Promise.all(
      batch.map(async (account) => {
        const accountId = harkPoolAccountId(account.email)
        const status = await hark.importCredentials({
          accountId,
          rawInput: account.sessionToken,
          skipProbe: true
        })
        return { account, accountId, status }
      })
    )
    for (const { account, accountId, status } of results) {
      if (!status.signedIn) {
        failed += 1
        continue
      }
      const local = account.email.split('@')[0] || 'Hark'
      useBotStore.getState().addBot({
        id: `bot_${accountId}`,
        platformId: 'hark',
        name: uniqueName(`Hark ${local}`, useBotStore.getState().bots.map((item) => item.name)),
        emoji: '✨',
        accounts: [{ key: accountId, accountId, displayName: account.email, handle: account.email }],
        group: { kind: 'existing', groupId },
        background: true,
        skipConnect: true
      })
      useBotStore.getState().setAccountStatus(accountId, 'online')
      added += 1
    }
  }

  return {
    added,
    moved: 0,
    kept: 0,
    placed_none: 0,
    existing,
    refreshed: 0,
    failed,
    skipped: parsed.skipped
  }
}

function uniqueName(base: string, taken: string[]): string {
  const lower = new Set(taken.map((name) => name.toLowerCase()))
  if (!lower.has(base.toLowerCase())) return base
  for (let n = 2; ; n += 1) {
    const candidate = `${base} ${n}`
    if (!lower.has(candidate.toLowerCase())) return candidate
  }
}
