// 首条回复落定后继续盯同一回合: 每条 assistant 回复落定都回调一次, 回合结束 (下一条用户消息或静默) 再投一次 final
export type RawMessage = Record<string, unknown>

const PREFIX = 'hark_'
export const rawId = (id: string): string => (id.startsWith(PREFIX) ? id.slice(PREFIX.length) : id)
const idOf = (m: RawMessage): string => rawId(typeof m['id'] === 'string' ? m['id'] : '')
const isUser = (m: RawMessage): boolean => String(m['role'] ?? '').toLowerCase() === 'user'
const hasBody = (m: RawMessage): boolean =>
  Boolean(
    (typeof m['content'] === 'string' && m['content'].trim()) ||
      (typeof m['text'] === 'string' && m['text'].trim()) ||
      (Array.isArray(m['toolCalls']) && m['toolCalls'].length) ||
      (Array.isArray(m['artifacts']) && m['artifacts'].length) ||
      m['error']
  )

/**
 * cursor 之后已落定的回复 (按会话顺序): doneId 是这次 pollReply 落定的那条, 它和它之前的都算写完, 之后的还在写。
 * 碰到用户消息就停 (user), 认不出 cursor 时 lost。
 */
export function settledAfter(
  messages: RawMessage[],
  cursor: string,
  doneId: string | null
): { replies: RawMessage[]; user: boolean; lost: boolean } {
  const at = messages.findIndex((m) => idOf(m) === rawId(cursor))
  if (at < 0) return { replies: [], user: false, lost: true }
  const doneAt = doneId ? messages.findIndex((m) => idOf(m) === rawId(doneId)) : -1
  const replies: RawMessage[] = []
  for (let i = at + 1; i < messages.length; i++) {
    const m = messages[i]!
    if (isUser(m)) return { replies, user: true, lost: false }
    if (i > doneAt) break
    if (hasBody(m)) replies.push(m)
  }
  return { replies, user: false, lost: false }
}

/** 下次 pollReply 要跳过的消息: 会话里已有的全部 (两种 id 写法都放, 网关与 Hark 写法不一)。 */
export function seenIds(messages: RawMessage[]): string[] {
  return messages.flatMap((m) => {
    const id = idOf(m)
    return id ? [id, PREFIX + id] : []
  })
}
