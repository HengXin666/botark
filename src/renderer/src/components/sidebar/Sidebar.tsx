import { type KeyboardEvent } from 'react'
import { BarChart3, ChevronDown, Inbox, MessagesSquare, PanelLeft, Plus, QrCode, Search, Settings, Sparkles } from 'lucide-react'
import { hasSeenOnboarding } from '@/components/onboarding/OnboardingGuide'
import { GrokBotMark } from '@/components/ui/GrokBotMark'
import { BotAvatar } from '@/components/ui/Avatar'
import { IconButton } from '@/components/ui/IconButton'
import { formatPendingAge, markProjectOpened, shouldShowPendingStrip, usePendingProjects, type PendingProjectItem } from '@/lib/pendingProjects'
import { harkWaitingGroupLabel } from '@shared/harkProjects'
import { sessionOriginFor, useSessionOrigins } from '@/lib/sessionOrigins'
import { ApiOriginBadge } from '@/components/ui/ApiOriginBadge'
import { t } from '@/lib/i18n'
import { runtimePlatform } from '@/lib/bridge'
import { cn } from '@/lib/cn'
import { shortcutLabel } from '@/lib/shortcuts'
import { useBotStore } from '@/store/botStore'
import { PinnedRoomsList, RoomList } from '@/rooms/RoomSidebarList'
import { BotList } from './BotList'

interface SidebarProps {
  onAddBot: () => void
}

function BrandMark() {
  return (
    <span className="grid size-6 place-items-center" aria-hidden>
      <GrokBotMark seed="bothub-brand" shape="blob" color="black" sizePx={22} followPointer />
    </span>
  )
}

async function openPendingProject(item: PendingProjectItem): Promise<void> {
  const store = useBotStore.getState()
  store.selectBot(item.botId)
  try {
    await store.openHarkConversation(item.botId, item.projectId, item.title, 'project')
    markProjectOpened(item.botId, item.projectId)
  } catch {
    return
  }
}

