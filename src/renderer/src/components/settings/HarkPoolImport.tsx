import { useState } from 'react'
import { AlertCircle, CheckCircle2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { syncHarkPool } from '@/lib/harkPoolSync'
import { useBotStore } from '@/store/botStore'

export function HarkPoolImport() {
  const groups = useBotStore((state) => state.groups)
  const [targetGroupId, setTargetGroupId] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState('')
  const [error, setError] = useState('')
  const targetGroupName = groups.find((group) => group.id === targetGroupId)?.name
  const actionLabel = targetGroupName ? `一键同步 Hark 号池到 ${targetGroupName}` : '一键同步 Hark 号池'
  const busyLabel = targetGroupName ? `正在同步到 ${targetGroupName}...` : '正在同步...'

  const sync = async () => {
    setBusy(true)
    setDone('')
    setError('')
    try {
      const result = await syncHarkPool((text) => setDone(text), { targetGroupName })
      const kept = result.kept > 0 ? `, 因在人工组保留 ${result.kept}` : ''
      const none = !targetGroupName && result.placed_none > 0 ? `, 无月额度 ${result.placed_none}` : ''
      const target = targetGroupName ? `, 归入 ${targetGroupName} 分组 ${result.added + result.moved} 个` : ''
      setDone(
        `同步完成: 新增 ${result.added}, 重注入 ${result.refreshed}, 迁移 ${result.moved}${target}${kept}${none}, 已存在 ${result.existing}, 失败 ${result.failed}`
      )
    } catch (cause) {
      setDone('')
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(
        message.includes('fetch') || message.includes('Failed')
          ? '连不上 Hark 网关, 先确认 127.0.0.1:8920 在运行'
          : message
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1.5">
        <select
          aria-label="同步目标分组"
          value={targetGroupId}
          onChange={(event) => setTargetGroupId(event.target.value)}
          disabled={busy}
          className="h-8 max-w-[180px] rounded-xl border border-line bg-canvas px-2.5 text-[12px] text-ink"
        >
          <option value="">自动 (按额度)</option>
          {groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
            </option>
          ))}
        </select>
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void sync()}>
          <RefreshCw className={busy ? 'size-3.5 animate-spin' : 'size-3.5'} />
          {busy ? busyLabel : actionLabel}
        </Button>
      </div>
      {done && (
        <span className="inline-flex items-center gap-1 text-[11px] text-ink-muted">
          <CheckCircle2 className="size-3" /> {done}
        </span>
      )}
      {error && (
        <span className="inline-flex items-center gap-1 text-[11px] text-status-error">
          <AlertCircle className="size-3" /> {error}
        </span>
      )}
    </div>
  )
}
