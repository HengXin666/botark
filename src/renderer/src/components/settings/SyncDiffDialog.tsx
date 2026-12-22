import { useMemo, useState } from 'react'
import { Dialog } from '@/components/ui/Dialog'
import { Button } from '@/components/ui/Button'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import type { SyncChoice, SyncItem, SyncPlan, SyncSide } from '@shared/vpsSyncDiff'

const SECTIONS: ReadonlyArray<{ side: SyncSide; title: string; hint: string }> = [
  { side: 'both', title: '冲突', hint: '两边都改了, 或没有上次同步的记录; 默认不动' },
  { side: 'remote', title: '只有 VPS 改了', hint: '默认拉回本地' },
  { side: 'local', title: '只有本地改了', hint: '默认推到 VPS' }
]

const CHOICES = [
  { value: 'local', label: '用本地' },
  { value: 'remote', label: '用 VPS' },
  { value: 'skip', label: '跳过' }
] as const

const KIND_LABEL: Record<SyncItem['kind'], string> = {
  group: '分组',
  'group-parent': '上级分组',
  'group-order': '分组顺序',
  'bot-name': 'Bot 名',
  'bot-group': '所在分组'
}

/** A group as that side names it, falling back to the other side's name. */
function groupName(plan: SyncPlan, id: string, side: 'local' | 'remote'): string {
  const [first, second] = side === 'local' ? [plan.local, plan.remote] : [plan.remote, plan.local]
  return first.get('group:' + id) ?? second.get('group:' + id) ?? id
}

function shown(plan: SyncPlan, item: SyncItem, side: 'local' | 'remote'): string {
  const value = item[side]
  if (value === null) return item.kind === 'group' ? '没有这个分组' : '—'
  if (item.kind === 'bot-group') return groupName(plan, value, side)
  if (item.kind === 'group-parent') return value ? groupName(plan, value, side) : '顶层'
  if (item.kind === 'group-order') return value.split('\n').map((id) => groupName(plan, id, side)).join(' › ')
  return value
}

function subjectOf(plan: SyncPlan, item: SyncItem): string {
  if (item.kind === 'group' || item.kind === 'group-parent') return groupName(plan, item.subject, 'local')
  if (item.kind === 'group-order') return item.subject ? `${groupName(plan, item.subject, 'local')} 的子分组` : '侧栏分组'
  const name = plan.local.get('bot-name:' + item.subject) ?? item.subject
  return name === item.subject ? name : `${name} · ${item.subject}`
}

interface SyncDiffDialogProps {
  plan: SyncPlan | null
  busy: boolean
  onCancel: () => void
  onConfirm: (items: SyncItem[]) => void
}

/** Every difference between the desktop and the VPS, each with its own pick. */
export function SyncDiffDialog({ plan, busy, onCancel, onConfirm }: SyncDiffDialogProps) {
  const [picks, setPicks] = useState<Record<string, SyncChoice>>({})
  const items = useMemo(
    () => (plan?.items ?? []).map((item) => ({ ...item, choice: picks[item.key] ?? item.choice })),
    [plan, picks]
  )
  const all = (choice: SyncChoice): void => setPicks(Object.fromEntries(items.map((item) => [item.key, choice])))
  const decided = items.filter((item) => item.choice !== 'skip').length
  if (!plan) return null
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onCancel()}
      title={`本地与 VPS 有 ${items.length} 处不同`}
      description="逐项选择保留哪一边; 用 VPS 的会同时改本地, 跳过的两边都不动, 下次同步再问."
      showDescription
      className="w-[min(94vw,760px)]"
      footer={
        <>
          <span className="mr-auto text-[11px] text-ink-muted">
            将处理 {decided} 项, 跳过 {items.length - decided} 项
          </span>
          <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
            取消
          </Button>
          <Button variant="primary" size="sm" disabled={busy} onClick={() => onConfirm(items)}>
            {busy ? '正在同步...' : '确认同步'}
          </Button>
        </>
      }
    >
      <div className="mb-3 flex flex-wrap gap-2">
        <Button size="sm" onClick={() => all('local')}>全部用本地</Button>
        <Button size="sm" onClick={() => all('remote')}>全部用 VPS</Button>
        <Button size="sm" variant="ghost" onClick={() => setPicks({})}>恢复默认</Button>
      </div>
      {SECTIONS.map((section) => {
        const rows = items.filter((item) => item.side === section.side)
        if (rows.length === 0) return null
        return (
          <section key={section.side} className="mb-4">
            <h3 className="mb-1.5 text-[12px] font-semibold text-ink">
              {section.title} <span className="font-normal text-ink-muted">· {rows.length} 项 · {section.hint}</span>
            </h3>
            <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
              {rows.map((item) => (
                <li key={item.key} className="flex items-center gap-3 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12.5px] text-ink">
                      <span className="mr-1.5 rounded bg-hover px-1.5 py-0.5 text-[10.5px] text-ink-secondary">
                        {KIND_LABEL[item.kind]}
                      </span>
                      {subjectOf(plan, item)}
                    </div>
                    <div className="mt-1 grid grid-cols-[3.2em_1fr] gap-x-2 text-[11.5px] leading-5">
                      <span className="text-ink-muted">本地</span>
                      <span className="truncate text-ink-secondary">{shown(plan, item, 'local')}</span>
                      <span className="text-ink-muted">VPS</span>
                      <span className="truncate text-ink-secondary">{shown(plan, item, 'remote')}</span>
                    </div>
                  </div>
                  <SegmentedControl
                    size="xs"
                    aria-label="保留哪一边"
                    value={item.choice}
                    options={CHOICES}
                    onValueChange={(choice) => setPicks((prev) => ({ ...prev, [item.key]: choice }))}
                  />
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </Dialog>
  )
}
