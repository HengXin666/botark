import { app } from 'electron'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

export interface CachedMediaPayload {
  dataBase64: string
  mimeType: string
  filename: string
  text?: string
}

interface CacheMeta {
  mimeType: string
  filename: string
  text?: string
  size: number
  at: number
}

const MAX_CACHE_BYTES = 512 * 1024 * 1024
const PRUNE_INTERVAL_MS = 60_000
const inflight = new Map<string, Promise<CachedMediaPayload>>()
let lastPruneAt = 0

function cacheDir(): string {
  return path.join(app.getPath('userData'), 'media-cache', 'v1')
}

function cacheHash(namespace: string, key: string): string {
  return createHash('sha256').update(namespace + '\n' + key).digest('hex')
}

function paths(hash: string): { bin: string; meta: string } {
  return {
    bin: path.join(cacheDir(), hash + '.bin'),
    meta: path.join(cacheDir(), hash + '.json')
  }
}

async function readEntry(namespace: string, key: string): Promise<CachedMediaPayload | null> {
  const hash = cacheHash(namespace, key)
  const target = paths(hash)
  try {
    const meta = JSON.parse(await fs.readFile(target.meta, 'utf8')) as CacheMeta
    const bytes = await fs.readFile(target.bin)
    if (!bytes.length || !meta.mimeType) return null
    return {
      dataBase64: bytes.toString('base64'),
      mimeType: meta.mimeType,
      filename: meta.filename || 'artifact',
      ...(typeof meta.text === 'string' ? { text: meta.text } : {})
    }
  } catch {
    return null
  }
}

async function writeEntry(
  namespace: string,
  key: string,
  payload: CachedMediaPayload
): Promise<void> {
  const hash = cacheHash(namespace, key)
  const target = paths(hash)
  const bytes = Buffer.from(payload.dataBase64, 'base64')
  if (!bytes.length) return
  await fs.mkdir(cacheDir(), { recursive: true })
  const meta: CacheMeta = {
    mimeType: payload.mimeType,
    filename: payload.filename,
    ...(typeof payload.text === 'string' ? { text: payload.text } : {}),
    size: bytes.length,
    at: Date.now()
  }
  await fs.writeFile(target.bin, bytes)
  await fs.writeFile(target.meta, JSON.stringify(meta))
  await pruneCache()
}

/** Bound the on-disk cache so generated images cannot grow without limit. */
async function pruneCache(): Promise<void> {
  if (Date.now() - lastPruneAt < PRUNE_INTERVAL_MS) return
  lastPruneAt = Date.now()
  try {
    const dir = cacheDir()
    const names = await fs.readdir(dir)
    const metas = names.filter((name) => name.endsWith('.json'))
    const entries: Array<{ hash: string; size: number; at: number }> = []
    let total = 0
    for (const name of metas) {
      try {
        const meta = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8')) as CacheMeta
        const hash = name.slice(0, -5)
        entries.push({ hash, size: meta.size || 0, at: meta.at || 0 })
        total += meta.size || 0
      } catch {
        /* corrupt entry is ignored */
      }
    }
    if (total <= MAX_CACHE_BYTES) return
    entries.sort((left, right) => left.at - right.at)
    for (const entry of entries) {
      if (total <= MAX_CACHE_BYTES * 0.8) break
      await fs.unlink(paths(entry.hash).bin).catch(() => undefined)
      await fs.unlink(paths(entry.hash).meta).catch(() => undefined)
      total -= entry.size
    }
  } catch {
    /* cache maintenance must never break a download */
  }
}

/**
 * Read-through disk cache for platform media. Hark's artifact URLs are
 * short-lived signed links, so without this every page switch looked like a
 * brand-new image even though the underlying S3 object was identical.
 */
export async function getOrLoadCachedMedia(
  namespace: string,
  key: string,
  loader: () => Promise<CachedMediaPayload>
): Promise<CachedMediaPayload> {
  const hash = cacheHash(namespace, key)
  const cached = await readEntry(namespace, key)
  if (cached) return cached
  const pending = inflight.get(hash)
  if (pending) return pending
  const task = (async () => {
    const payload = await loader()
    // A full disk or a read-only profile must not turn a successful download
    // into a failed one; the cache is best-effort.
    await writeEntry(namespace, key, payload).catch(() => undefined)
    return payload
  })()
  inflight.set(hash, task)
  try {
    return await task
  } finally {
    if (inflight.get(hash) === task) inflight.delete(hash)
  }
}

export async function clearMediaDiskCache(): Promise<void> {
  try {
    await fs.rm(cacheDir(), { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}
