import { beforeEach, describe, expect, it, vi } from 'vitest'

const { fetch } = vi.hoisted(() => ({ fetch: vi.fn() }))

vi.mock('electron', () => ({ session: { fromPartition: () => ({ fetch }) } }))
vi.mock('../webContentsViewManager', () => ({ partitionForAccount: (id: string) => id }))
vi.mock('../proxy/accountProxy', () => ({ applyProxyToPartition: vi.fn() }))
vi.mock('../mediaDiskCache', () => ({
  getOrLoadCachedMedia: (_namespace: string, _key: string, loader: () => Promise<unknown>) => loader()
}))

import { artifactCacheKey, downloadHarkArtifact, extractPresignedUrl } from './harkClient'

beforeEach(() => {
  fetch.mockReset()
  fetch.mockResolvedValue(
    new Response('# Test document', { headers: { 'Content-Type': 'text/markdown' } })
  )
})

describe('Hark artifact downloads', () => {
  it.each([
    ['url', '/api/files/file-id'],
    ['fileId', '/api/files/file-id']
  ])('resolves a relative API path supplied as %s against the Hark origin', async (kind, path) => {
    const result = await downloadHarkArtifact('account', { [kind]: path, name: 'test.md' })
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledWith('https://app.hark.com/api/files/file-id')
    expect(fetch.mock.calls[0]?.[0]).not.toContain('/api/api/')
    expect(result.text).toBe('# Test document')
  })

  it('preserves an absolute artifact URL', async () => {
    await downloadHarkArtifact('account', { url: 'https://app.hark.com/api/files/file-id?download=1' })
    expect(fetch).toHaveBeenCalledWith('https://app.hark.com/api/files/file-id?download=1')
  })
})

describe('artifact cache key', () => {
  it('gives each artifact of one conversation its own entry (Hark: /api/files/<conversation>/artifact?key=<object>)', () => {
    const conv = 'https://app.hark.com/api/files/c7c7d0a1-f415-42a9-89de-e25632d25b0b/artifact'
    const keys = ['nas3-dsm.jpg', 'nas3-fnos.jpg', 'nas3-unraid.jpg', 'nas3-compare.png'].map((n) =>
      artifactCacheKey('acc', { url: `${conv}?key=${encodeURIComponent(`sessions/c7c7d0a1/${n}`)}` })
    )
    expect(new Set(keys).size).toBe(4)
  })

  it('keeps the query that names the file, so two Hark download links never share a cache entry', () => {
    const a = artifactCacheKey('acc', { url: 'https://app.hark.com/api/files/download?key=users%2Fu1%2Fnas3-dsm.jpg' })
    const b = artifactCacheKey('acc', { url: 'https://app.hark.com/api/files/download?key=users%2Fu1%2Fnas3-fnos.jpg' })
    expect(a).not.toBe(b)
  })

  it('drops only signing parameters, so a rotated signed link still hits the cache', () => {
    const one = artifactCacheKey('acc', { url: 'https://b.s3.us-east-1.amazonaws.com/u1/a.png?X-Amz-Signature=1&X-Amz-Date=2&v=3' })
    const two = artifactCacheKey('acc', { url: 'https://b.s3.us-east-1.amazonaws.com/u1/a.png?v=3&X-Amz-Signature=9&X-Amz-Date=8' })
    expect(one).toBe(two)
    expect(one).toContain('v=3')
  })

  it('treats internal references by their key', () => {
    expect(artifactCacheKey('acc', { fileId: 'harkatt://users/u1/a.png' })).toBe(artifactCacheKey('acc', { fileId: 'users/u1/a.png' }))
  })
})

describe('presign answer', () => {
  it('takes the URL for the asked key, a lone URL, or nothing; never another key\'s URL', () => {
    expect(extractPresignedUrl({ urls: { 'k/a.png': 'https://s3/a', 'k/b.png': 'https://s3/b' } }, 'k/b.png')).toBe('https://s3/b')
    expect(extractPresignedUrl({ urls: { 'k/other.png': 'https://s3/o' } }, 'k/a.png')).toBe('https://s3/o')
    expect(extractPresignedUrl({ urls: { 'k/x.png': 'https://s3/x', 'k/y.png': 'https://s3/y' } }, 'k/a.png')).toBe('')
  })
})
