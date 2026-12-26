import type { ApprovalDecision } from '../adapters/types'

export const AUTO_APPROVE_KEY = 'wocuwu-auto-approve-v1'

export function isAutoApproveEnabled(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(AUTO_APPROVE_KEY) === '1'
  } catch {
    return false
  }
}

export function setAutoApproveEnabled(on: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(AUTO_APPROVE_KEY, on ? '1' : '0')
  } catch {
    // storage unavailable: switch simply does not persist
  }
}

/** Prefer "always allow"; fall back to allow-once when always is not offered. */
export function autoApproveDecision(options?: ApprovalDecision[]): ApprovalDecision | null {
  const opts = options?.length ? options : (['allow_once', 'allow_always', 'deny'] as ApprovalDecision[])
  if (opts.includes('allow_always')) return 'allow_always'
  if (opts.includes('allow_once')) return 'allow_once'
  return null
}
