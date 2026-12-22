import { useMemo, useState, type DragEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronUp, GripVertical } from 'lucide-react'
import { IconButton } from '@/components/ui/IconButton'
import { Select } from '@/components/ui/Select'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/cn'
import { useBotStore } from '@/store/botStore'
import { childrenOf, subtreeIds, treeRows, type TreeRow } from '@shared/groupTree'
import type { BotGroup } from '@/types'

const DRAG_TYPE = 'application/x-botark-group'
const TOP_LEVEL = '__top__'
const INDENT_PX = 16

/**
 * Native HTML5 drag for the section tree. The grip is the drag source so
 * inputs in the row stay selectable; the whole row is the drop target. A drop
 * puts the dragged section into the hovered row's sibling list at that slot,
 * so dragging across levels also changes its parent.
 */
function useGroupDrag(rows: TreeRow<BotGroup>[]) {
  const placeGroupBeside = useBotStore((s) => s.placeGroupBeside)
  const groups = useBotStore((s) => s.groups)
  const [dragId, setDragId] = useState<string | null>(null)
  const [over, setOver] = useState<{ index: number; below: boolean } | null>(null)
  const blocked = useMemo(() => (dragId ? subtreeIds(groups, dragId) : new Set<string>()), [groups, dragId])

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

  const fromIndex = dragId ? rows.findIndex((row) => row.group.id === dragId) : -1

  const rowProps = (index: number) => ({
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!event.dataTransfer.types.includes(DRAG_TYPE)) return
      // A section cannot land inside its own subtree.
      if (dragId && blocked.has(rows[index]!.group.id) && rows[index]!.group.id !== dragId) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      const below = fromIndex >= 0 && fromIndex < index
      if (over?.index !== index || over.below !== below) setOver({ index, below })
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      const id = event.dataTransfer.getData(DRAG_TYPE)
      if (!id) return
      event.preventDefault()
      placeGroupBeside(id, rows[index]!.group.id, fromIndex >= 0 && fromIndex < index)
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
  /** One row's content; `controls` is the indent, grip and move buttons to place first in it. */
  renderRow: (group: BotGroup, controls: ReactNode, depth: number) => ReactNode
}

/** The sections as a tree in sidebar order, reorderable by drag or by the move buttons. */
export function GroupReorderList({ className, rowClassName, renderRow }: GroupReorderListProps) {
  const groups = useBotStore((s) => s.groups)
  const rows = useMemo(() => treeRows(groups), [groups])
  const drag = useGroupDrag(rows)
  return (
    <ul className={className}>
      {rows.map((row, index) => {
        const { group, depth } = row
        const siblings = childrenOf(groups, row.ancestors[row.ancestors.length - 1] ?? null)
        const at = siblings.findIndex((sibling) => sibling.id === group.id)
        return (
          <li key={group.id} className={cn(rowClassName, drag.rowClass(group.id, index))} {...drag.rowProps(index)}>
            {renderRow(
              group,
              <GroupOrderControls
                groupId={group.id}
                name={group.name}
                depth={depth}
                first={at <= 0}
                last={at >= siblings.length - 1}
                handle={drag.handleProps(group.id)}
              />,
              depth
            )}
          </li>
        )
      })}
    </ul>
  )
}

interface GroupOrderControlsProps {
  groupId: string
  name: string
  depth: number
  first: boolean
  last: boolean
  handle: ReturnType<ReturnType<typeof useGroupDrag>['handleProps']>
}

/** Indent, grip plus move up / move down among siblings, the keyboard and touch path for reordering. */
function GroupOrderControls({ groupId, name, depth, first, last, handle }: GroupOrderControlsProps) {
  const t = useT()
  const moveGroupAmongSiblings = useBotStore((s) => s.moveGroupAmongSiblings)
  return (
    <div className="flex shrink-0 items-center">
      {depth > 0 && <span aria-hidden className="shrink-0" style={{ width: depth * INDENT_PX }} />}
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
        disabled={first}
        onClick={() => moveGroupAmongSiblings(groupId, -1)}
      >
        <ChevronUp />
      </IconButton>
      <IconButton
        size="sm"
        label={t('Move {name} down', { name })}
        disabled={last}
        onClick={() => moveGroupAmongSiblings(groupId, 1)}
      >
        <ChevronDown />
      </IconButton>
    </div>
  )
}

/** Pick a section's parent; the section itself and everything under it are not offered. */
export function GroupParentSelect({ group, className }: { group: BotGroup; className?: string }) {
  const t = useT()
  const groups = useBotStore((s) => s.groups)
  const setGroupParent = useBotStore((s) => s.setGroupParent)
  const options = useMemo(() => {
    const blocked = subtreeIds(groups, group.id)
    return [
      { value: TOP_LEVEL, label: t('Top level') },
      ...treeRows(groups)
        .filter((row) => !blocked.has(row.group.id))
        .map((row) => ({ value: row.group.id, label: `${'\u3000'.repeat(row.depth)}${row.group.name}` }))
    ]
  }, [groups, group.id, t])
  const current = group.parentId && groups.some((g) => g.id === group.parentId) ? group.parentId : TOP_LEVEL
  return (
    <Select
      size="xs"
      variant="pill"
      value={current}
      options={options}
      aria-label={t('Parent section for {name}', { name: group.name })}
      title={t('Parent section')}
      className={className}
      onValueChange={(value) => setGroupParent(group.id, value === TOP_LEVEL ? null : value)}
    />
  )
}
