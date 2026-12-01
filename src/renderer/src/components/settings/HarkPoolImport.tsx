import { useState } from 'react'
import { AlertCircle, CheckCircle2, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { syncHarkPool } from '@/lib/harkPoolSync'

export function HarkPoolImport() {
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState('')
  const [error, setError] = useState('')

  const sync = async () => {
    setBusy(true)
    setDone('正在读取 Hark 号池...')
    setError('')
    try {
      const result = await syncHarkPool((text) => setDone(text))
      setDone(
        `同步完成: 新增 ${result.added}, 重注入 ${result.refreshed}, 已存在 ${result.existing}, 失败 ${result.failed}`
      )
      if (result.failed > 0) setError(`${result.failed} 个账号同步失败, 看网关日志`)
    } catch (cause) {
      setDone('')
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(
        message.includes('fetch') || message.includes('Failed')
          ? '连不上 Hark 网关 127.0.0.1:8920, 请确认网关在运行'
          : message
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex max-w-[380px] flex-col items-end gap-1.5">
      <div className="flex items-center gap-2">
        <span className="text-[10px] text-ink-muted">只导入新号, 不会移动你已有的分组</span>
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void sync()}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          {busy ? '正在同步...' : '同步 Hark 号池'}
        </Button>
      </div>
      {done && (
        <span className="inline-flex items-center gap-1 text-right text-[11px] text-ink-muted">
          {busy ? <Loader2 className="size-3 shrink-0 animate-spin" /> : <CheckCircle2 className="size-3 shrink-0" />}
          <span className="min-w-0 break-all">{done}</span>
        </span>
      )}
      {error && (
        <span className="inline-flex items-start gap-1 text-right text-[11px] text-status-error">
          <AlertCircle className="mt-0.5 size-3 shrink-0" />
          <span className="min-w-0 break-all">{error}</span>
        </span>
      )}
    </div>
  )
}
