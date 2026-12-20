import { useState, type DragEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronUp, GripVertical } from 'lucide-react'
import { IconButton } from '@/components/ui/IconButton'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/cn'
import { useBotStore } from '@/store/botStore'
import type { BotGroup } from '@/types'

const DRAG_TYPE = 'application/x-botark-group'

/**
 * Native HTML5 drag for a list of sections. The grip is the drag source so
 * inputs in the row stay selectable; the whole row is the drop target. A drop
 * moves the dragged section into the hovered row's slot.
 */
function useGroupDrag(groups: BotGroup[]) {
  const moveGroup = useBotStore((s) => s.moveGroup)
  const [dragId, setDragId] = useState<string | null>(null)
  const [over, setOver] = useState<{ index: number; below: boolean } | null>(null)

  const reset = (): void => {
    setDragId(null)
    setOver(null)
  }

  const handleProps = (groupId: string) => ({
    draggable: true,
    onDragStart: (event: DragEvent<HTMLElement>) => {
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData(DRAG_TYPE, groupId)
      const row = event.currentTarget.closest('li')
      if (row) event.dataTransfer.setDragImage(row, 16, row.clientHeight / 2)
      setDragId(groupId)
    },
    onDragEnd: reset
  })

  const fromIndex = dragId ? groups.findIndex((group) => group.id === dragId) : -1

  const rowProps = (index: number) => ({
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!event.dataTransfer.types.includes(DRAG_TYPE)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      const below = fromIndex >= 0 && fromIndex < index
      if (over?.index !== index || over.below !== below) setOver({ index, below })
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      const id = event.dataTransfer.getData(DRAG_TYPE)
      if (!id) return
      event.preventDefault()
      moveGroup(id, index)
      reset()
    }
  })

  /** Row classes: the dragged row dims, the target shows where it lands. */
  const rowClass = (groupId: string, index: number): string =>
    cn(
      'relative',
      dragId === groupId && 'opacity-45',
      over?.index === index &&
        dragId !== groupId &&
        (over.below
          ? 'after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-accent-600'
          : 'before:absolute before:inset-x-2 before:-top-px before:h-0.5 before:rounded-full before:bg-accent-600')
    )

  return { handleProps, rowProps, rowClass }
}

interface GroupReorderListProps {
  className?: string
  rowClassName?: string
  /** One row's content; `controls` is the grip and move buttons to place in it. */
  renderRow: (group: BotGroup, controls: ReactNode) => ReactNode
}

/** The sections in sidebar order, reorderable by drag or by the move buttons. */
export function GroupReorderList({ className, rowClassName, renderRow }: GroupReorderListProps) {
  const groups = useBotStore((s) => s.groups)
  const drag = useGroupDrag(groups)
  return (
    <ul className={className}>
      {groups.map((group, index) => (
        <li key={group.id} className={cn(rowClassName, drag.rowClass(group.id, index))} {...drag.rowProps(index)}>
          {renderRow(
            group,
            <GroupOrderControls
              groupId={group.id}
              name={group.name}
              index={index}
              count={groups.length}
              handle={drag.handleProps(group.id)}
            />
          )}
        </li>
      ))}
    </ul>
  )
}

interface GroupOrderControlsProps {
  groupId: string
  name: string
  index: number
  count: number
  handle: ReturnType<ReturnType<typeof useGroupDrag>['handleProps']>
}

/** Grip plus move up / move down buttons, the keyboard and touch path for reordering. */
function GroupOrderControls({ groupId, name, index, count, handle }: GroupOrderControlsProps) {
  const t = useT()
  const moveGroup = useBotStore((s) => s.moveGroup)
  return (
    <div className="flex shrink-0 items-center">
      <span
        {...handle}
        title={t('Drag to reorder')}
        aria-hidden
        className="no-drag flex size-7 cursor-grab items-center justify-center rounded-md text-ink-muted hover:bg-hover hover:text-ink active:cursor-grabbing [&_svg]:size-4"
      >
        <GripVertical />
      </span>
      <IconButton
        size="sm"
        label={t('Move {name} up', { name })}
        disabled={index === 0}
        onClick={() => moveGroup(groupId, index - 1)}
      >
        <ChevronUp />
      </IconButton>
      <IconButton
        size="sm"
        label={t('Move {name} down', { name })}
        disabled={index >= count - 1}
        onClick={() => moveGroup(groupId, index + 1)}
      >
        <ChevronDown />
      </IconButton>
    </div>
  )
}
