import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, Loader2 } from 'lucide-react'
import { BotAvatar } from '@/components/ui/Avatar'
import { cn } from '@/lib/cn'
import { formatDayLabel, isSameDay } from '@/lib/format'
import type { MessageHistoryState } from '@/lib/messageHistory'
import type { Bot, BotAccount, ChatMessage } from '@/types'
import { MessageBubble } from './MessageBubble'
import { TypingIndicator } from './TypingIndicator'
import { t } from '@/lib/i18n'

interface MessageListProps {
  bot: Bot
  messages: ChatMessage[]
  accounts: BotAccount[]
  typing: boolean
  onRetry: (messageId: string) => void
  /** Older-message pager for platforms that expose one (Hark). */
  history: MessageHistoryState
  onLoadOlder: () => void
}

/** Messages closer than this (same sender & account) render as one run. */
const RUN_GAP_MS = 5 * 60 * 1000
/** Auto-scroll only if the reader is already near the bottom. */
const STICKY_THRESHOLD_PX = 120
/** Pull the next older page when the reader reaches this close to the top. */
const LOAD_OLDER_THRESHOLD_PX = 80

function sameRun(a: ChatMessage | undefined, b: ChatMessage | undefined): boolean {
  return (
    !!a &&
    !!b &&
    a.role === b.role &&
    a.accountId === b.accountId &&
    Math.abs(b.createdAt - a.createdAt) < RUN_GAP_MS &&
    isSameDay(a.createdAt, b.createdAt)
  )
}

