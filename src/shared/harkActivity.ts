/**
 * Hark working-status normalization.
 *
 * Hark's sync protocol carries the agent's live narration as an object, not a
 * string:
 *   { line: '正在读取界面组件代码。', lineKey?, lineArgs?, live, visible, working, ... }
 * `visible: false` means the line must not be shown. `lineArgs` distinguishes
 * two invocations of the same action class, so it is appended to the line.
 * Older surfaces may still send a plain string; both shapes are accepted here.
 */

export interface HarkNarration {
  text: string
  visible: boolean
  /** Whether Hark says the turn is still working; null when the frame omits it. */
  working: boolean | null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function firstString(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function appendLineArgs(text: string, rawArgs: unknown): string {
  const args = asRecord(rawArgs)
  if (!args) return text
  const parts: string[] = []
  for (const [key, value] of Object.entries(args)) {
    if (value == null || value === '') continue
    const rendered =
      typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : JSON.stringify(value)
    if (rendered) parts.push(key + '=' + rendered)
    if (parts.length >= 6) break
  }
  return parts.length > 0 ? (text + ' ' + parts.join(', ')).slice(0, 200) : text
}

/** One in-flight task from Hark's active_work list. Hark sends no step text per task. */
export interface HarkActiveWork {
  dispatchId: string
  messageId?: string
  domain?: string
  state?: string
  lastEventAt?: number
  expiresAt?: number
  answersPerson?: boolean
}

function readNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return undefined
}

/** Read a whole active_work list (Hark replaces the list on every change). */
export function readHarkActiveWork(value: unknown): HarkActiveWork[] {
  if (!Array.isArray(value)) return []
  const out: HarkActiveWork[] = []
  for (const raw of value) {
    const record = asRecord(raw)
    if (!record) continue
    const dispatchId = firstString(record, ['dispatchId', 'dispatch_id'])
    if (!dispatchId) continue
    const messageId = firstString(record, ['messageId', 'message_id'])
    const domain = firstString(record, ['domain'])
    const state = firstString(record, ['state'])
    const lastEventAt = readNumber(
      record['lastEventAt'] ?? record['last_event_at'] ?? record['lastEventAtMs'] ?? record['last_event_at_ms']
    )
    const expiresAt = readNumber(
      record['expiresAt'] ?? record['expires_at'] ?? record['expiresAtMs'] ?? record['expires_at_ms']
    )
    out.push({
      dispatchId,
      ...(messageId ? { messageId } : {}),
      ...(domain ? { domain } : {}),
      ...(state ? { state } : {}),
      ...(lastEventAt !== undefined ? { lastEventAt } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(record['answersPerson'] === true ? { answersPerson: true } : {})
    })
  }
  return out
}

const HARK_DOMAIN_LABELS: Record<string, string> = {
  helpers: '子 Agent',
  shell: '命令',
  web: '网页',
  files: '文件',
  calendar: '日历',
  email: '邮件',
  messages: '消息',
  memory: '记忆',
  scheduled_tasks: '定时任务',
  apps: '应用'
}

/** Stable short suffix used to tell sibling subagent chips apart. */
export function shortHarkDispatch(dispatchId: string): string {
  const bare = dispatchId.replace(/^tu_/i, '')
  return bare.slice(-6) || dispatchId.slice(-6) || dispatchId
}

/** Human-readable per-task status line. active_work has no step detail by design. */
export function formatHarkWorkSummary(work: HarkActiveWork): string {
  const state =
    work.state === 'waiting'
      ? '等待你处理'
      : work.state === 'started'
        ? '已派发'
        : work.state === 'completed' || work.state === 'done'
          ? '已完成'
          : ''
  const time =
    typeof work.lastEventAt === 'number' && Number.isFinite(work.lastEventAt)
      ? new Date(work.lastEventAt).toLocaleTimeString('zh-CN', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false
        })
      : ''
  const domain = work.domain && work.domain !== 'helpers' ? HARK_DOMAIN_LABELS[work.domain] ?? work.domain : ''
  return [domain, state, time ? '最近活动 ' + time : ''].filter(Boolean).join(' · ') || '运行中'
}

export interface HarkNarrationState {
  /** null means this patch is status-only and carries no new line. */
  text: string | null
  visible: boolean
  working: boolean | null
  /** Assistant message this narration belongs to (Hark's per-message progress). */
  messageId: string | null
  /** Subagent that produced the line (Hark's lineHandle). */
  handle: string | null
  /** Generic class line with a lineKey, such as "Using my computer". */
  generic: boolean
  /** Hark's since timestamp, epoch ms. */
  at?: number
}

/** Read every field of a narration value, including status-only patches. */
export function readHarkNarrationState(value: unknown): HarkNarrationState | null {
  if (typeof value === 'string') {
    const text = value.trim()
    return text ? { text, visible: true, working: null, messageId: null, handle: null, generic: false } : null
  }
  const record = asRecord(value)
  if (!record) return null
  const rawMessageId = record['messageId'] ?? record['message_id']
  const messageId = typeof rawMessageId === 'string' && rawMessageId.trim() ? rawMessageId.trim() : null
  const working =
    typeof record['working'] === 'boolean'
      ? record['working']
      : typeof record['live'] === 'boolean'
        ? record['live']
        : null
  const rawHandle = record['lineHandle'] ?? record['line_handle']
  const handle = typeof rawHandle === 'string' && rawHandle.trim() ? rawHandle.trim() : null
  const generic = typeof record['lineKey'] === 'string' && Boolean(record['lineKey'])
  const at = readNumber(record['since'])
  const meta = { messageId, handle, generic, ...(at !== undefined ? { at } : {}) }
  if (record['visible'] === false) return { text: null, visible: false, working, ...meta }
  const line = firstString(record, [
    'line',
    'narration',
    'text',
    'label',
    'title',
    'message',
    'description',
    'lineKey'
  ])
  return {
    text: line ? appendLineArgs(line, record['lineArgs']) : null,
    visible: true,
    working,
    ...meta
  }
}

/** Normalize one narration value (string or protocol object) into display text. */
export function parseHarkNarration(value: unknown): HarkNarration | null {
  const state = readHarkNarrationState(value)
  if (!state || !state.visible || !state.text) return null
  return { text: state.text, visible: true, working: state.working }
}

/** Normalize Hark's activeActivity field (string, array or object) into text. */
export function parseHarkActiveActivity(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null
  if (Array.isArray(value)) {
    for (let index = value.length - 1; index >= 0; index--) {
      const parsed = parseHarkActiveActivity(value[index])
      if (parsed) return parsed
    }
    return null
  }
  const record = asRecord(value)
  if (!record) return null
  if (record['visible'] === false) return null
  const text = firstString(record, [
    'label',
    'line',
    'text',
    'activity',
    'title',
    'name',
    'type'
  ])
  return text || null
}
