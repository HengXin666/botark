/** Pull the UR pool subscription into BotArk's proxy pool. */
import type { UrPoolSyncResult } from '@shared/ipc'
import { importSubscription } from './proxySubscription'

const ENV_URL = 'UR_POOL_SUB_URL'

/** Local desktop default: the bundled ur-pool service on this host. */
export const DEFAULT_LOCAL_UR_POOL_URL = 'http://127.0.0.1:28540/sub/ur-pool.yaml'

/** Return the configured UR pool subscription URL, or empty when disabled. */
export function urPoolSubUrl(): string {
  const configured = (process.env[ENV_URL] ?? '').trim()
  if (configured) return configured
  // Web deployments run in a container; localhost is not the host's ur-pool.
  // They must set UR_POOL_SUB_URL explicitly.
  if (process.env.BOTARK_WEB === '1') return ''
  return DEFAULT_LOCAL_UR_POOL_URL
}

/** Import all working UR accounts as https proxy-pool entries. */
let activeSync: Promise<UrPoolSyncResult> | null = null

export function syncUrPool(): Promise<UrPoolSyncResult> {
  if (!activeSync) {
    activeSync = runUrPoolSync().finally(() => {
      activeSync = null
    })
  }
  return activeSync
}

async function runUrPoolSync(): Promise<UrPoolSyncResult> {
  const url = urPoolSubUrl()
  if (!url) {
    return { configured: false, url: '', imported: 0, total: 0, selected: 0, errors: [] }
  }
  const result = await importSubscription(
    url,
    'https',
    { allowedModes: ['http', 'https'], requirePublicIp: false },
    'ur'
  )
  return {
    configured: true,
    url: result.maskedUrl,
    imported: result.imported,
    total: result.total,
    selected: result.selected,
    errors: result.errors
  }
}
