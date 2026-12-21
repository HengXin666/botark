// Security vault channels and audit views

import type { MuseProxyMode } from './museIpc'

export const VAULT_CHANNELS = {
  status: 'bothub:vault:status',
  getSecret: 'bothub:vault:get-secret',
  setSecret: 'bothub:vault:set-secret',
  deleteSecret: 'bothub:vault:delete-secret',
  clearAll: 'bothub:vault:clear-all',
  hardenPermissions: 'bothub:vault:harden-permissions'
} as const

export interface SecurityStoreAudit {
  id: string
  label: string
  fileName: string
  exists: boolean
  modeOctal: string | null
  ownerOnly: boolean
  entryCount: number
}

export interface SecurityAccountAudit {
  accountId: string
  platformId?: 'meta-muse' | 'grok' | 'hark' | 'dot' | 'hermes' | 'antigravity' | 'heymomo'
  partition: string
  transportProtocol: string
  credentialIsolation: string
  proxyMode: MuseProxyMode
  proxyEndpoint?: string
  proxyReadable: boolean
  failClosedGuard: boolean
}

export interface SecurityVaultStatus {
  checkedAtMs: number
  keychainAvailable: boolean
  cipherSuite: string
  codeSigned: boolean
  signingAuthority?: string
  rendererSandbox: {
    contextIsolation: boolean
    sandbox: boolean
    zeroRendererTokens: boolean
  }
  stores: SecurityStoreAudit[]
  accountAudit?: SecurityAccountAudit
}

export interface VaultStatusRequest {
  accountId?: string
  platformId?: 'meta-muse' | 'grok' | 'hark' | 'dot' | 'hermes' | 'antigravity' | 'heymomo'
}
