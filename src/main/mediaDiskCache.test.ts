import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { dir } = vi.hoisted(() => ({
  dir: '/tmp/botark-media-cache-test-' + process.pid
}))
vi.mock('electron', () => ({ app: { getPath: () => dir } }))

import { clearMediaDiskCache, getOrLoadCachedMedia } from './mediaDiskCache'

beforeEach(async () => {
  await clearMediaDiskCache()
})

afterAll(async () => {
  await clearMediaDiskCache()
})

describe('media disk cache', () => {
  it('serves the same object from disk without calling the loader again', async () => {
    const loader = vi.fn().mockResolvedValue({
      dataBase64: Buffer.from('image-bytes').toString('base64'),
      mimeType: 'image/png',
      filename: 'panda.png'
    })
    const first = await getOrLoadCachedMedia('test', 'account|file|panda.png', loader)
    const second = await getOrLoadCachedMedia('test', 'account|file|panda.png', loader)
    expect(loader).toHaveBeenCalledTimes(1)
    expect(first.dataBase64).toBe(second.dataBase64)
    expect(second.mimeType).toBe('image/png')
    expect(second.filename).toBe('panda.png')
  })

  it('deduplicates concurrent misses', async () => {
    let resolveLoader: (value: { dataBase64: string; mimeType: string; filename: string }) => void = () => undefined
    const loader = vi.fn(
      () => new Promise<{ dataBase64: string; mimeType: string; filename: string }>((resolve) => {
        resolveLoader = resolve
      })
    )
    const first = getOrLoadCachedMedia('test', 'same-key', loader)
    const second = getOrLoadCachedMedia('test', 'same-key', loader)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(loader).toHaveBeenCalledTimes(1)
    resolveLoader({ dataBase64: 'eA==', mimeType: 'image/png', filename: 'x.png' })
    await Promise.all([first, second])
    expect(loader).toHaveBeenCalledTimes(1)
  })
})
