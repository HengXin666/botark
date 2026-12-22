import { useEffect, useState } from 'react'
import { getBridge } from '@/lib/bridge'
import { AlertCircle, CheckCircle2, FolderSync, ServerCog } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { AccountSyncPanel } from './AccountSyncPanel'
import { SyncDiffDialog } from './SyncDiffDialog'
import type { SyncItem, SyncPlan } from '@shared/vpsSyncDiff'
import {
  applyVpsSync,
  loadMirrorSettings,
  mirrorWorkspaceToVps,
  planVpsSync,
  saveMirrorSettings,
  subscribeVpsSyncPending,
  vpsSyncPending,
  type RemoteMirrorSettings
} from '@/lib/remoteMirror'

function humanError(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause)
  if (/fetch|Failed|ECONNREFUSED/i.test(message)) return '连不上目标服务, 检查地址与本地网关 8920'
  return message
}

/** One-click: push local group names, bot names and assignments to the BotArk VPS. */
export function RemoteMirror() {
  const [settings, setSettings] = useState<RemoteMirrorSettings>({ url: '', token: '' })
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState('')
  const [error, setError] = useState('')
  const [plan, setPlan] = useState<SyncPlan | null>(null)
  const [pending, setPending] = useState<SyncItem[]>(vpsSyncPending)

  useEffect(() => subscribeVpsSyncPending(setPending), [])

  useEffect(() => {
    const saved = loadMirrorSettings()
    setSettings(saved)
    if (saved.url) return
    const bridge = getBridge()?.hark
    if (!bridge?.mirrorSettings) return
    void bridge
      .mirrorSettings()
      .then((preloaded) => {
        if (!preloaded.url || !preloaded.token) return
        saveMirrorSettings(preloaded)
        setSettings(preloaded)
      })
      .catch(() => undefined)
  }, [])

  const persist = (next: RemoteMirrorSettings): void => {
    setSettings(next)
    saveMirrorSettings(next)
  }

  const sync = async (): Promise<void> => {
    setBusy(true)
    setDone('')
    setError('')
    try {
      const result = await mirrorWorkspaceToVps((text) => setDone(text))
      setDone(
        `已同步 ${result.bots} 个 bot / ${result.groups} 个分组, 新导入 ${result.imported}, 失败 ${result.failed}`
      )
      if (result.failed > 0) setError('有账号缺 session_token 或远端拒绝, 见 VPS 账号列表')
      if (vpsSyncPending().length > 0) setPlan(await planVpsSync())
    } catch (cause) {
      setDone('')
      setError(humanError(cause))
    } finally {
      setBusy(false)
    }
  }

  const finish = (items: SyncItem[], active: SyncPlan): void => {
    setBusy(true)
    setError('')
    void applyVpsSync(active, items)
      .then((result) => {
        const skipped = items.filter((item) => item.choice === 'skip').length
        const unmatched = result.counts?.botsUnmatched ?? 0
        setDone(`已同步分组与名称: ${result.bots} 个 bot / ${result.groups} 个分组` + (skipped ? `, 跳过 ${skipped} 项` : ''))
        if (unmatched > 0) setError(`VPS 上有 ${unmatched} 个账号还没有, 名称与分组暂未生效`)
        setPlan(null)
      })
      .catch((cause: unknown) => setError(humanError(cause)))
      .finally(() => setBusy(false))
  }

  /** Diff first: with no differences push at once, otherwise let the person pick per item. */
  const syncMeta = async (): Promise<void> => {
    setBusy(true)
    setDone('')
    setError('')
    try {
      const next = await planVpsSync()
      if (next.items.length === 0) {
        setBusy(false)
        finish([], next)
        return
      }
      setPlan(next)
    } catch (cause) {
      setError(humanError(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-2xl border border-line bg-surface p-4 shadow-soft">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-[13px] font-medium text-ink">同步到 VPS BotArk</span>
          <p className="mt-0.5 text-[11px] text-ink-secondary">
            同步分组与名称: 只同步分组 (含上级分组), 顺序, 账号显示名和归属, 不带凭据. 先和 VPS 比对 (启动, 窗口聚焦, 联网和每 5 分钟各一次): 只有本地改的自动推送, 只有 VPS 改的自动拉回, 两边都改的逐项确认. 一键同步还会从 Hark 网关导入缺失的会话.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void syncMeta()}>
          <FolderSync className={busy ? 'size-3.5 animate-spin' : 'size-3.5'} />
          同步分组与名称
        </Button>
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void sync()}>
          <ServerCog className={busy ? 'size-3.5 animate-spin' : 'size-3.5'} />
          {busy ? '正在同步...' : '一键同步到 VPS'}
        </Button>
        </div>
      </div>
      <div className="mt-2 flex flex-col gap-2">
        <input
          value={settings.url}
          onChange={(event) => persist({ ...settings, url: event.target.value })}
          placeholder="https://botark.example.com"
          spellCheck={false}
          className="w-full rounded-lg border border-line bg-canvas px-2.5 py-1.5 font-mono text-[12px] text-ink"
        />
        <input
          value={settings.token}
          onChange={(event) => persist({ ...settings, token: event.target.value })}
          placeholder="bk_... (设置与账号 -> API 密钥与审计)"
          spellCheck={false}
          type="password"
          className="w-full rounded-lg border border-line bg-canvas px-2.5 py-1.5 font-mono text-[12px] text-ink"
        />
      </div>
      {pending.length > 0 && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void syncMeta()}
          className="mt-2 inline-flex items-center gap-1 text-[11px] text-status-attention hover:underline"
        >
          <AlertCircle className="size-3" /> 本地与 VPS 有 {pending.length} 处冲突待确认, 点此查看
        </button>
      )}
      {done && (
        <span className="mt-2 inline-flex items-center gap-1 text-[11px] text-ink-muted">
          <CheckCircle2 className="size-3" /> {done}
        </span>
      )}
      {error && (
        <span className="mt-2 inline-flex items-center gap-1 text-[11px] text-status-error">
          <AlertCircle className="size-3" /> {error}
        </span>
      )}
      <AccountSyncPanel url={settings.url} token={settings.token} />
      {plan && (
        <SyncDiffDialog
          plan={plan}
          busy={busy}
          onCancel={() => setPlan(null)}
          onConfirm={(items) => finish(items, plan)}
        />
      )}
    </div>
  )
}