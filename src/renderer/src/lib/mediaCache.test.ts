import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearMediaCache, fetchCachedPlatformMedia, mediaCacheKey, mediaCacheStats } from './mediaCache'
import type { ChatMediaPart } from '@/types'

const image: ChatMediaPart = {
  kind: 'image',
  path: 'harkatt://uploads/panda.png',
  name: 'panda.png',
  mimeType: 'image/png'
}

describe('chat media cache', () => {
  beforeEach(() => clearMediaCache())

  it('uses the stable object identity rather than a rotating signed query', () => {
    const first = mediaCacheKey('acc', {
      ...image,
      path: 'https://cdn.hark.com/files/panda.png?X-Amz-Signature=one'
    })
    const second = mediaCacheKey('acc', {
      ...image,
      path: 'https://cdn.hark.com/files/panda.png?X-Amz-Signature=two'
    })
    expect(first).toBe(second)
  })

  it('deduplicates a concurrent load and serves the second mount from cache', async () => {
    const loader = vi.fn().mockResolvedValue({
      dataBase64: 'aGVsbG8=',
      mimeType: 'image/png',
      filename: 'panda.png'
    })
    const [first, second] = await Promise.all([
      fetchCachedPlatformMedia('acc', image, loader),
      fetchCachedPlatformMedia('acc', image, loader)
    ])
    expect(loader).toHaveBeenCalledTimes(1)
    expect(first?.dataBase64).toBe('aGVsbG8=')
    expect(second?.dataBase64).toBe('aGVsbG8=')

    await fetchCachedPlatformMedia('acc', image, loader)
    expect(loader).toHaveBeenCalledTimes(1)
    expect(mediaCacheStats().entries).toBe(1)
  })

  it('does not cache inline data URLs or missing account ids', async () => {
    const inline: ChatMediaPart = { kind: 'image', path: 'data:image/png;base64,aGVsbG8=' }
    const loader = vi.fn().mockResolvedValue({ dataBase64: 'aGVsbG8=', mimeType: 'image/png' })
    await fetchCachedPlatformMedia('acc', inline, loader)
    await fetchCachedPlatformMedia('acc', inline, loader)
    expect(loader).toHaveBeenCalledTimes(2)
    await fetchCachedPlatformMedia(undefined, image, loader)
    expect(loader).toHaveBeenCalledTimes(3)
  })
})
