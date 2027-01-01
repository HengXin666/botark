/**
 * 会话来源 (session origin): 记下哪些会话是由 Agent 经本地/远程 REST API
 * (含 hxoad 云端插件) 驱动的, 而不是用户在界面里打字发起的。
 *
 * 主进程在 REST 建项目 / 发消息时记一笔并落盘 (userData/session-origins.json),
 * 渲染进程据此在 Bot 列表、项目页和聊天头上加一个小标记。用户之后在界面里
 * 也发过消息时, 条目保留 API 标记, 另记 lastUiAt, 界面显示「两者都有」。
 */

export const SESSION_ORIGIN_CHANNELS = {
  list: 'bothub:session-origins:list',
  markUi: 'bothub:session-origins:mark-ui',
  changed: 'bothub:session-origins:changed'
} as const

/** 经 API 建出的会话 (POST /accounts/{id}/projects) 或经 API 发过消息的会话 */
export type SessionOriginVia = 'project' | 'message'

export interface SessionOrigin {
  accountId: string
  sessionId: string
  origin: 'api'
  /** 第一次被 API 触达的方式: 建项目 / 发消息 */
  via: SessionOriginVia
  /** 驱动它的 API 密钥 id (最近一次) */
  keyId: string
  /** 密钥名称 (最近一次), 用来在提示里显示是哪个 Agent */
  keyName: string
  firstApiAt: number
  lastApiAt: number
  /** 用户在界面里也发过消息的最近时间; 没有则为 0 */
  lastUiAt: number
}

export interface SessionOriginsBridge {
  list(): Promise<SessionOrigin[]>
  markUi(accountId: string, sessionId: string): Promise<void>
  onChanged(listener: (origins: SessionOrigin[]) => void): () => void
}

export function sessionOriginKey(accountId: string, sessionId: string): string {
  return accountId + '::' + sessionId
}

/** 内置令牌的 keyId 换成易读的名字; 托管密钥用它自己的名字 */
export function sessionOriginKeyLabel(origin: Pick<SessionOrigin, 'keyId' | 'keyName'>): string {
  if (origin.keyId === 'desktop-local-token') return '本机令牌'
  if (origin.keyId === 'env-bootstrap') return '环境变量令牌'
  return origin.keyName.trim() || origin.keyId
}

/** 用户在界面里也发过消息 (在最早一次 API 触达之后或之前都算) */
export function sessionOriginMixed(origin: Pick<SessionOrigin, 'lastUiAt'>): boolean {
  return origin.lastUiAt > 0
}

/** 标记的悬停提示 */
export function sessionOriginTooltip(origin: SessionOrigin): string {
  const base = `由 Agent 经 API 驱动（${sessionOriginKeyLabel(origin)}）`
  return sessionOriginMixed(origin) ? base + '，你也在界面里发过消息' : base
}

export function isSessionOrigin(raw: unknown): raw is SessionOrigin {
  const value = raw as Partial<SessionOrigin> | null
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof value.accountId === 'string' &&
      value.accountId &&
      typeof value.sessionId === 'string' &&
      value.sessionId &&
      value.origin === 'api' &&
      (value.via === 'project' || value.via === 'message') &&
      typeof value.keyId === 'string' &&
      typeof value.keyName === 'string' &&
      typeof value.firstApiAt === 'number' &&
      typeof value.lastApiAt === 'number' &&
      typeof value.lastUiAt === 'number'
  )
}

/** 列表 → 以 `账号::会话` 为键的索引 */
export function indexSessionOrigins(origins: readonly SessionOrigin[]): Record<string, SessionOrigin> {
  const out: Record<string, SessionOrigin> = {}
  for (const origin of origins) {
    if (isSessionOrigin(origin)) out[sessionOriginKey(origin.accountId, origin.sessionId)] = origin
  }
  return out
}
