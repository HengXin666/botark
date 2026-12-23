import { describe, expect, it } from 'vitest'
import {
  moveAmongSiblings,
  normalizeParents,
  placeBeside,
  removeAndReparent,
  setParent,
  treeRows,
  wouldCycle
} from './groupTree'

const tree = [
  { id: 'a', name: 'A' },
  { id: 'a1', name: 'A1', parentId: 'a' },
  { id: 'a1x', name: 'A1x', parentId: 'a1' },
  { id: 'b', name: 'B' },
  { id: 'a2', name: 'A2', parentId: 'a' }
]

describe('group tree', () => {
  it('renders depth-first with sibling order taken from the array', () => {
    expect(treeRows(tree).map((row) => [row.group.id, row.depth])).toEqual([
      ['a', 0],
      ['a1', 1],
      ['a1x', 2],
      ['a2', 1],
      ['b', 0]
    ])
  })

  it('refuses a parent that would put a group under itself', () => {
    expect(wouldCycle(tree, 'a', 'a1x')).toBe(true)
    expect(wouldCycle(tree, 'a', 'a')).toBe(true)
    expect(wouldCycle(tree, 'b', 'a1x')).toBe(false)
    expect(setParent(tree, 'a', 'a1x')).toBe(tree)
  })

  it('reparents to the end of the new sibling list and back to top level', () => {
    const nested = setParent(tree, 'b', 'a')
    expect(nested.find((g) => g.id === 'b')!.parentId).toBe('a')
    expect(treeRows(nested).map((row) => row.group.id)).toEqual(['a', 'a1', 'a1x', 'a2', 'b'])
    const top = setParent(nested, 'a1', null)
    expect('parentId' in top.find((g) => g.id === 'a1')!).toBe(false)
    expect(treeRows(top).filter((row) => row.depth === 0).map((row) => row.group.id)).toEqual(['a', 'a1'])
  })

  it('deleting a parent moves its children to its own parent in place', () => {
    const next = removeAndReparent(tree, 'a1')
    expect(next.find((g) => g.id === 'a1x')!.parentId).toBe('a')
    expect(treeRows(next).map((row) => row.group.id)).toEqual(['a', 'a1x', 'a2', 'b'])
    const top = removeAndReparent(tree, 'a')
    expect(top.filter((g) => !g.parentId).map((g) => g.id)).toEqual(['a1', 'b', 'a2'])
  })

  it('cuts cycles and dangling parents deterministically', () => {
    const broken = [
      { id: 'x', parentId: 'y' },
      { id: 'y', parentId: 'x' },
      { id: 'z', parentId: 'gone' },
      { id: 's', parentId: 's' }
    ]
    const clean = normalizeParents(broken)
    expect(clean.map((g) => g.parentId ?? null)).toEqual([null, 'x', null, null])
    expect(normalizeParents(clean)).toBe(clean)
    expect(treeRows(broken).map((row) => row.group.id)).toEqual(['x', 'y', 'z', 's'])
  })

  it('moves among siblings only and drops beside another row', () => {
    const up = moveAmongSiblings(tree, 'a2', -1)
    expect(treeRows(up).map((row) => row.group.id)).toEqual(['a', 'a2', 'a1', 'a1x', 'b'])
    expect(moveAmongSiblings(tree, 'a1', -1)).toBe(tree)
    const beside = placeBeside(tree, 'b', 'a1')
    expect(beside.find((g) => g.id === 'b')!.parentId).toBe('a')
    expect(treeRows(beside).map((row) => row.group.id)).toEqual(['a', 'b', 'a1', 'a1x', 'a2'])
    expect(placeBeside(tree, 'a', 'a1x')).toBe(tree)
  })

  it('stops a move that would make the tree deeper than three levels (HX-AIOA #906)', () => {
    const deep = setParent(tree, 'b', 'a1x')
    expect(deep).toBe(tree) // a1x is already level 3, a child would be level 4
    expect(setParent(tree, 'b', 'a1')).not.toBe(tree) // level 2 is fine
  })
})
