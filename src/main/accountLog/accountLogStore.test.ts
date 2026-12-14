import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AccountLog } from './accountLogStore'

const dirs: string[] = []
function freshDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'botark-oplog-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const alice = { account: 'hark:alice@x.io', platformId: 'hark', handle: 'alice@x.io', name: 'Alice' }
const bob = { account: 'hark:bob@x.io', platformId: 'hark', handle: 'bob@x.io', name: 'Bob' }

describe('AccountLog', () => {
  it('records add, rename and delete with gap-free seqs and drops no-ops', () => {
    const log = new AccountLog(freshDir(), () => 1000)
    const ops = log.record([
      { op: 'add', ...alice },
      { op: 'add', ...alice },
      { op: 'rename', ...alice, name: 'Alice 2' },
      { op: 'rename', ...alice, name: 'Alice 2' },
      { op: 'delete', ...bob },
      { op: 'delete', ...alice, name: 'Alice 2' }
    ])
    expect(ops.map((op) => [op.op, op.seq, op.name])).toEqual([
      ['add', 1, 'Alice'],
      ['rename', 2, 'Alice 2'],
      ['delete', 3, 'Alice 2']
    ])
    expect(ops.every((op) => op.origin === log.nodeId && op.ts === 1000)).toBe(true)
    expect(log.entries()).toEqual([])
  })

  it('persists every op and survives a torn last line', () => {
    const dir = freshDir()
    const first = new AccountLog(dir)
    first.record([{ op: 'add', ...alice }, { op: 'add', ...bob }])
    appendFileSync(join(dir, 'account-ops.jsonl'), '{"op":"rename","acc')

    const second = new AccountLog(dir)
    expect(second.nodeId).toBe(first.nodeId)
    expect(second.head()).toBe(2)
    second.record([{ op: 'rename', ...bob, name: 'Bobby' }])

    const third = new AccountLog(dir)
    expect(third.head()).toBe(3)
    expect(third.entries().find((entry) => entry.handle === 'bob@x.io')?.name).toBe('Bobby')
    const lines = readFileSync(join(dir, 'account-ops.jsonl'), 'utf8').split('\n').filter(Boolean)
    expect(lines).toHaveLength(4)
  })

  it('seeds adds for never-seen accounts only, so stale workspaces cannot undo a rename or delete', () => {
    const log = new AccountLog(freshDir())
    const carol = { account: 'hark:carol@x.io', platformId: 'hark', handle: 'carol@x.io', name: 'Carol' }
    log.record([{ op: 'add', ...alice }, { op: 'rename', ...alice, name: 'Alice New' }, { op: 'add', ...carol }])
    log.record([{ op: 'delete', ...carol }])
    const seeded = log.seed([{ ...alice, name: 'Alice Old' }, bob, carol])
    expect(seeded.map((op) => [op.op, op.account])).toEqual([['add', bob.account]])
    expect(log.entries().find((entry) => entry.account === alice.account)?.name).toBe('Alice New')
    expect(log.deleted()).toEqual([carol.account])
    expect(log.record([{ op: 'add', ...carol }]).map((op) => op.op)).toEqual(['add'])
  })

  it('ingests foreign ops once, keeping their id and origin', () => {
    const source = new AccountLog(freshDir())
    const target = new AccountLog(freshDir())
    target.record([{ op: 'add', ...bob }])
    const ops = source.record([{ op: 'add', ...alice }, { op: 'rename', ...alice, name: 'A' }])
    const first = target.ingest(ops)
    const again = target.ingest([...ops, ...ops])
    expect(first.map((op) => [op.id, op.origin, op.seq])).toEqual([
      [ops[0]!.id, source.nodeId, 2],
      [ops[1]!.id, source.nodeId, 3]
    ])
    expect(again).toEqual([])
    expect(target.since(1).map((op) => op.id)).toEqual([ops[0]!.id, ops[1]!.id])
  })

  it('notifies listeners once per append batch', () => {
    const log = new AccountLog(freshDir())
    const batches: number[] = []
    log.onAppend((ops) => batches.push(ops.length))
    log.record([{ op: 'add', ...alice }, { op: 'add', ...bob }])
    log.record([{ op: 'add', ...alice }])
    expect(batches).toEqual([2])
  })
})
