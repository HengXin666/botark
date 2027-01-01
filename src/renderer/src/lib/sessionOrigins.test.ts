import { beforeEach, describe, expect, it } from 'vitest'
import { sessionOriginKeyLabel, sessionOriginTooltip, type SessionOrigin } from '@shared/sessionOrigin'
import {
  botSessionOrigin,
  getSessionOriginsSnapshot,
  markSessionUiSent,
  resetSessionOrigins,
  sessionOriginFor,
  setSessionOrigins
} from './sessionOrigins'

function origin(partial: Partial<SessionOrigin> = {}): SessionOrigin {
  return {
    accountId: 'h1',
    sessionId: 'p1',
    origin: 'api',
    via: 'project',
    keyId: 'key_agent',
    keyName: 'hxoad 云端插件',
    firstApiAt: 1,
    lastApiAt: 2,
    lastUiAt: 0,
    ...partial
  }
}

describe('renderer session origins', () => {
  beforeEach(() => resetSessionOrigins())

  it('indexes origins by account and session and finds a bot by its active session', () => {
    setSessionOrigins([origin(), origin({ sessionId: 'p2', via: 'message' }), { bogus: true } as unknown as SessionOrigin])
    const index = getSessionOriginsSnapshot()
    expect(Object.keys(index)).toEqual(['h1::p1', 'h1::p2'])
    expect(sessionOriginFor(index, 'h1', 'p2')?.via).toBe('message')
    expect(sessionOriginFor(index, 'h1', undefined)).toBeNull()
    expect(botSessionOrigin(index, { activeAccountId: 'h1', activeSessionId: 'p1' })?.keyName).toBe('hxoad 云端插件')
    expect(botSessionOrigin(index, { activeAccountId: 'h1', activeSessionId: 'ui-only' })).toBeNull()
  })

  it('marks a UI send only on API-driven sessions and shows both in the tooltip', () => {
    setSessionOrigins([origin()])
    markSessionUiSent('h1', 'ui-only')
    expect(Object.keys(getSessionOriginsSnapshot())).toEqual(['h1::p1'])
    markSessionUiSent('h1', 'p1')
    const marked = getSessionOriginsSnapshot()['h1::p1']!
    expect(marked.lastUiAt).toBeGreaterThan(0)
    expect(sessionOriginTooltip(marked)).toBe('由 Agent 经 API 驱动（hxoad 云端插件），你也在界面里发过消息')
  })

  it('labels the built-in tokens readably', () => {
    expect(sessionOriginKeyLabel({ keyId: 'desktop-local-token', keyName: 'Desktop local token' })).toBe('本机令牌')
    expect(sessionOriginKeyLabel({ keyId: 'env-bootstrap', keyName: 'Environment bootstrap token' })).toBe('环境变量令牌')
    expect(sessionOriginKeyLabel({ keyId: 'key_x', keyName: '' })).toBe('key_x')
    expect(sessionOriginTooltip(origin())).toBe('由 Agent 经 API 驱动（hxoad 云端插件）')
  })
})
