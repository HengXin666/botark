import { describe, expect, it } from 'vitest'
import { isBlockedProxyHost } from './proxyBlocklist'

describe('isBlockedProxyHost', () => {
  it('blocks 良心云 domains and exact endpoints', () => {
    expect(isBlockedProxyHost('aws-link1.lxyun.xyz')).toBe(true)
    expect(isBlockedProxyHost('cfyes.7770006.xyz')).toBe(true)
    expect(isBlockedProxyHost('62.164.143.252')).toBe(true)
  })

  it('does not block lookalikes or normal providers', () => {
    expect(isBlockedProxyHost('notlxyun.xyz')).toBe(false)
    expect(isBlockedProxyHost('lxyun.xyz.example.com')).toBe(false)
    expect(isBlockedProxyHost('bringyour.com')).toBe(false)
    expect(isBlockedProxyHost('')).toBe(false)
  })
})
