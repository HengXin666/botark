import { useMemo } from 'react'
import type { ConnectionStatus } from '@adapters/types'
import type { BotAccount } from '@/types'
import {
  formatTokensShort,
  nextResetText,
  quotaPercent,
  quotaState,
  type QuotaSample,
  type QuotaState
} from '@shared/quotaUsage'
import { cn } from '@/lib/cn'

function accountName(account: BotAccount): string {
  return account.displayName?.trim() || account.handle?.trim() || account.label?.trim() || account.id
}

function percentText(sample: QuotaSample): string {
  const percent = Math.round(quotaPercent(sample) * 10) / 10
  return (Number.isInteger(percent) ? String(percent) : percent.toFixed(1)) + '%'
}

const STATUS_META: Record<ConnectionStatus, { label: string; className: string }> = {
  online: { label: '在线', className: 'bg-status-online/10 text-status-online-ink' },
  busy: { label: '工作中', className: 'bg-accent-600/10 text-accent-600' },
  attention: { label: '待处理', className: 'bg-status-attention/10 text-status-attention-ink' },
  offline: { label: '离线', className: 'bg-hover text-ink-muted' },
  error: { label: '连接错误', className: 'bg-status-error/10 text-status-error' }
}

const QUOTA_STATE_META: Record<QuotaState, { label: string; className: string }> = {
  month_exhausted: { label: '月额度用完', className: 'bg-status-error/10 text-status-error' },
  day_exhausted: { label: '今日额度用完', className: 'bg-status-attention/10 text-status-attention-ink' },
  ok: { label: '正常', className: 'bg-hover text-ink-muted' }
}

function rowQuotaState(daily?: QuotaSample, pool?: QuotaSample): QuotaState {
  return quotaState({
    dailyUsed: daily?.used,
    dailyLimit: daily?.limit,
    poolUsed: pool?.used,
    poolLimit: pool?.limit
  })
}

function QuotaMeter({ sample }: { sample?: QuotaSample }) {
  if (!sample) return <span className="text-ink-muted">-</span>
  if (sample.unit === 'percent') {
    return <span className="whitespace-nowrap tabular-nums text-ink">{percentText(sample)}</span>
  }
  return (
    <span className="whitespace-nowrap tabular-nums">
      <span className="text-ink">{formatTokensShort(sample.used)} / {formatTokensShort(sample.limit)}</span>
      <span className="ml-1.5 text-[10px] text-ink-muted">{percentText(sample)}</span>
    </span>
  )
}

function ResetCell({ daily, pool }: { daily?: QuotaSample; pool?: QuotaSample }) {
  if (!daily && !pool) return <span className="text-ink-muted">-</span>
  return (
    <div className="flex flex-col items-end gap-0.5 text-[9.5px] leading-3 text-ink-muted">
      <span className="whitespace-nowrap">日额度 {daily ? nextResetText(daily) : '未知'}</span>
      <span className="whitespace-nowrap">月额度 {pool ? nextResetText(pool) : '未知'}</span>
    </div>
  )
}

function MiniStat({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="rounded-xl border border-line bg-sunken/50 px-3 py-2">
      <p className="text-[10.5px] font-medium text-ink-muted">{label}</p>
      <p className="mt-0.5 truncate text-[17px] font-semibold tracking-tight text-ink tabular-nums">{value}</p>
      <p className="mt-0.5 truncate text-[10.5px] text-ink-muted">{detail}</p>
    </div>
  )
}

/**
 * Per-account token quotas. Daily and pool meters are rendered with short
 * token units, their own percentage and the reset instant of each window.
 */
