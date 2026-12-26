import { describe, expect, it } from 'vitest'
import { autoApproveDecision } from './autoApprove'

describe('autoApproveDecision', () => {
  it('prefers allow_always', () => {
    expect(autoApproveDecision(['allow_once', 'allow_always', 'deny'])).toBe('allow_always')
    expect(autoApproveDecision(undefined)).toBe('allow_always')
  })
  it('falls back to allow_once', () => {
    expect(autoApproveDecision(['allow_once', 'deny'])).toBe('allow_once')
  })
  it('returns null when nothing can be allowed', () => {
    expect(autoApproveDecision(['deny'])).toBeNull()
  })
})
