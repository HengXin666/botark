import { useCallback, useMemo, useState, type DragEvent, type KeyboardEvent } from 'react'
import { ChevronRight, Download, FolderPlus, Lock, LockOpen, MoreHorizontal, Pencil, Settings2, Trash2, Upload } from 'lucide-react'
import { InlineEdit } from '@/components/ui/InlineEdit'
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/Menu'
import { cn } from '@/lib/cn'
import { getBotStatus } from '@/lib/selectors'
import { collectPendingProjects, markProjectOpened } from '@/lib/pendingProjects'
import { useBotStore } from '@/store/botStore'
import type { BotGroup } from '@/types'
import { BotListItem } from './BotListItem'
import { exportGroupAccounts, importAccountFile } from '@/lib/accountExport'
import { ConfigureSectionsDialog } from './ConfigureSectionsDialog'
import { t } from '@/lib/i18n'
import { subtreeIds, treeRows } from '@shared/groupTree'
import { classifyBot, loadVpsAioaHandles, usageCounts, type UsageCategory } from '@shared/usageCategories'
import { expandLockedGroupIds } from '@shared/localLock'

/** Drag payload for a section header; dropping it on another header nests it there. */
const SECTION_DRAG = 'application/x-botark-section'
const INDENT_PX = 12

/** ↑/↓ move between rows; Enter opens the focused one. */
function moveBetweenRows(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  if (event.altKey || event.metaKey || event.ctrlKey) return
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-bot-row]')]
  const index = rows.findIndex((row) => row === document.activeElement)
  if (index < 0) return
  const next = rows[index + (event.key === 'ArrowDown' ? 1 : -1)]
  if (next) {
    event.preventDefault()
    next.focus()
  }
}

function SectionHeader({
  group,
  botCount,
  collapsed,
  onToggle,
  nestTarget,
  onNestDragStart,
  onNestDragEnd,
  onNestDragOver,
  onNestDrop
}: {
  group: BotGroup
  botCount: number
  collapsed: boolean
  onToggle: () => void
  /** A section is being dragged over this header and may nest here. */
  nestTarget: boolean
  onNestDragStart: (event: DragEvent<HTMLElement>) => void
  onNestDragEnd: () => void
  onNestDragOver: (event: DragEvent<HTMLElement>) => void
  onNestDrop: (event: DragEvent<HTMLElement>) => void
}) {
  const renameGroup = useBotStore((s) => s.renameGroup)
  const removeGroup = useBotStore((s) => s.removeGroup)
  const groups = useBotStore((s) => s.groups)
  const remoteLock = useBotStore((s) => s.remoteLock)
  const toggleGroupLocalLock = useBotStore((s) => s.toggleGroupLocalLock)
  const groupExplicitLocked = remoteLock.groupIds.includes(group.id)
  const groupInheritedLocked =
    !groupExplicitLocked && expandLockedGroupIds(groups, new Set(remoteLock.groupIds)).has(group.id)
  const [renaming, setRenaming] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const only = groups.length <= 1
  const listId = `group-${group.id}`

  return (
    <div
      className={cn(
        'group/section relative flex h-7 items-center gap-0.5 rounded-md',
        nestTarget && 'bg-accent-100/60 ring-1 ring-accent-300'
      )}
      onDragOver={onNestDragOver}
      onDrop={onNestDrop}
      onContextMenu={(event) => {
        event.preventDefault()
        setMenuOpen(true)
      }}
    >
      {renaming ? (
        <div className="flex min-w-0 flex-1 items-center px-1.5">
          <InlineEdit
            value={group.name}
            label={t('Section name')}
            maxLength={40}
            className="h-7 w-full text-[12px] font-medium"
            onCommit={(name) => renameGroup(group.id, name)}
            onDone={() => setRenaming(false)}
          />
        </div>
      ) : (
        <button
          type="button"
          draggable
          onDragStart={onNestDragStart}
          onDragEnd={onNestDragEnd}
          title={t('Drop on a section to nest under it')}
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-controls={listId}
          className="flex h-7 min-w-0 flex-1 items-center gap-1 rounded-md px-1.5 text-left text-ink-muted transition-colors hover:bg-hover hover:text-ink-secondary"
        >
          <span id={`${listId}-label`} className="truncate text-[12px] font-medium tracking-tight">
            {group.name === 'Workspace' ? t('Workspace') : group.name || t('Unallocated')}
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1 pr-0.5">
            {(groupExplicitLocked || groupInheritedLocked) && (
              <span title={t('Remote dispatch locked (local only)')} className="flex items-center">
                <Lock aria-hidden className="size-3 text-ink-muted" />
              </span>
            )}
            {collapsed && botCount > 0 && (
              <span className="text-[11px] tabular-nums opacity-70">{botCount}</span>
            )}
            <ChevronRight
              aria-hidden
              className={cn(
                'size-3.5 shrink-0 transition-transform duration-150',
                !collapsed ? 'rotate-90 opacity-0 group-hover/section:opacity-80' : 'opacity-70'
              )}
            />
          </span>
        </button>
      )}

      {!renaming && (
        <Menu open={menuOpen} onOpenChange={setMenuOpen}>
          <MenuTrigger
            aria-label={`Section actions for ${group.name}`}
            className={cn(
              'press-icon grid size-6 shrink-0 place-items-center rounded-full text-ink-muted',
              'opacity-0 group-hover/section:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100',
              'hover:bg-hover hover:text-ink data-[state=open]:bg-hover'
            )}
          >
            <MoreHorizontal className="size-3.5" />
          </MenuTrigger>
          <MenuContent align="start" side="bottom" className="min-w-44">
            <MenuItem onSelect={() => setRenaming(true)}>
              <Pencil aria-hidden /> {t('Rename')}
            </MenuItem>
            <MenuItem onSelect={() => toggleGroupLocalLock(group.id)}>
              {groupExplicitLocked ? <LockOpen aria-hidden /> : <Lock aria-hidden />}
              {groupExplicitLocked
                ? t('Unlock group from remote dispatch')
                : groupInheritedLocked
                  ? `${t('Lock group for local only')} (${t('locked via parent section')})`
                  : t('Lock group for local only')}
            </MenuItem>
            <MenuItem onSelect={() => exportGroupAccounts(group.id)}>
              <Download aria-hidden /> 导出分组账号凭证
            </MenuItem>
            <MenuItem onSelect={() => void importAccountFile(group.id)}>
              <Upload aria-hidden /> 导入账号凭证
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              danger
              disabled={only}
              onSelect={() => {
                if (!only) removeGroup(group.id)
              }}
            >
              <Trash2 aria-hidden /> {only ? t('Keep one section') : t('Delete section')}
            </MenuItem>
          </MenuContent>
        </Menu>
      )}
    </div>
  )
}

