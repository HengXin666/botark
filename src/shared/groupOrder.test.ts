import { describe, expect, it } from 'vitest'
import { moveById, orderLike } from './groupOrder'

const g = (...ids: string[]) => ids.map((id) => ({ id, name: id.toUpperCase() }))
const ids = (items: Array<{ id: string }>) => items.map((item) => item.id)

describe('moveById', () => {
  it('moves an item up and down', () => {
    expect(ids(moveById(g('a', 'b', 'c'), 'c', 0))).toEqual(['c', 'a', 'b'])
    expect(ids(moveById(g('a', 'b', 'c'), 'a', 1))).toEqual(['b', 'a', 'c'])
    expect(ids(moveById(g('a', 'b', 'c'), 'a', 2))).toEqual(['b', 'c', 'a'])
  })

  it('clamps the target index', () => {
    expect(ids(moveById(g('a', 'b', 'c'), 'b', 99))).toEqual(['a', 'c', 'b'])
    expect(ids(moveById(g('a', 'b', 'c'), 'b', -3))).toEqual(['b', 'a', 'c'])
  })

  it('returns the same array when nothing moves', () => {
    const items = g('a', 'b')
    expect(moveById(items, 'a', 0)).toBe(items)
    expect(moveById(items, 'b', 5)).toBe(items)
    expect(moveById(items, 'missing', 0)).toBe(items)
  })
})

describe('orderLike', () => {
  it('takes the order the patch carries', () => {
    expect(ids(orderLike(g('a', 'b', 'c'), g('c', 'a', 'b')))).toEqual(['c', 'a', 'b'])
  })

  it('keeps receiver-only items in their slot', () => {
    expect(ids(orderLike(g('a', 'local', 'b', 'c'), g('c', 'b', 'a')))).toEqual(['c', 'local', 'b', 'a'])
  })

  it('ignores ids the receiver does not have and malformed rows', () => {
    expect(ids(orderLike(g('a', 'b'), [{ id: 'z' }, { id: 7 }, {}, { id: ' b ' }, { id: 'a' }]))).toEqual(['b', 'a'])
  })

  it('returns the same array when the order already matches', () => {
    const items = g('a', 'b', 'c')
    expect(orderLike(items, g('a', 'b', 'c'))).toBe(items)
    expect(orderLike(items, [])).toBe(items)
  })

  it('honours the numeric order HX-AIOA sends over the array position', () => {
    const items = g('a', 'b', 'c')
    const patch = [
      { id: 'a', order: 2 },
      { id: 'b', order: 0 },
      { id: 'c', order: 1 }
    ]
    expect(ids(orderLike(items, patch))).toEqual(['b', 'c', 'a'])
  })
})