export function QuotaAccountTable({
  accounts,
  samples,
  platformId = 'hark'
}: {
  accounts: Record<string, BotAccount>
  samples: QuotaSample[]
  platformId?: string
}) {
  const latest = useMemo(() => {
    const map = new Map<string, QuotaSample>()
    for (const sample of samples) {
      const key = sample.accountId + '\u0000' + sample.metricKey
      const previous = map.get(key)
      if (!previous || sample.capturedAt >= previous.capturedAt) map.set(key, sample)
    }
    return map
  }, [samples])

  const rows = useMemo(
    () =>
      Object.values(accounts)
        .filter((account) => account.platformId === platformId)
        .sort((left, right) => {
          const rank = (account: BotAccount) =>
            account.status === 'online' || account.status === 'busy' || account.status === 'attention' ? 0 : 1
          return rank(left) - rank(right) || accountName(left).localeCompare(accountName(right), 'zh-CN')
        })
        .map((account) => ({
          account,
          daily: latest.get(account.id + '\u0000' + 'hark-daily'),
          pool: latest.get(account.id + '\u0000' + 'hark-pool')
        })),
    [accounts, latest, platformId]
  )

  const totals = useMemo(() => {
    let dailyLimit = 0
    let dailyUsed = 0
    let poolLimit = 0
    let poolUsed = 0
    for (const row of rows) {
      if (row.daily) {
        dailyLimit += row.daily.limit
        dailyUsed += row.daily.used
      }
      if (row.pool) {
        poolLimit += row.pool.limit
        poolUsed += row.pool.used
      }
    }
    return { dailyLimit, dailyUsed, poolLimit, poolUsed }
  }, [rows])

  const online = rows.filter((row) => row.account.status === 'online' || row.account.status === 'busy').length
  const label = platformId === 'hark' ? 'Hark' : platformId

  return (
    <section className="rounded-2xl border border-line bg-surface p-3.5 sm:p-4">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-[13px] font-semibold text-ink">{label} 账号额度</h2>
          <p className="mt-0.5 text-[11px] text-ink-muted">
            按账号展示已用与上限的短 token 数和百分比. 离线账号保留最近一次采样, 不伪造额度.
          </p>
        </div>
        <span className="rounded-full bg-hover px-2.5 py-1 text-[10.5px] tabular-nums text-ink-secondary">
          {rows.length} 个账号 / {online} 已连接 / {rows.length - online} 离线或错误
        </span>
      </div>

      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <MiniStat label="今日花费" value={formatTokensShort(totals.dailyUsed)} detail={'今日额度 ' + formatTokensShort(totals.dailyLimit)} />
        <MiniStat label="今日剩余" value={formatTokensShort(totals.dailyLimit - totals.dailyUsed)} detail={totals.dailyLimit ? '所有账号合计' : '暂无采样'} />
        <MiniStat label="本月已用" value={formatTokensShort(totals.poolUsed)} detail={'本月总额 ' + formatTokensShort(totals.poolLimit)} />
        <MiniStat label="本月剩余" value={formatTokensShort(totals.poolLimit - totals.poolUsed)} detail={totals.poolLimit ? '所有账号合计' : '暂无采样'} />
      </div>

      <div className="max-h-[30rem] overflow-auto rounded-xl border border-line">
        <table className="w-full min-w-[900px] border-collapse text-left text-[11.5px]">
          <thead className="sticky top-0 z-10 bg-sunken text-[10.5px] text-ink-muted">
            <tr>
              <th className="px-3 py-2 font-medium">账号</th>
              <th className="px-2 py-2 font-medium">连接</th>
              <th className="px-2 py-2 text-right font-medium">今日已用 / 上限</th>
              <th className="px-2 py-2 text-right font-medium">本月已用 / 上限</th>
              <th className="px-2 py-2 font-medium">额度状态</th>
              <th className="px-2 py-2 text-right font-medium">刷新时间</th>
              <th className="px-3 py-2 text-right font-medium">最近采样</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ account, daily, pool }) => {
              const status = STATUS_META[account.status] ?? STATUS_META.offline
              const quota = QUOTA_STATE_META[rowQuotaState(daily, pool)]
              const capturedAt = Math.max(daily?.capturedAt ?? 0, pool?.capturedAt ?? 0)
              return (
                <tr key={account.id} className="border-t border-line/70 hover:bg-hover/40">
                  <td className="max-w-[200px] truncate px-3 py-1.5 font-medium text-ink" title={accountName(account)}>
                    {accountName(account)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5">
                    <span className={cn('inline-flex rounded-full px-1.5 py-0.5 text-[10px] font-medium', status.className)}>
                      {status.label}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right">
                    <QuotaMeter sample={daily} />
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right">
                    <QuotaMeter sample={pool} />
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5">
                    <span className={cn('inline-flex rounded-full px-1.5 py-0.5 text-[10px] font-medium', quota.className)}>
                      {quota.label}
                    </span>
                  </td>
                  <td className="px-2 py-1.5 text-right">
                    <ResetCell daily={daily} pool={pool} />
                  </td>
                  <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-ink-muted">
                    {capturedAt ? new Date(capturedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '-'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