export function BotList({ mobile = false }: { mobile?: boolean } = {}) {
  const groups = useBotStore((s) => s.groups)
  const bots = useBotStore((s) => s.bots)
  const accounts = useBotStore((s) => s.accounts)
  const activity = useBotStore((s) => s.activity)
  const collapsed = useBotStore((s) => s.collapsedGroups)
  const sidebarCollapsed = useBotStore((s) => s.sidebarCollapsed)
  const selectedBotId = useBotStore((s) => s.selectedBotId)
  const messages = useBotStore((s) => s.messages)
  const selectBot = useBotStore((s) => s.selectBot)
  const toggleGroup = useBotStore((s) => s.toggleGroup)
  const addGroup = useBotStore((s) => s.addGroup)
  const reorderBot = useBotStore((s) => s.reorderBot)
  const setGroupParent = useBotStore((s) => s.setGroupParent)
  const [dragId, setDragId] = useState<string | null>(null)
  const [sectionDragId, setSectionDragId] = useState<string | null>(null)
  const [nestOver, setNestOver] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<string | null>(null)
  const [configureOpen, setConfigureOpen] = useState(false)

  // Selecting a row is also a read of that bot's pending Hark work: clear the
  // pinned "已完成 · 待我处理" entries even when the user bypasses the strip.
  // Stable so memoized rows skip re-rendering when another bot or account changes
  const handleSelectBot = useCallback(
    (botId: string): void => {
      const bot = useBotStore.getState().bots.find((item) => item.id === botId)
      if (bot?.platformId === 'hark') {
        for (const item of collectPendingProjects([bot])) {
          markProjectOpened(bot.id, item.projectId)
        }
      }
      selectBot(botId)
    },
    [selectBot]
  )

  // Usage split (HX-AIOA #906): a pure view over the real groups, never persisted.
  const [usageFilter, setUsageFilter] = useState<UsageCategory | 'all'>('all')
  const vpsHandles = useMemo(() => loadVpsAioaHandles(), [bots.length])
  const usage = useMemo(() => usageCounts(bots, accounts, messages, vpsHandles), [bots, accounts, messages, vpsHandles])
  const visibleBots = useMemo(
    () =>
      usageFilter === 'all'
        ? bots
        : bots.filter((bot) => classifyBot(bot, accounts, messages, vpsHandles) === usageFilter),
    [bots, accounts, messages, vpsHandles, usageFilter]
  )
  const filteredPinned = useMemo(() => visibleBots.filter((b) => b.pinned), [visibleBots])
  const filterBarItems: { key: UsageCategory | 'all'; label: string; count: number }[] = [
    { key: 'all', label: 'All', count: usage.total },
    { key: 'local', label: 'In use locally', count: usage.local },
    { key: 'vps', label: 'VPS only', count: usage.vps },
    { key: 'pure', label: 'Unused (clean)', count: usage.pure }
  ]
  const filterBar = (
    <div role="group" aria-label={t('Usage split')} className="sticky top-0 z-10 flex items-center gap-1 bg-sidebar/95 px-1 py-1 backdrop-blur">
      {filterBarItems.map((item) => (
        <button
          key={item.key}
          type="button"
          aria-pressed={usageFilter === item.key}
          onClick={() => setUsageFilter(item.key)}
          className={cn(
            'flex min-w-0 flex-1 items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors',
            usageFilter === item.key ? 'bg-accent-100 text-ink shadow-sm' : 'text-ink-muted hover:bg-hover hover:text-ink-secondary'
          )}
        >
          <span className="truncate">{t(item.label)}</span>
          <span className="tabular-nums opacity-70">{item.count}</span>
        </button>
      ))}
    </div>
  )

  // Always-on Grok-like section chrome — include empty sections so New section is visible.
  // Nested sections render depth-first; a collapsed section hides its whole subtree.
  const sections = useMemo(
    () =>
      treeRows(groups)
        .filter((row) => !row.ancestors.some((id) => collapsed[id]))
        .map((row) => ({
          group: row.group,
          depth: row.depth,
          bots: visibleBots.filter((b) => b.groupId === row.group.id && !b.pinned),
          subtreeBots: (() => {
            const ids = subtreeIds(groups, row.group.id)
            return visibleBots.filter((b) => ids.has(b.groupId) && !b.pinned).length
          })()
        })),
    [groups, visibleBots, collapsed]
  )
  const blockedNest = useMemo(
    () => (sectionDragId ? subtreeIds(groups, sectionDragId) : new Set<string>()),
    [groups, sectionDragId]
  )
  const endSectionDrag = (): void => {
    setSectionDragId(null)
    setNestOver(null)
  }

  // Compact Rail Mode (Grok Bot `isCollapsed`)
  if (sidebarCollapsed) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col items-center overflow-y-auto" onKeyDown={moveBetweenRows}>
        <div className="flex flex-col items-center gap-1.5 py-1">
          {filteredPinned.map((bot) => (
            <BotListItem
              key={bot.id}
              bot={bot}
              layout="collapsed"
              status={getBotStatus(bot, accounts)}
              activity={activity[bot.activeAccountId]}
              selected={bot.id === selectedBotId}
              onSelect={handleSelectBot}
            />
          ))}
          {filteredPinned.length > 0 && sections.some((s) => s.bots.length > 0) && (
            <div className="my-1 h-px w-6 rounded-full bg-ink/10" aria-hidden />
          )}
          {sections
            .filter((s) => !collapsed[s.group.id])
            .map((s, idx) => (
              <div key={s.group.id} className="flex flex-col items-center gap-1">
                {idx > 0 && s.bots.length > 0 && (
                  <div className="my-0.5 h-px w-5 rounded-full bg-ink/10" aria-hidden />
                )}
                {s.bots.map((bot) => (
                  <BotListItem
                    key={bot.id}
                    bot={bot}
                    layout="collapsed"
                    status={getBotStatus(bot, accounts)}
                    activity={activity[bot.activeAccountId]}
                    selected={bot.id === selectedBotId}
                    onSelect={handleSelectBot}
                  />
                ))}
              </div>
            ))}
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto" onKeyDown={moveBetweenRows}>
        <div className="flex flex-col gap-2.5 px-0 pt-0.5">
          {filterBar}
          {/* Grok Bot Pinned Tiles Grid (`sand-pinned-grid`) */}
          {filteredPinned.length > 0 && (
            <section aria-label={t('Pinned')} className="px-0.5 pb-1">
              <div
                className={cn(
                  'grid gap-1.5',
                  mobile
                    ? filteredPinned.length === 1
                      ? 'grid-cols-1'
                      : 'grid-cols-2'
                    : filteredPinned.length === 1
                      ? 'grid-cols-2'
                      : filteredPinned.length === 2
                        ? 'grid-cols-2'
                        : 'grid-cols-3'
                )}
              >
                {filteredPinned.map((bot) => (
                  <BotListItem
                    key={bot.id}
                    bot={bot}
                    layout="pinned"
                    status={getBotStatus(bot, accounts)}
                    activity={activity[bot.activeAccountId]}
                    selected={bot.id === selectedBotId}
                    onSelect={handleSelectBot}
                  />
                ))}
              </div>
            </section>
          )}

          {sections.map(({ group, depth, bots: groupBots, subtreeBots }) => {
            const isCollapsed = collapsed[group.id] === true
            const listId = `group-${group.id}`
            return (
              <section
                key={group.id}
                aria-labelledby={`${listId}-label`}
                style={depth > 0 ? { paddingInlineStart: depth * INDENT_PX } : undefined}
                onDragOver={(e) => dragId && e.preventDefault()}
                onDrop={(e) => {
                  if (!dragId || e.defaultPrevented) return
                  e.preventDefault()
                  reorderBot(dragId, group.id, null)
                  setDragId(null)
                  setDropAt(null)
                }}
              >
                <SectionHeader
                  group={group}
                  botCount={isCollapsed ? subtreeBots : groupBots.length}
                  collapsed={isCollapsed}
                  onToggle={() => toggleGroup(group.id)}
                  nestTarget={nestOver === group.id}
                  onNestDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData(SECTION_DRAG, group.id)
                    setSectionDragId(group.id)
                  }}
                  onNestDragEnd={endSectionDrag}
                  onNestDragOver={(e) => {
                    if (!sectionDragId || blockedNest.has(group.id)) return
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'move'
                    if (nestOver !== group.id) setNestOver(group.id)
                  }}
                  onNestDrop={(e) => {
                    const id = e.dataTransfer.getData(SECTION_DRAG)
                    if (!id) return
                    e.preventDefault()
                    setGroupParent(id, group.id)
                    endSectionDrag()
                  }}
                />
                {!isCollapsed && (
                  <ul id={listId} className="mt-0.5 flex flex-col gap-0.5">
                    {groupBots.map((bot) => (
                      <li
                        key={bot.id}
                        draggable
                        onDragStart={(e) => {
                          setDragId(bot.id)
                          e.dataTransfer.effectAllowed = 'move'
                          e.dataTransfer.setData('text/plain', bot.id)
                        }}
                        onDragEnd={() => {
                          setDragId(null)
                          setDropAt(null)
                        }}
                        onDragOver={(e) => {
                          if (!dragId) return
                          e.preventDefault()
                          setDropAt(bot.id)
                        }}
                        onDrop={(e) => {
                          e.preventDefault()
                          if (dragId) reorderBot(dragId, group.id, bot.id)
                          setDragId(null)
                          setDropAt(null)
                        }}
                        className={cn(
                          'relative',
                          dragId === bot.id && 'opacity-40',
                          dropAt === bot.id &&
                            dragId !== bot.id &&
                            'before:absolute before:inset-x-2 before:-top-px before:h-0.5 before:rounded-full before:bg-accent-500'
                        )}
                      >
                        <BotListItem
                          bot={bot}
                          layout="expanded"
                          status={getBotStatus(bot, accounts)}
                          activity={activity[bot.activeAccountId]}
                          selected={bot.id === selectedBotId}
                          onSelect={handleSelectBot}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )
          })}
        </div>
      </div>

      <div className="mt-auto flex shrink-0 flex-col gap-0.5 border-t border-ink/[0.06] px-1 pt-2 pb-1">
        <button
          type="button"
          onClick={() => addGroup()}
          className="press flex h-7 w-full items-center gap-2 rounded-lg px-2 text-[12px] font-medium text-ink-muted transition-colors hover:bg-hover hover:text-ink-secondary"
        >
          <FolderPlus className="size-3.5" aria-hidden />
          {t('New section')}
        </button>
        <button
          type="button"
          onClick={() => setConfigureOpen(true)}
          className="press flex h-7 w-full items-center gap-2 rounded-lg px-2 text-[12px] font-medium text-ink-muted transition-colors hover:bg-hover hover:text-ink-secondary"
        >
          <Settings2 className="size-3.5" aria-hidden />
          {t('Configure sections')}
        </button>
      </div>

      <ConfigureSectionsDialog open={configureOpen} onOpenChange={setConfigureOpen} />
    </div>
  )
}
