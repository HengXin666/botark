import { expect, it } from 'vitest'
import { quotaFreshness } from './quotaFetchStatus'

it('shows the capture time in the zh-CN short date format', () => {
  const capturedAt = Date.UTC(2026, 11, 20, 7, 5)
  const expected = new Date(capturedAt).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
  const { lines, stale } = quotaFreshness(capturedAt, undefined, capturedAt + 5 * 60_000)
  expect(stale).toBe(false)
  expect(lines[0]).toContain('数据时间 ' + expected + ' (')
})