export function MessageList({ bot, messages, accounts, typing, onRetry, history, onLoadOlder }: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const lastBotId = useRef<string | null>(null)
  // Scroll position captured when an older page starts loading, so prepending
  // messages above the viewport does not make the reader jump backwards.
  const prependAnchor = useRef<{ firstId: string | null; height: number; top: number } | null>(null)

  const accountNames = new Map(accounts.map((a) => [a.id, a.displayName]))
  const showAccount = bot.accountIds.length > 1
  const lastMessage = messages[messages.length - 1]

  // Jump to the bottom when switching bots; follow new messages when pinned.
  // Do NOT depend on lastMessage.text here: one smooth scroll per streaming
  // token repeatedly cancels itself and forces a layout on every token.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const anchor = prependAnchor.current
    if (anchor) {
      const firstId = messages[0]?.id ?? null
      if (firstId !== anchor.firstId) {
        // Older messages were inserted above the viewport: keep the same
        // bubble under the reader's eyes instead of showing an earlier page.
        el.scrollTop = anchor.top + (el.scrollHeight - anchor.height)
        prependAnchor.current = null
        lastBotId.current = bot.id
        return
      }
      if (!history.loading) prependAnchor.current = null
    }
    const switched = lastBotId.current !== bot.id
    lastBotId.current = bot.id
    if (switched || stickToBottom.current || lastMessage?.role === 'user') {
      el.scrollTo({ top: el.scrollHeight, behavior: switched ? 'instant' : 'smooth' })
    }
  }, [bot.id, messages.length, lastMessage?.role, typing, history.loading])

  // While text streams into the last bubble, follow it with a plain scrollTop
  // update coalesced to one per animation frame; no smooth-scroll restarts and
  // no synchronous layout reads inside React's render/commit path.
  const followFrame = useRef<number | null>(null)
  useEffect(() => {
    if (!stickToBottom.current) return
    if (followFrame.current !== null) return
    followFrame.current = requestAnimationFrame(() => {
      followFrame.current = null
      const el = scrollRef.current
      if (el) el.scrollTop = el.scrollHeight
    })
  }, [lastMessage?.text])
  useEffect(() => () => {
    if (followFrame.current !== null) cancelAnimationFrame(followFrame.current)
  }, [])

  // Scrolled up: offer a way back down, and count replies that arrive meanwhile.
  const [away, setAway] = useState(false)
  const [unseen, setUnseen] = useState(0)
  const seenCount = useRef(messages.length)
  const firstMessageId = useRef<string | null>(messages[0]?.id ?? null)

  useEffect(() => {
    setAway(false)
    setUnseen(0)
    seenCount.current = messages.length
    firstMessageId.current = messages[0]?.id ?? null
  }, [bot.id])

  useEffect(() => {
    const firstId = messages[0]?.id ?? null
    const prepended = firstId !== firstMessageId.current
    firstMessageId.current = firstId
    const added = messages.length - seenCount.current
    seenCount.current = messages.length
    // Loading an older page grows the list at the top; those are not unseen replies.
    if (!prepended && added > 0 && !stickToBottom.current && lastMessage?.role === 'bot') {
      setUnseen((n) => n + added)
    }
  }, [messages.length, lastMessage?.role])

  const jumpToLatest = () => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
    setUnseen(0)
  }

  const requestOlder = () => {
    const el = scrollRef.current
    if (!el || !history.hasMore || history.loading) return
    prependAnchor.current = {
      firstId: messages[0]?.id ?? null,
      height: el.scrollHeight,
      top: el.scrollTop
    }
    onLoadOlder()
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
    <div
      ref={scrollRef}
      onScroll={(event) => {
        const el = event.currentTarget
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICKY_THRESHOLD_PX
        stickToBottom.current = atBottom
        setAway(!atBottom)
        if (atBottom) setUnseen(0)
        else if (el.scrollTop < LOAD_OLDER_THRESHOLD_PX) requestOlder()
      }}
      className="min-h-0 flex-1 overflow-y-auto"
    >
      <ol className="mx-auto flex max-w-[860px] flex-col px-8 py-6" aria-label={`Conversation with ${bot.name}`}>
        {history.hasMore && (
          <li className="mb-3 flex justify-center" aria-live="polite">
            {history.loading ? (
              <span className="flex items-center gap-1.5 text-caption text-ink-muted">
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                {t('Loading earlier messages…')}
              </span>
            ) : history.error ? (
              <button
                type="button"
                onClick={requestOlder}
                className="press rounded-full border-[0.5px] border-line-strong bg-main px-3 py-1 text-caption text-ink-secondary hover:text-ink"
              >
                {t('Could not load earlier messages. Tap to retry.')}
              </button>
            ) : (
              <button
                type="button"
                onClick={requestOlder}
                className="press rounded-full border-[0.5px] border-line-strong bg-main px-3 py-1 text-caption text-ink-secondary hover:text-ink"
              >
                {t('Load earlier messages')}
              </button>
            )}
          </li>
        )}
        {messages.map((message, index) => {
          const prev = messages[index - 1]
          const next = messages[index + 1]
          const newDay = !prev || !isSameDay(prev.createdAt, message.createdAt)
          const isFirstInRun = !sameRun(prev, message)
          const isLastInRun = !sameRun(message, next)
          const isBot = message.role === 'bot'

          return (
            <Fragment key={message.id}>
              {newDay && (
                <li className="my-5 flex items-center justify-center gap-3 text-caption text-ink-muted first:mt-0" role="separator">
                  {formatDayLabel(message.createdAt)}
                </li>
              )}
              <li className={cn('group/msg', isFirstInRun && !newDay ? 'mt-3' : 'mt-1')}>
                <div className="flex items-start gap-2.5">
                  {isBot && (
                    <span className="mt-0.5 w-7 shrink-0">
                      {isFirstInRun && (
                        <BotAvatar
                          emoji={bot.emoji}
                          seed={bot.id}
                          avatar={bot.avatar}
                          avatarShape={bot.avatarShape}
                          avatarColor={bot.avatarColor}
                          platformId={bot.platformId}
                          size="sm"
                        />
                      )}
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <MessageBubble
                      message={message}
                      isFirstInRun={isFirstInRun}
                      isLastInRun={isLastInRun}
                      accountLabel={showAccount ? accountNames.get(message.accountId) : undefined}
                      onRetry={onRetry}
                    />
                  </div>
                </div>
              </li>
            </Fragment>
          )
        })}
        {typing && (
          <li className="mt-4">
            <TypingIndicator bot={bot} />
          </li>
        )}
      </ol>
    </div>
      {away && (
        <button
          type="button"
          onClick={jumpToLatest}
          aria-label={unseen > 0 ? `${unseen} new ${unseen === 1 ? 'message' : 'messages'}` : t('Jump to latest')}
          className={cn(
            'press absolute bottom-3 left-1/2 flex h-8 -translate-x-1/2 animate-pop-lift items-center gap-1.5 rounded-full shadow-float',
            unseen > 0
              ? 'bg-accent-600 px-3 text-[13px] text-white hover:bg-accent-700'
              : 'w-8 justify-center border-[0.5px] border-line-strong bg-main text-ink-secondary hover:text-ink'
          )}
        >
          <ArrowDown className="size-4" aria-hidden />
          {unseen > 0 && <span className="tabular-nums">{unseen > 1 ? `${t('{n} new messages', { n: unseen })}` : t('New message')}</span>}
        </button>
      )}
    </div>
  )
}
