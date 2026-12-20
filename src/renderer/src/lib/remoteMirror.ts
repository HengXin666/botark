/**
 * Push the local workspace shape (group names, bot names, assignments) to the
 * BotArk VPS, then refresh the local sidebar from the Hark gateway pool.
 */
import { getBridge } from '@/lib/bridge'
import { useBotStore } from '@/store/botStore'
import type { HarkMetadataResult, HarkMirrorCounts } from '@shared/ipc'
import type { QuotaSample } from '@shared/quotaUsage'
import { quotasToMirror, type WorkspaceMetadataQuota } from '@shared/workspaceMetadata'
import { loadQuotaSamples, subscribeQuotaSamples } from '@/lib/quotaUsageHistory'

const SETTINGS_KEY = 'botark-remote-mirror-v1'
const META_SIGNATURE_KEY = 'botark-remote-meta-signature-v1'

export interface RemoteMirrorSettings {
  url: string
  token: string
}

function harkRows(): Array<{ accountId: string; email: string; name: string; groupId: string }> {
  const state = useBotStore.getState()
  const rows: Array<{ accountId: string; email: string; name: string; groupId: string }> = []
  for (const bot of state.bots) {
    const first = bot.activeAccountId || bot.accountIds[0] || ''
    const account = state.accounts[first]
    if (!account || account.platformId !== 'hark') continue
    const email = (account.handle || account.displayName || '').trim().toLowerCase()
    if (!email) continue
    rows.push({ accountId: account.id, email, name: bot.name, groupId: bot.groupId })
  }
  return rows
}

function localRows(): Array<{ email: string; name: string; groupId: string }> {
  return harkRows().map(({ email, name, groupId }) => ({ email, name, groupId }))
}

/** Fresh quota readings of the mirrored Hark accounts; built only when a push goes out. */
function localQuotas(): WorkspaceMetadataQuota[] {
  const handles = new Map(harkRows().map((row) => [row.accountId, row.email]))
  return quotasToMirror(loadQuotaSamples(), handles, Date.now())
}

function newestCapture(samples: QuotaSample[]): number {
  return samples.reduce((max, sample) => Math.max(max, sample.capturedAt), 0)
}

let quotaStamp: number | null = null

/**
 * Newest quota capture time, kept current by the history's change event so
 * the signature check that runs on every store change never parses history.
 */
function latestQuotaCapture(): number {
  if (quotaStamp === null) {
    quotaStamp = newestCapture(loadQuotaSamples())
    subscribeQuotaSamples((samples) => {
      quotaStamp = newestCapture(samples)
    })
  }
  return quotaStamp
}

export function loadMirrorSettings(): RemoteMirrorSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (!raw) return { url: '', token: '' }
    const parsed = JSON.parse(raw) as Partial<RemoteMirrorSettings>
    return {
      url: typeof parsed.url === 'string' ? parsed.url : '',
      token: typeof parsed.token === 'string' ? parsed.token : ''
    }
  } catch {
    return { url: '', token: '' }
  }
}

export function saveMirrorSettings(next: RemoteMirrorSettings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(next))
}

/** Import missing sessions on the VPS and mirror group names, bot names and assignments. */
export async function mirrorWorkspaceToVps(
  onProgress?: (text: string) => void
): Promise<{
  accounts: number
  imported: number
  failed: number
  groups: number
  bots: number
  counts: HarkMirrorCounts | null
}> {
  const bridge = getBridge()?.hark
  if (!bridge?.mirrorWorkspace) throw new Error('仅桌面版可用')
  const settings = loadMirrorSettings()
  if (!settings.url || !settings.token) throw new Error('先填写 VPS 地址与 API Key')
  const bots = localRows()
  if (bots.length === 0) throw new Error('本地没有 Hark bot 可同步')
  const groups = useBotStore.getState().groups.map((group) => ({ id: group.id, name: group.name }))
  onProgress?.(`正在同步 ${bots.length} 个 Hark bot 到 VPS...`)
  return bridge.mirrorWorkspace({ url: settings.url, token: settings.token, groups, bots, quotas: localQuotas() })
}

function metadataRequest(): {
  groups: Array<{ id: string; name: string }>
  bots: Array<{ email: string; name: string; groupId: string }>
} {
  const groups = useBotStore.getState().groups.map((group) => ({ id: group.id, name: group.name }))
  return { groups, bots: localRows() }
}

/** What the VPS should hold: target plus groups, names, assignments and quota freshness, never tokens. */
export function metadataSignature(): string {
  return JSON.stringify([loadMirrorSettings().url.trim(), metadataRequest(), latestQuotaCapture()])
}

export function lastPushedSignature(): string {
  try {
    return localStorage.getItem(META_SIGNATURE_KEY) ?? ''
  } catch {
    return ''
  }
}

export function metadataSyncReady(): boolean {
  const settings = loadMirrorSettings()
  return Boolean(getBridge()?.hark?.mirrorMetadata && settings.url && settings.token && localRows().length)
}

/** Push group names, bot names, assignments and fresh quota readings to the VPS; local values win. */
export async function syncMetadataToVps(): Promise<HarkMetadataResult> {
  const bridge = getBridge()?.hark
  if (!bridge?.mirrorMetadata) throw new Error('仅桌面版可用')
  const settings = loadMirrorSettings()
  if (!settings.url || !settings.token) throw new Error('先填写 VPS 地址与 API Key')
  const signature = metadataSignature()
  const { groups, bots } = metadataRequest()
  if (bots.length === 0) throw new Error('本地没有 Hark bot 可同步')
  const result = await bridge.mirrorMetadata({ url: settings.url, token: settings.token, groups, bots, quotas: localQuotas() })
  localStorage.setItem(META_SIGNATURE_KEY, signature)
  return result
}
