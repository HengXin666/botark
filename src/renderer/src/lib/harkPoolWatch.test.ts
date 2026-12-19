import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useBotStore } from '@/store/botStore'
import { newHarkPoolEmails, poolEmailsFromExport, tickHarkPoolWatch } from './harkPoolWatch'

const syncMock = vi.hoisted(() => vi.fn())
vi.mock('./harkPoolSync', () => ({ syncHarkPool: syncMock }))

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response
}

function memoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, String(value)),
    removeItem: (key) => void data.delete(key),
    clear: () => data.clear(),
    key: (index) => [...data.keys()][index] ?? null,
    get length() {
      return data.size
    }
  } as Storage
}

describe('harkPoolWatch', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage())
    syncMock.mockReset()
    syncMock.mockResolvedValue({ added: 1, failed: 0 })
    useBotStore.setState({ accounts: {} })
  })

  it('records the first pool snapshot as baseline and imports only later arrivals', async () => {
    let emails = ['old@example.com']
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ accounts: emails.map((email) => ({ email })) })))
    await tickHarkPoolWatch()
    expect(syncMock).not.toHaveBeenCalled()

    emails = ['old@example.com', 'new@example.com']
    const result = await tickHarkPoolWatch()
    expect(result).toMatchObject({ newEmails: ['new@example.com'], added: 1, failed: 0 })
    expect(syncMock).toHaveBeenCalledWith(undefined, { emails: ['new@example.com'] })

    await tickHarkPoolWatch()
    expect(syncMock).toHaveBeenCalledTimes(1)
  })

  it('normalises emails and drops duplicates', () => {
    expect(
      poolEmailsFromExport({
        accounts: [{ email: ' A@Example.com ' }, { email: 'a@example.com' }, { email: 3 }, null]
      })
    ).toEqual(['a@example.com'])
    expect(newHarkPoolEmails(['old@example.com', 'new@example.com'], ['OLD@example.com'])).toEqual(['new@example.com'])
  })

  it('does not re-import an email that is already a local Hark account', async () => {
    vi.stubGlobal('localStorage', memoryStorage())
    localStorage.setItem('botark:hark-pool-seen-v1', JSON.stringify(['old@example.com']))
    useBotStore.setState({
      accounts: {
        acc_x: { id: 'acc_x', platformId: 'hark', displayName: 'new@example.com', handle: 'new@example.com', status: 'online' }
      }
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ accounts: [{ email: 'old@example.com' }, { email: 'new@example.com' }] }))
    )
    await tickHarkPoolWatch()
    expect(syncMock).not.toHaveBeenCalled()
  })
})
