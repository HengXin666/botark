/** Hosts we must never use for BotArk egress. */
const BLOCKED_HOST_SUFFIXES = ['lxyun.xyz', '7770006.xyz', '7770008.xyz', '777078.xyz'] as const
const BLOCKED_HOSTS = new Set(['203.10.97.121', '62.164.143.251', '62.164.143.252'])

/** 良心云 / lxyun endpoints have a strict concurrent-connection cap. */
export function isBlockedProxyHost(host: string | null | undefined): boolean {
  const value = (host ?? '').trim().toLowerCase().replace(/\.$/, '')
  if (!value) return false
  if (BLOCKED_HOSTS.has(value)) return true
  return BLOCKED_HOST_SUFFIXES.some((suffix) => value === suffix || value.endsWith('.' + suffix))
}
