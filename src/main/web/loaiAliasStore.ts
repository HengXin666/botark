// Loai 新会话由第一条消息才建出来, REST 先发 `loai_new_*` 占位别名, 发送后映射到真实会话。
// 映射原先只在进程内, BotArk 重启 (升级) 后丢失: 用别名取不到历史, /projects 也不再列出别名,
// 下游 HX-AIOA 的回合卡卡死 (HX-AIOA#2403)。这里把 别名 → 真实会话 落到数据目录, 重启后恢复。
import { join } from 'node:path'
import { readJsonFile, writeJsonAtomic } from '../jsonFile'

export const LOAI_ALIAS_PREFIX = 'loai_new_'
/** 最多记这么多个别名, 超出丢最久没动的 */
export const LOAI_ALIAS_MAX = 1000
/** 这么久没动的别名丢掉 (下游早不再用它) */
export const LOAI_ALIAS_TTL_MS = 30 * 24 * 60 * 60_000

export type LoaiAlias = {
  alias: string
  accountId: string
  /** 真实会话 id; 第一条消息还没建出会话时为 null */
  sessionId: string | null
  createdAt: number
  updatedAt: number
}

type AliasFile = { version: 1; aliases: LoaiAlias[] }

const STORE_VERSION = 1

function validFile(raw: unknown): raw is AliasFile {
  const value = raw as Partial<AliasFile> | null
  return Boolean(value && value.version === STORE_VERSION && Array.isArray(value.aliases))
}

function validEntry(raw: unknown): raw is LoaiAlias {
  const value = raw as Partial<LoaiAlias> | null
  return Boolean(
    value &&
      typeof value.alias === 'string' &&
      value.alias.startsWith(LOAI_ALIAS_PREFIX) &&
      typeof value.accountId === 'string' &&
      value.accountId &&
      (value.sessionId === null || typeof value.sessionId === 'string') &&
      typeof value.updatedAt === 'number'
  )
}

export function isLoaiAlias(id: string | null | undefined): id is string {
  return typeof id === 'string' && id.startsWith(LOAI_ALIAS_PREFIX)
}

/** 别名映射; 不给 dataDir 时只在内存 (测试 / 没有数据目录) */
export class LoaiAliasStore {
  private readonly filePath: string | null
  private readonly now: () => number
  private readonly aliases = new Map<string, LoaiAlias>()

  constructor(dataDir?: string | null, options: { now?: () => number } = {}) {
    this.filePath = dataDir ? join(dataDir, 'loai-aliases.json') : null
    this.now = options.now ?? Date.now
    if (!this.filePath) return
    let file: AliasFile
    try {
      file = readJsonFile<AliasFile>(this.filePath, { version: STORE_VERSION, aliases: [] }, validFile)
    } catch (error) {
      console.error('[rest] loai alias store unreadable', error instanceof Error ? error.message : error)
      file = { version: STORE_VERSION, aliases: [] }
    }
    const cutoff = this.now() - LOAI_ALIAS_TTL_MS
    for (const entry of file.aliases) {
      if (!validEntry(entry) || entry.updatedAt < cutoff) continue
      this.aliases.set(entry.alias, {
        alias: entry.alias,
        accountId: entry.accountId,
        sessionId: entry.sessionId || null,
        createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : entry.updatedAt,
        updatedAt: entry.updatedAt
      })
    }
  }

  /** 发出占位别名 (还没有真实会话) */
  remember(accountId: string, alias: string): void {
    if (!isLoaiAlias(alias) || !accountId) return
    if (this.aliases.has(alias)) return
    const at = this.now()
    this.aliases.set(alias, { alias, accountId, sessionId: null, createdAt: at, updatedAt: at })
    this.save()
  }

  /** 别名已建出真实会话 */
  map(accountId: string, alias: string, sessionId: string): void {
    if (!isLoaiAlias(alias) || !accountId || !sessionId || isLoaiAlias(sessionId)) return
    const prev = this.aliases.get(alias)
    if (prev && prev.sessionId === sessionId && prev.accountId === accountId) return
    const at = this.now()
    this.aliases.delete(alias)
    this.aliases.set(alias, { alias, accountId, sessionId, createdAt: prev?.createdAt ?? at, updatedAt: at })
    this.save()
  }

  /** 别名对应的真实会话; 未知或还没建出时为 null */
  resolve(alias: string): string | null {
    return this.aliases.get(alias)?.sessionId ?? null
  }

  get(alias: string): LoaiAlias | null {
    return this.aliases.get(alias) ?? null
  }

  /** 这个账号下记得的别名 */
  list(accountId: string): LoaiAlias[] {
    return [...this.aliases.values()].filter((entry) => entry.accountId === accountId)
  }

  private save(): void {
    while (this.aliases.size > LOAI_ALIAS_MAX) {
      let oldest: LoaiAlias | null = null
      for (const entry of this.aliases.values()) if (!oldest || entry.updatedAt < oldest.updatedAt) oldest = entry
      if (!oldest) break
      this.aliases.delete(oldest.alias)
    }
    if (!this.filePath) return
    try {
      writeJsonAtomic(this.filePath, { version: STORE_VERSION, aliases: [...this.aliases.values()] })
    } catch (error) {
      console.error('[rest] loai alias store write failed', error instanceof Error ? error.message : error)
    }
  }
}
