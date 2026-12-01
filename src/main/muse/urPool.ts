/** Pull the UR pool subscription into BotArk's proxy pool. */
import type { UrPoolSyncResult } from '@shared/ipc'
import { importSubscription } from './proxySubscription'

const ENV_URL = 'UR_POOL_SUB_URL'

/** Return the configured UR pool subscription URL, or empty when disabled. */
export function urPoolSubUrl(): string {
  return (process.env[ENV_URL] ?? '').trim()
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
