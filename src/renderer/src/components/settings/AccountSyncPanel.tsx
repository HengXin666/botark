import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { getBridge } from '@/lib/bridge'
import { SwitchPill } from '@/components/ui/Controls'
import { formatAgo } from '@shared/floatingTasks'
import type { AccountOp, AccountSyncStatus } from '@shared/accountOps'

const RECENT_OPS = 6
const CONFIGURE_DELAY_MS = 800
const OP_LABEL: Record<AccountOp['op'], string> = { add: '添加', delete: '删除', rename: '改名' }

function statusLine(status: AccountSyncStatus | null): string {
  if (!status) return '读取中...'
  if (status.role === 'primary') return `本机是权威副本 (主), 日志 ${status.head} 条`
  if (status.role === 'off') return status.enabled ? '未配置 VPS 地址或 API Key' : '实时同步已关闭'
  if (status.connected) {
    const ago = status.lastSyncAt ? formatAgo(status.lastSyncAt, Date.now()) : ''
    return `已连接, 实时监听中${ago ? ` · 最近同步 ${ago}` : ''} · 日志 ${status.head} 条`
  }
  return status.lastError ? `重连中: ${status.lastError}` : '连接中...'
}

/** Live account replication with the VPS primary, plus the tail of the account op log. */
export function AccountSyncPanel({ url, token }: { url: string; token: string }) {
  const accountOps = getBridge()?.accountOps
  const [status, setStatus] = useState<AccountSyncStatus | null>(null)
  const [recent, setRecent] = useState<AccountOp[]>([])

  useEffect(() => {
    if (!accountOps?.syncStatus) return
    const loadRecent = (): void => {
      void accountOps.since(0).then((page) => setRecent(page.ops.slice(-RECENT_OPS).reverse())).catch(() => undefined)
    }
    void accountOps.syncStatus().then(setStatus).catch(() => undefined)
    loadRecent()
    const offStatus = accountOps.onSyncChanged(setStatus)
    const offAppended = accountOps.onAppended(() => {
      loadRecent()
      void accountOps.syncStatus().then(setStatus).catch(() => undefined)
    })
    return () => {
      offStatus()
      offAppended()
    }
  }, [accountOps])

  const sent = useRef<string | null>(null)
  const enabled = status?.enabled ?? true
  const ready = Boolean(status) && status?.role !== 'primary'
  useEffect(() => {
    if (!accountOps?.syncConfigure || !ready) return
    const key = url.trim() + '\n' + token.trim()
    if (sent.current === null) sent.current = status?.url === url.trim() ? key : ''
    if (sent.current === key) return
    const timer = window.setTimeout(() => {
      sent.current = key
      void accountOps.syncConfigure({ url, token, enabled }).then(setStatus).catch(() => undefined)
    }, CONFIGURE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [accountOps, url, token, ready, enabled, status?.url])

  if (!accountOps?.syncStatus) return null
  const toggle = (): void => {
    if (!status) return
    void accountOps.syncConfigure({ url, token, enabled: !status.enabled }).then(setStatus).catch(() => undefined)
  }

  return (
    <div className="mt-3 border-t border-line pt-3">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <span className="text-[12px] font-medium text-ink">实时双向同步 (VPS 为主)</span>
          <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-ink-secondary">
            {status?.role === 'replica' && !status.connected && <RefreshCw className="size-3 animate-spin" />}
            {statusLine(status)}
          </p>
        </div>
        {status?.role !== 'primary' && (
          <SwitchPill size="sm" checked={Boolean(status?.enabled)} onCheckedChange={toggle} aria-label="实时双向同步" />
        )}
      </div>
      {recent.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-[11px] text-ink-muted">
          {recent.map((op) => (
            <li key={op.id} className="flex justify-between gap-2">
              <span className="truncate">
                #{op.seq} {OP_LABEL[op.op]} {op.name || op.handle}
              </span>
              <span className="shrink-0">{formatAgo(op.ts, Date.now())}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
