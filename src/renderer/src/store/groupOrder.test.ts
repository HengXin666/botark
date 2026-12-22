import { expect, it } from 'vitest'
import { useBotStore } from './botStore'

const groups = [
  { id: 'g1', name: 'One' },
  { id: 'g2', name: 'Two' },
  { id: 'g3', name: 'Three' }
]

it('moves a section and keeps the store untouched when it does not move', () => {
  useBotStore.setState({ groups })
  let notified = 0
  const stop = useBotStore.subscribe(() => (notified += 1))

  useBotStore.getState().moveGroup('g1', 0)
  useBotStore.getState().moveGroup('missing', 1)
  expect(notified).toBe(0)
  expect(useBotStore.getState().groups).toBe(groups)

  useBotStore.getState().moveGroup('g3', 0)
  expect(useBotStore.getState().groups.map((group) => group.id)).toEqual(['g3', 'g1', 'g2'])
  expect(useBotStore.getState().groups[1]).toBe(groups[0])
  expect(notified).toBe(1)
  stop()
})

it('nests sections, refuses cycles, and a deleted parent hands children and bots to its own parent', () => {
  const tree = [
    { id: 'top', name: 'Top' },
    { id: 'mid', name: 'Mid', parentId: 'top' },
    { id: 'leaf', name: 'Leaf', parentId: 'mid' },
    { id: 'other', name: 'Other' }
  ]
  const bots = [{ id: 'b1', groupId: 'mid' }] as unknown as ReturnType<typeof useBotStore.getState>['bots']
  useBotStore.setState({ groups: tree, bots })
  const store = useBotStore.getState()

  store.setGroupParent('top', 'leaf')
  expect(useBotStore.getState().groups).toBe(tree)

  store.setGroupParent('other', 'top')
  expect(useBotStore.getState().groups.find((g) => g.id === 'other')!.parentId).toBe('top')

  useBotStore.getState().removeGroup('mid')
  const after = useBotStore.getState()
  expect(after.groups.find((g) => g.id === 'leaf')!.parentId).toBe('top')
  expect(after.bots[0]!.groupId).toBe('top')
})
