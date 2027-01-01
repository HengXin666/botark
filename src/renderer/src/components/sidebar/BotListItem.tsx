import { Fragment, memo, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { ConnectionStatus } from '@adapters/types'
import { Download, FolderInput, Lock, LockOpen, Pin, PinOff, Palette, MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import { BotAvatar } from '@/components/ui/Avatar'
import { BotAvatarEditorDialog } from '@/components/ui/BotAvatarEditorDialog'
import { InlineEdit } from '@/components/ui/InlineEdit'
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '@/components/ui/Menu'
import { cn } from '@/lib/cn'
import { botDisplayName } from '@/lib/selectors'
import { exportBotAccount } from '@/lib/accountExport'
import { useBotStore } from '@/store/botStore'
import type { Bot, BotActivity, ChatMessage } from '@/types'
import { t } from '@/lib/i18n'
import { useQuotaFetchStatusSnapshot, useQuotaSampleSnapshot } from '@/lib/quotaSnapshot'
import { quotaFreshness, type QuotaFetchStatus } from '@/lib/quotaFetchStatus'
import { countPendingForBot, useProjectReadAt } from '@/lib/pendingProjects'
import { useBotSessionOrigin } from '@/lib/sessionOrigins'
import { ApiOriginBadge } from '@/components/ui/ApiOriginBadge'
import { formatTokensShort, nextResetText, type QuotaSample } from '@shared/quotaUsage'
import { isBotLocallyLocked } from '@shared/localLock'
import {
  accountQuotaAvailability,
  quotaRefreshHint,
  quotaRefreshShort,
  quotaWindowLines,
  remainingPercent,
  shortWindowKind,
  QUOTA_WINDOW_LABEL,
  type AccountQuotaAvailability,
  type QuotaAvailabilityBand,
  type QuotaWindowLine
} from '@shared/quotaAvailability'

export type BotRowLayout = 'expanded' | 'pinned' | 'collapsed'

interface BotListItemProps {
  bot: Bot
  status: ConnectionStatus
  activity?: BotActivity
  selected: boolean
  layout?: BotRowLayout
  onSelect: (botId: string) => void
}

const QUOTA_BAR_CLASS: Record<QuotaAvailabilityBand, string> = {
  healthy: 'bg-status-online',
  watch: 'bg-status-attention/55',
  low: 'bg-status-attention',
  critical: 'bg-status-error',
  unavailable: 'bg-status-offline'
}

function percentText(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return (Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)) + '%'
}

function tokenText(sample: QuotaSample): string {
  return formatTokensShort(sample.used) + ' / ' + formatTokensShort(sample.limit)
}

function quotaTooltip(quota: AccountQuotaAvailability, status: QuotaFetchStatus | undefined): string {
  const shortName = quota.daily && shortWindowKind(quota.daily) === 'week' ? '本周' : '今日'
  const daily = quota.daily ? percentText(remainingPercent(quota.daily)) : '-'
  const monthly = quota.monthly ? percentText(remainingPercent(quota.monthly)) : '-'
  const lines = [shortName + ' ' + daily + ' · 本月 ' + monthly]
  if (quota.daily) lines.push(shortName + ' ' + tokenText(quota.daily) + ', ' + nextResetText(quota.daily))
  if (quota.monthly) lines.push('本月 ' + tokenText(quota.monthly) + ', ' + nextResetText(quota.monthly))
  const hint = quotaRefreshHint(quota)
  if (hint) lines.push(hint)
  lines.push(...quotaFreshness(quota.binding.capturedAt, status).lines)
  return lines.join('\n')
}

const NO_QUOTA_LINES: QuotaWindowLine[] = []

/** Short window and month as two labelled meters: remaining share, bar, reset. */
function QuotaLines({ lines, stale }: { lines: QuotaWindowLine[]; stale: boolean }) {
  return (
    <span
      data-quota-lines
      className={cn(
        'mt-1 grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-1.5 gap-y-[3px] text-[10px] leading-3 tabular-nums',
        stale && 'opacity-50'
      )}
    >
      {lines.map((line) => (
        <Fragment key={line.kind}>
          <span className="text-ink-muted">{QUOTA_WINDOW_LABEL[line.kind]}</span>
          <span className="h-[3px] overflow-hidden rounded-full bg-hover">
            <span
              className={cn('block h-full rounded-full transition-[width] duration-300', QUOTA_BAR_CLASS[line.band])}
              style={{ width: Math.max(line.remainingPct, 1.5) + '%' }}
            />
          </span>
          <span
            className={cn(
              'text-right',
              line.band === 'critical' || line.band === 'unavailable' ? 'font-medium text-status-error' : 'text-ink-secondary'
            )}
          >
            {'剩 ' + percentText(line.remainingPct)}
          </span>
          <span className="min-w-[4ch] text-right text-ink-faint">{line.reset}</span>
        </Fragment>
      ))}
    </span>
  )
}

function activityPhrase(activity: BotActivity | undefined): string {
  if (!activity) return ''
  const emoji = activity.emoji ? `${activity.emoji} ` : ''
  if (activity.text) return `${emoji}${activity.text}`
  if (activity.busy) return `${emoji}${t('Working…')}`
  return ''
}

const SHORT_DATE_FORMAT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })

