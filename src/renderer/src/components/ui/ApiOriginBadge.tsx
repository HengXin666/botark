import { Plug, UserRound } from 'lucide-react'
import { cn } from '@/lib/cn'
import { sessionOriginMixed, sessionOriginTooltip, type SessionOrigin } from '@shared/sessionOrigin'

interface ApiOriginBadgeProps {
  origin: SessionOrigin | null | undefined
  /** icon: 只一个小图标 (列表行); pill: 图标 + 「API」字样 (聊天头 / 项目页) */
  variant?: 'icon' | 'pill'
  className?: string
}

/** 「由 Agent 经 API 驱动」标记; 用户在界面里也发过时并排显示一个小人像 */
export function ApiOriginBadge({ origin, variant = 'icon', className }: ApiOriginBadgeProps) {
  if (!origin) return null
  const tooltip = sessionOriginTooltip(origin)
  const mixed = sessionOriginMixed(origin)
  if (variant === 'pill') {
    return (
      <span
        title={tooltip}
        aria-label={tooltip}
        data-testid="api-origin-badge"
        className={cn(
          'inline-flex shrink-0 items-center gap-1 rounded-full bg-accent-600/10 px-1.5 py-0.5 text-[10.5px] leading-none font-medium text-accent-600',
          className
        )}
      >
        <Plug className="size-3" aria-hidden />
        API
        {mixed && <UserRound className="size-3 text-ink-muted" aria-hidden />}
      </span>
    )
  }
  return (
    <span
      title={tooltip}
      aria-label={tooltip}
      data-testid="api-origin-badge"
      className={cn('inline-flex shrink-0 items-center gap-0.5 self-center text-accent-600', className)}
    >
      <Plug className="size-3.5" aria-hidden />
      {mixed && <UserRound className="size-3 text-ink-muted" aria-hidden />}
    </span>
  )
}
