import { describe, expect, it } from 'vitest'
import { accountEntries, diffAccountEntries, parseAccountOp, parseAccountOpInput } from './accountOps'

const workspace = {
  bots: [
    { platformId: 'hark', name: 'Alice', activeAccountId: 'a1', accountIds: ['a1'] },
    { platformId: 'grok', name: 'Writer', activeAccountId: 'g1', accountIds: ['g1'], selectedAgentId: 'w' },
    { platformId: 'grok', name: 'Coder', activeAccountId: 'g1', accountIds: ['g1'], selectedAgentId: 'c' },
    { platformId: 'hark', name: 'No handle', activeAccountId: 'missing', accountIds: ['missing'] }
  ],
  accounts: { a1: { handle: 'Alice@X.io' }, g1: { handle: 'grok@x.io' } }
}

describe('accountEntries', () => {
  it('keys bots by platform and handle, grok bots by agent too', () => {
    expect([...accountEntries(workspace).keys()]).toEqual(['hark:alice@x.io', 'grok:grok@x.io#w', 'grok:grok@x.io#c'])
  })
})

describe('diffAccountEntries', () => {
  it('emits delete, add and rename for the changed accounts only', () => {
    const before = accountEntries(workspace)
    const after = accountEntries({
      ...workspace,
      bots: [
        { ...workspace.bots[0]!, name: 'Alice Renamed' },
        workspace.bots[1]!,
        { platformId: 'hark', name: 'Bob', activeAccountId: 'b1', accountIds: ['b1'] }
      ],
      accounts: { ...workspace.accounts, b1: { handle: 'bob@x.io' } }
    })
    expect(diffAccountEntries(before, after).map((op) => [op.op, op.account, op.name])).toEqual([
      ['delete', 'grok:grok@x.io#c', 'Coder'],
      ['rename', 'hark:alice@x.io', 'Alice Renamed'],
      ['add', 'hark:bob@x.io', 'Bob']
    ])
  })
})

describe('parsers', () => {
  it('rejects unknown ops and ops without identity', () => {
    expect(parseAccountOpInput({ op: 'login', account: 'a', platformId: 'p', handle: 'h', name: 'n' })).toBeNull()
    expect(parseAccountOpInput({ op: 'add', account: 'a', platformId: 'p', handle: '', name: 'n' })).toBeNull()
    expect(parseAccountOpInput({ op: 'delete', account: 'A', platformId: 'p', handle: 'h' })).toMatchObject({ account: 'a', name: '' })
    expect(parseAccountOp({ op: 'add', account: 'a', platformId: 'p', handle: 'h', name: 'n', id: 'x', origin: 'o', seq: 0, ts: 1 })).toBeNull()
  })
})
