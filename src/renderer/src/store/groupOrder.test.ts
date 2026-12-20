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