function PendingProjectsStrip({ compact = false }: { compact?: boolean }) {
  const items = usePendingProjects()
  const bots = useBotStore((s) => s.bots)
  const origins = useSessionOrigins()
  // 「等待中」默认折叠, 展开与否记在工作区设置里 (与项目页共用)
  const expanded = useBotStore((s) => s.waitingGroupExpanded)
  const setExpanded = useBotStore((s) => s.setWaitingGroupExpanded)
  const toggleSidebarCollapsed = useBotStore((s) => s.toggleSidebarCollapsed)
  if (!shouldShowPendingStrip(items)) return null
  if (compact) {
    return (
      <button
        type="button"
        onClick={toggleSidebarCollapsed}
        aria-label={harkWaitingGroupLabel(items.length) + ' · 已完成待我处理'}
        title={harkWaitingGroupLabel(items.length) + ' · 已完成待我处理'}
        className="press relative mt-1 grid size-9 shrink-0 place-items-center rounded-xl text-ink-secondary opacity-80 hover:bg-hover hover:opacity-100"
      >
        {(() => {
          const bot = bots.find((candidate) => candidate.id === items[0]?.botId)
          return bot ? (
            <BotAvatar
              emoji={bot.emoji}
              seed={bot.id}
              avatar={bot.avatar}
              avatarShape={bot.avatarShape}
              avatarColor={bot.avatarColor}
              platformId={bot.platformId}
              size="xs"
            />
          ) : (
            <Inbox className="size-4" aria-hidden />
          )
        })()}
        <span className="absolute -top-0.5 -right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-surface px-1 text-[10px] font-semibold text-ink-secondary tabular-nums ring-1 ring-line">
          {items.length > 9 ? '9+' : items.length}
        </span>
      </button>
    )
  }
  return (
    <div className="shrink-0 border-t border-ink/[0.06] pt-1" data-testid="waiting-group">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        title="已完成 · 待我处理：已经做完、等你回来看的项目。展开状态会被记住。"
        className="press flex h-8 w-full items-center gap-2 rounded-lg px-2 text-[12px] text-ink-secondary hover:bg-hover"
      >
        <Inbox className="size-3.5 shrink-0" aria-hidden />
        <span className="shrink-0 text-left font-medium">{harkWaitingGroupLabel(items.length)}</span>
        <span className="min-w-0 flex-1 truncate text-left text-[11px] text-ink-muted">已完成 · 待我处理</span>
        <ChevronDown className={cn('size-3.5 shrink-0 transition-transform', expanded && 'rotate-180')} aria-hidden />
      </button>
      {expanded && (
        <div className="mt-0.5 flex max-h-[40vh] flex-col gap-0.5 overflow-y-auto">
          {items.map((item) => {
            const bot = bots.find((candidate) => candidate.id === item.botId)
            return (
              <button
                key={item.botId + '::' + item.projectId}
                type="button"
                onClick={() => void openPendingProject(item)}
                className="press flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-hover"
              >
                {bot && (
                  <BotAvatar
                    emoji={bot.emoji}
                    seed={bot.id}
                    avatar={bot.avatar}
                    avatarShape={bot.avatarShape}
                    avatarColor={bot.avatarColor}
                    platformId={bot.platformId}
                    size="xs"
                    className="mt-0.5"
                  />
                )}
                <span className="min-w-0 flex-1">
                  <span className="flex w-full min-w-0 items-center gap-1.5">
                    <span className="truncate text-[12px] font-medium text-ink">{item.title}</span>
                    <ApiOriginBadge origin={sessionOriginFor(origins, bot?.activeAccountId, item.projectId)} className="[&_svg]:size-3" />
                    <span className="ml-auto shrink-0 text-[10.5px] tabular-nums text-ink-muted">{formatPendingAge(item.activityAt)}</span>
                  </span>
                  <span className="w-full truncate text-[11px] text-ink-muted">{item.botName}</span>
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function Sidebar({ onAddBot }: SidebarProps) {
  const openPalette = useBotStore((s) => s.openPalette)
  const sidebarCollapsed = useBotStore((s) => s.sidebarCollapsed)
  const toggleSidebarCollapsed = useBotStore((s) => s.toggleSidebarCollapsed)
  const settingsOpen = useBotStore((s) => s.settingsOpen)
  const quotaStatsOpen = useBotStore((s) => s.quotaStatsOpen)
  const roomsOpen = useBotStore((s) => s.roomsOpen)
  const setRoomsOpen = useBotStore((s) => s.setRoomsOpen)
  const setQuotaStatsOpen = useBotStore((s) => s.setQuotaStatsOpen)
  const setSettingsOpen = useBotStore((s) => s.setSettingsOpen)
  const onboardingOpen = useBotStore((s) => s.onboardingOpen)
  const setOnboardingOpen = useBotStore((s) => s.setOnboardingOpen)
  const selectedPlatformId = useBotStore(
    (s) => s.bots.find((b) => b.id === s.selectedBotId)?.platformId
  )
  const unseenGuide = !onboardingOpen && !hasSeenOnboarding()

  const defaultSettingsTab =
    selectedPlatformId === 'dot'
      ? 'dot-accounts'
      : selectedPlatformId === 'grok'
        ? 'grok-accounts'
        : selectedPlatformId === 'hark'
          ? 'hark-accounts'
          : selectedPlatformId === 'hermes'
            ? 'hermes-accounts'
            : selectedPlatformId === 'antigravity'
              ? 'antigravity-accounts'
              : 'muse-accounts'

  // Typing while the sidebar has focus starts a search.
  const typeToSearch = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return
    if (event.key.length !== 1 || event.key === ' ' || event.metaKey || event.ctrlKey || event.altKey) return
    if (event.target instanceof HTMLElement && event.target.closest('input, textarea')) return
    event.preventDefault()
    openPalette(event.key)
  }

  if (sidebarCollapsed) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center" onKeyDown={typeToSearch}>
        <div className="drag-region h-[42px] w-full shrink-0" />
        <div className="flex min-h-0 w-full flex-1 flex-col items-center px-1.5 pt-1 pb-2">
          <PinnedRoomsList compact />
          <BotList />
          <RoomList compact />
          <PendingProjectsStrip compact />
        </div>
        <div className="no-drag flex shrink-0 flex-col items-center gap-1.5 pb-3 pt-1">
          <IconButton
            round
            label={t('Expand sidebar')}
            onClick={toggleSidebarCollapsed}
          >
            <PanelLeft />
          </IconButton>
          <IconButton round label={t('New bot')} shortcut={shortcutLabel('N')} onClick={onAddBot}>
            <Plus />
          </IconButton>
          <span className="relative">
            <IconButton
              round
              active={onboardingOpen}
              label="打开操作指南"
              onClick={() => setOnboardingOpen(true)}
            >
              <Sparkles />
            </IconButton>
            {unseenGuide && (
              <span
                aria-hidden
                className="pointer-events-none absolute top-0.5 right-0.5 size-2 rounded-full bg-accent-600 ring-2 ring-surface"
              />
            )}
          </span>
          <IconButton
            round
            active={roomsOpen}
            label="协作空间"
            onClick={() => setRoomsOpen(!roomsOpen)}
          >
            <MessagesSquare />
          </IconButton>
          <IconButton
            round
            active={quotaStatsOpen}
            label="额度统计"
            onClick={() => setQuotaStatsOpen(!quotaStatsOpen)}
          >
            <BarChart3 />
          </IconButton>
          <IconButton
            round
            active={settingsOpen}
            label="设置与账号"
            onClick={() => setSettingsOpen(!settingsOpen)}
          >
            <Settings />
          </IconButton>
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={typeToSearch}>
      <header
        className={cn(
          'drag-region flex h-[54px] shrink-0 items-center gap-1.5 px-3 pt-1.5',
          runtimePlatform === 'darwin' && 'pl-[78px]'
        )}
      >
        <div className="no-drag ml-auto flex shrink-0 items-center gap-0.5">
          <IconButton
            round
            label={t('Collapse sidebar')}
            onClick={toggleSidebarCollapsed}
          >
            <PanelLeft />
          </IconButton>
          <IconButton round label={t('Search')} shortcut={shortcutLabel('K')} onClick={() => openPalette()}>
            <Search />
          </IconButton>
          <IconButton round label={t('New bot')} shortcut={shortcutLabel('N')} onClick={onAddBot}>
            <Plus />
          </IconButton>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col px-2 pt-0.5 pb-2">
        <PinnedRoomsList />
        <BotList />
        <RoomList />
        <PendingProjectsStrip />
      </div>

      <footer className="no-drag flex shrink-0 items-center justify-between gap-1.5 border-t border-ink/[0.06] px-2.5 py-2">
        <button
          type="button"
          onClick={() => setSettingsOpen(!settingsOpen, settingsOpen ? undefined : defaultSettingsTab)}
          className={cn(
            'press flex h-9 min-w-0 flex-1 items-center gap-2 rounded-full px-2 text-left transition-colors',
            settingsOpen ? 'bg-active text-ink' : 'hover:bg-hover text-ink'
          )}
        >
          <BrandMark />
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold tracking-tight text-ink">
            设置与账号
          </span>
          <Settings className="size-4 shrink-0 text-ink-secondary" aria-hidden />
        </button>
        <IconButton
          round
          active={roomsOpen}
          label="协作空间"
          onClick={() => setRoomsOpen(!roomsOpen)}
        >
          <MessagesSquare />
        </IconButton>
        <IconButton
          round
          active={quotaStatsOpen}
          label="额度统计"
          onClick={() => setQuotaStatsOpen(!quotaStatsOpen)}
        >
          <BarChart3 />
        </IconButton>
        <IconButton
          round
          label="iOS 扫码同步"
          onClick={() => setSettingsOpen(true, 'mobile-sync')}
        >
          <QrCode />
        </IconButton>
        <span className="relative shrink-0">
          <IconButton
            round
            active={onboardingOpen}
            label="打开操作指南"
            onClick={() => setOnboardingOpen(true)}
          >
            <Sparkles />
          </IconButton>
          {unseenGuide && (
            <span
              aria-hidden
              className="pointer-events-none absolute top-0.5 right-0.5 size-2 rounded-full bg-accent-600 ring-2 ring-surface"
            />
          )}
        </span>
      </footer>
    </div>
  )
}
