import { expect, it } from 'vitest'
import type { BotAccount } from '@/types'
import { useBotStore } from './botStore'

const account = { id: 'acc', platformId: 'hark', displayName: 'Hark', handle: 'h', status: 'online' } as BotAccount

it('keeps the accounts map when a status poll repeats the same status', () => {
  useBotStore.setState({ accounts: { acc: account } })
  const before = useBotStore.getState().accounts
  useBotStore.getState().setAccountStatus('acc', 'online')
  expect(useBotStore.getState().accounts).toBe(before)

  useBotStore.getState().setAccountStatus('acc', 'busy')
  expect(useBotStore.getState().accounts).not.toBe(before)
  expect(useBotStore.getState().accounts.acc?.status).toBe('busy')
})