function formatShortTime(ts?: number): string {
  if (!ts) return ''
  const diff = Date.now() - ts
  const min = Math.floor(diff / 60_000)
  if (min < 1) return t('now')
  if (min < 60) return `${min}m`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h}h`
  const d = Math.floor(h / 24)
  if (d < 7) return `${d}d`
  return SHORT_DATE_FORMAT.format(new Date(ts))
}

/** One line under the name: live activity, else latest message. */
function previewText(
  last: ChatMessage | undefined,
  typing: boolean,
  activity: BotActivity | undefined
): string {
  const live = activityPhrase(activity)
  if (live) return live
  if (typing) return t('Typing…')
  if (!last) return ''
  const text = last.text.replace(/\s+/g, ' ').trim()
  const body =
    text ||
    (last.attachments?.length ? `📎 ${last.attachments[0]!.name}` : '') ||
    (last.media?.length ? `📎 ${last.media[0]!.name || last.media[0]!.path || 'Attachment'}` : '') ||
    (last.tools?.length ? `🔧 ${last.tools[0]!.name}` : '')
  return last.role === 'user' ? t('You: {text}', { text: body }) : body
}

export const BotListItem = memo(function BotListItem({
  bot,
  status,
  activity,
  selected,
  layout = 'expanded',
  onSelect
}: BotListItemProps) {
  // Subscribe per row instead of in BotList: one streaming bot must not
  // re-render every row in the sidebar on every token.
  const last = useBotStore((s) => s.messages[bot.id]?.at(-1))
  const typing = useBotStore((s) => s.typing[bot.id] === true)
  const renameBot = useBotStore((s) => s.renameBot)
  const removeBot = useBotStore((s) => s.removeBot)
  const groups = useBotStore((s) => s.groups)
  const displayName = botDisplayName(bot)
  const moveBotToGroup = useBotStore((s) => s.moveBotToGroup)
  const togglePinBot = useBotStore((s) => s.togglePinBot)
  const remoteLock = useBotStore((s) => s.remoteLock)
  const toggleBotLocalLock = useBotStore((s) => s.toggleBotLocalLock)
  const locallyLocked = isBotLocallyLocked(bot, remoteLock, groups)
  const directAccountId = bot.activeAccountId || bot.accountIds?.[0]
  const explicitLocked = directAccountId ? remoteLock.accountIds.includes(directAccountId) : false
  const groupOnlyLocked = locallyLocked && !explicitLocked
  const [menuOpen, setMenuOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [avatarEditorOpen, setAvatarEditorOpen] = useState(false)
  const [gaze, setGaze] = useState<[number, number] | null>(null)
  const [pokeSignal, setPokeSignal] = useState(0)
  const rowRef = useRef<HTMLButtonElement>(null)
  const quotaSamples = useQuotaSampleSnapshot()
  const quotaStatus = useQuotaFetchStatusSnapshot()[bot.activeAccountId]
  const projectReadAt = useProjectReadAt()
  const pageSync = useBotStore((s) => s.harkPageSync[bot.id])
  const pendingCount = countPendingForBot(bot, projectReadAt)
  const apiOrigin = useBotSessionOrigin(bot)
  const quota = useMemo(
    () => accountQuotaAvailability(quotaSamples, bot.activeAccountId),
    [quotaSamples, bot.activeAccountId]
  )

  const preview = previewText(last, typing, activity)
  const syncStale = activity?.code === 'sync_stale'
  const live = Boolean(activityPhrase(activity)) && !syncStale
  const isWorking = typing || live
  const timeLabel = !isWorking && last?.createdAt ? formatShortTime(last.createdAt) : ''
  const quotaLines = quota ? quotaWindowLines(quota) : NO_QUOTA_LINES
  const twoLines = quotaLines.length > 0
  const quotaHint = quota && !twoLines && quota.band !== 'healthy' ? quotaRefreshShort(quota) : ''
  const quotaStale = quota ? quotaFreshness(quota.binding.capturedAt, quotaStatus).stale : false
  const quotaBadge =
    quota && !twoLines && quota.remainingPct < 20 ? (
      <span
        className={cn(
          'shrink-0 text-[10px] leading-3 font-medium tabular-nums',
          quota.band === 'unavailable' ? 'text-ink-muted' : 'text-status-error'
        )}
      >
        {percentText(quota.remainingPct)}
        {quota.band === 'unavailable' ? ' 不可用' : ''}
      </span>
    ) : null
  // Only a bot created a moment ago rises into the list; startup stays still.
  const [fresh] = useState(() => Date.now() - bot.createdAt < 3000)

  // Grok Bot `attachMarkHoverGaze`: calculate pointer vector relative to the mark on row hover
  // Note: Grok Bot's `fa(rect, point, 0.5)` uses `-y` (up is +1, down is -1)!
  const handlePointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const mark = e.currentTarget.querySelector('.sand-grok-bot-mark')
    const rect = (mark ?? e.currentTarget).getBoundingClientRect()
    const span = Math.max(rect.width, 1) * 0.5
    const gx = Math.max(-1, Math.min(1, (e.clientX - (rect.left + rect.width / 2)) / span))
    const gy = Math.max(-1, Math.min(1, -(e.clientY - (rect.top + rect.height / 2)) / span))
    setGaze([gx, gy])
  }

  const handlePointerLeave = () => {
    setGaze(null)
  }

  const handleSelect = () => {
    setPokeSignal((n) => n + 1)
    onSelect(bot.id)
  }

  const isPinnedTile = layout === 'pinned'
  const isCollapsedRail = layout === 'collapsed'

  const body = isPinnedTile ? (
    <>
      <div className="relative flex items-center justify-center pt-1">
        <BotAvatar
          emoji={bot.emoji}
          seed={bot.id}
          avatar={bot.avatar}
          avatarShape={bot.avatarShape}
          avatarColor={bot.avatarColor}
          platformId={bot.platformId}
          status={status}
          isWorking={isWorking}
          gaze={gaze}
          pokeSignal={pokeSignal}
          size="xl"
          ringClassName="ring-canvas"
        />
        {bot.unread > 0 && (
          <span className="absolute -top-0.5 -right-1 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-accent-600 px-1 text-[10px] font-semibold text-white tabular-nums shadow-soft">
            {bot.unread > 99 ? '99+' : bot.unread}
          </span>
        )}
        {pendingCount > 0 && (
          <span className="absolute -bottom-0.5 -left-1 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-surface px-1 text-[10px] font-semibold text-ink-secondary tabular-nums shadow-soft ring-1 ring-line" title={'等待中 · 已完成待我处理 ' + pendingCount}>
            {pendingCount > 99 ? '99+' : pendingCount}
          </span>
        )}
      </div>
      <span className="mt-1.5 flex w-full min-w-0 items-center justify-center gap-1 text-[12px] leading-4 font-medium text-ink">
        <ApiOriginBadge origin={apiOrigin} className="[&_svg]:size-3" />
        <span className="truncate">{displayName}</span>
      </span>
    </>
  ) : isCollapsedRail ? (
    <div className="relative flex items-center justify-center">
      <BotAvatar
        emoji={bot.emoji}
        seed={bot.id}
        avatar={bot.avatar}
        avatarShape={bot.avatarShape}
        avatarColor={bot.avatarColor}
        platformId={bot.platformId}
        status={status}
        isWorking={isWorking}
        gaze={gaze}
        pokeSignal={pokeSignal}
        size="md"
        ringClassName="ring-canvas"
      />
      {bot.unread > 0 && (
        <span className="absolute -top-1 -right-1 grid h-4 min-w-4 place-items-center rounded-full bg-accent-600 px-1 text-[10px] font-semibold text-white tabular-nums">
          {bot.unread > 9 ? '9+' : bot.unread}
        </span>
      )}
      {apiOrigin && (
        <span className="absolute -right-1 -bottom-1 grid size-4 place-items-center rounded-full bg-surface ring-1 ring-line">
          <ApiOriginBadge origin={{ ...apiOrigin, lastUiAt: 0 }} className="[&_svg]:size-2.5" />
        </span>
      )}
      {pendingCount > 0 && (
        <span className="absolute -bottom-1 -left-1 grid h-4 min-w-4 place-items-center rounded-full bg-surface px-1 text-[10px] font-semibold text-ink-secondary tabular-nums ring-1 ring-line" title={'等待中 · 已完成待我处理 ' + pendingCount}>
          {pendingCount > 9 ? '9+' : pendingCount}
        </span>
      )}
    </div>
  ) : (
    <>
      <BotAvatar
        emoji={bot.emoji}
        seed={bot.id}
        avatar={bot.avatar}
        avatarShape={bot.avatarShape}
        avatarColor={bot.avatarColor}
        platformId={bot.platformId}
        status={status}
        isWorking={isWorking}
        gaze={gaze}
        pokeSignal={pokeSignal}
        size="md"
        ringClassName="ring-canvas"
      />
      <span className="min-w-0 flex-1">
        {renaming ? (
          <InlineEdit
            value={bot.name}
            label={t('Bot name')}
            className="-ml-1.5 text-[14px]"
            onCommit={(name) => renameBot(bot.id, name)}
            onDone={() => {
              setRenaming(false)
              requestAnimationFrame(() => rowRef.current?.focus())
            }}
          />
        ) : (
          <span className="flex items-baseline justify-between gap-1.5">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[14px] leading-5 font-medium text-ink">{displayName}</span>
              <ApiOriginBadge origin={apiOrigin} />
              {locallyLocked && (
                <span title={t('Remote dispatch locked (local only)')} className="flex shrink-0 self-center">
                  <Lock aria-hidden className="size-3.5 text-ink-muted" />
                </span>
              )}
              {pendingCount > 0 && (
                <span className="grid h-[15px] min-w-[15px] shrink-0 place-items-center rounded-full bg-hover px-1 text-[9.5px] font-semibold leading-none text-ink-secondary tabular-nums" title={'等待中 · 已完成待我处理 ' + pendingCount}>
                  {pendingCount > 99 ? '99+' : pendingCount}
                </span>
              )}
              {pageSync?.status === 'stale' && (
                <span
                  className="shrink-0 rounded-full bg-status-error/10 px-1.5 py-0.5 text-[9.5px] leading-none font-medium text-status-error"
                  title={pageSync.error || t('Background sync interrupted')}
                >
                  {t('Sync interrupted')}
                </span>
              )}
            </span>
            <span className="flex shrink-0 items-baseline gap-1.5">
              {quotaHint && (
                <span className="shrink-0 text-[9.5px] leading-3 text-ink-faint tabular-nums">
                  {quotaHint}
                </span>
              )}
              {quotaBadge}
              {timeLabel && (
                <span className="shrink-0 text-[11px] leading-4 text-ink-faint tabular-nums group-hover:opacity-0">
                  {timeLabel}
                </span>
              )}
            </span>
          </span>
        )}
        {preview ? (
          <span
            className={cn(
              'block truncate text-[12.5px] leading-[17px]',
              syncStale
                ? 'font-medium text-status-error'
                : isWorking
                  ? 'shimmer-text font-medium'
                  : 'text-ink-secondary'
            )}
          >
            {preview}
          </span>
        ) : (
          <span className="block truncate text-[12px] leading-[17px] text-ink-faint">
            {status === 'offline' ? t('Offline') : t('Idle')}
          </span>
        )}
        {twoLines && <QuotaLines lines={quotaLines} stale={quotaStale} />}
      </span>
      {bot.unread > 0 && (
        <span
          className={cn(
            'grid h-[18px] min-w-[18px] shrink-0 place-items-center rounded-full bg-accent-600 px-1.5 text-[11px] font-medium text-white tabular-nums transition-opacity duration-100 group-focus-within:opacity-0 group-hover:opacity-0',
            menuOpen && 'opacity-0'
          )}
        >
          {bot.unread > 99 ? '99+' : bot.unread}
        </span>
      )}
    </>
  )

  const rowClass = isPinnedTile
    ? cn(
        'press flex w-full flex-col items-center justify-center rounded-2xl px-2 py-2.5 transition-colors duration-[120ms]',
        selected ? 'bg-active shadow-hairline' : 'bg-ink/[0.035] hover:bg-hover',
        menuOpen && !selected && 'bg-hover'
      )
    : isCollapsedRail
      ? cn(
          'press flex size-11 items-center justify-center rounded-xl transition-colors duration-[120ms]',
          selected ? 'bg-active' : 'hover:bg-hover'
        )
      : cn(
          'relative flex min-h-[54px] w-full items-center gap-2.5 rounded-[11px] p-2 pr-3 text-left transition-colors duration-[120ms]',
          selected ? 'bg-active' : 'hover:bg-hover',
          menuOpen && !selected && 'bg-hover'
        )

  return (
    <div
      className={cn('group relative', fresh && 'animate-step-in')}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onContextMenu={(event) => {
        event.preventDefault()
        setMenuOpen(true)
      }}
    >
      {renaming && !isPinnedTile && !isCollapsedRail ? (
        <div className={rowClass}>{body}</div>
      ) : (
        <button
          ref={rowRef}
          type="button"
          data-bot-row
          title={isCollapsedRail ? displayName : !isPinnedTile && quota ? quotaTooltip(quota, quotaStatus) : undefined}
          onClick={handleSelect}
          aria-current={selected ? 'page' : undefined}
          className={cn(rowClass, 'focus-visible:outline-offset-[-2px]')}
        >
          {body}
          {!isPinnedTile && quota && (isCollapsedRail || !twoLines) && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] overflow-hidden rounded-b-[11px] bg-hover"
            >
              <span
                className={cn(
                  'block h-full rounded-r-full transition-[width] duration-300',
                  QUOTA_BAR_CLASS[quota.band],
                  quotaStale && 'opacity-40'
                )}
                style={{ width: Math.max(quota.usedPct, 1.5) + '%' }}
              />
            </span>
          )}
        </button>
      )}

      {!renaming && !isCollapsedRail && (
        <Menu
          open={menuOpen}
          onOpenChange={(open) => {
            setMenuOpen(open)
            if (!open) setConfirmDelete(false)
          }}
        >
          <MenuTrigger
            aria-label={`Actions for ${displayName}`}
            className={cn(
              'press-icon absolute grid size-6 place-items-center rounded-full text-ink-secondary',
              isPinnedTile ? 'top-1.5 right-1.5' : 'top-1/2 right-2 size-7 -translate-y-1/2',
              'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100',
              'hover:bg-active hover:text-ink data-[state=open]:bg-active'
            )}
          >
            <MoreHorizontal className="size-3.5" />
          </MenuTrigger>
          <MenuContent align="start" side="bottom" className="min-w-48">
            <MenuItem onSelect={() => togglePinBot(bot.id)}>
              {bot.pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />} {bot.pinned ? t('Unpin') : t('Pin')}
            </MenuItem>
            <MenuItem
              onSelect={() => toggleBotLocalLock(bot.id)}
              title={groupOnlyLocked ? t('Locked by its section; click to toggle account lock') : t('Remote dispatch locked (local only)')}
            >
              {locallyLocked ? <LockOpen aria-hidden /> : <Lock aria-hidden />}{' '}
              {locallyLocked ? t('Unlock remote dispatch') : t('Lock for local only')}
              {groupOnlyLocked ? ` (${t('via section')})` : ''}
            </MenuItem>
            <MenuItem onSelect={() => setRenaming(true)}>
              <Pencil aria-hidden /> {t('Rename')}
            </MenuItem>
            <MenuItem onSelect={() => setAvatarEditorOpen(true)}>
              <Palette aria-hidden /> {t('Bot appearance')}
            </MenuItem>
            <MenuItem onSelect={() => exportBotAccount(bot)}>
              <Download aria-hidden /> 导出账号凭证
            </MenuItem>
            {groups.length > 1 && (
              <>
                <MenuSeparator />
                <MenuLabel>{t('Move to section')}</MenuLabel>
                {groups
                  .filter((g) => g.id !== bot.groupId)
                  .map((g) => (
                    <MenuItem key={g.id} onSelect={() => moveBotToGroup(bot.id, g.id)}>
                      <FolderInput aria-hidden /> {g.name || t('Unallocated')}
                    </MenuItem>
                  ))}
              </>
            )}
            <MenuSeparator />
            <MenuItem
              danger
              className={cn(confirmDelete && 'bg-status-error/10 data-[highlighted]:bg-status-error/15')}
              onSelect={(event) => {
                if (!confirmDelete) {
                  event.preventDefault()
                  setConfirmDelete(true)
                  return
                }
                void removeBot(bot.id)
              }}
            >
              <Trash2 aria-hidden /> {confirmDelete ? t('Click again to delete') : t('Delete bot')}
            </MenuItem>
          </MenuContent>
        </Menu>
      )}

      <BotAvatarEditorDialog bot={bot} open={avatarEditorOpen} onOpenChange={setAvatarEditorOpen} />
    </div>
  )
})
