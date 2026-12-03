import { describe, expect, it } from 'vitest'
import { composerDraftKey } from './composerDrafts'

describe('composerDraftKey', () => {
  it('keeps drafts separate per bot session', () => {
    expect(
      composerDraftKey({ id: 'bot-1', activeSessionId: 'project-a', activeSessionKind: 'project' })
    ).toBe('bot:bot-1:session:project-a')
    expect(
      composerDraftKey({ id: 'bot-1', activeSessionId: 'project-b', activeSessionKind: 'project' })
    ).toBe('bot:bot-1:session:project-b')
  })

  it('uses a default key before a session is selected', () => {
    expect(composerDraftKey({ id: 'bot-2' })).toBe('bot:bot-2:default')
  })
})
