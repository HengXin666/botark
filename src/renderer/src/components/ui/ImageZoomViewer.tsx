import { useEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X, ZoomIn, ZoomOut } from 'lucide-react'
import { useZoomPan } from '@/hooks/useZoomPan'
import { ZoomPanStage } from './ZoomPanStage'

const controlClass =
  'grid size-8 place-items-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25 disabled:cursor-default disabled:opacity-35'

/** Fullscreen image viewer with anchored wheel zoom, drag panning and edge clamping. */
export function ImageZoomViewer({
  src,
  alt,
  filename,
  onClose,
  actions
}: {
  src: string
  alt: string
  filename: string
  onClose: () => void
  actions?: ReactNode
}) {
  const controller = useZoomPan({ src, wheel: 'always', minScale: 1, maxScale: 8, doubleClickScale: 2.5 })
  const { zoomIn, zoomOut, reset, panBy } = controller

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      } else if (event.key === '+' || event.key === '=') {
        event.preventDefault()
        zoomIn()
      } else if (event.key === '-') {
        event.preventDefault()
        zoomOut()
      } else if (event.key === '0') {
        event.preventDefault()
        reset()
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        panBy(72, 0)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        panBy(-72, 0)
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        panBy(0, 72)
      } else if (event.key === 'ArrowDown') {
        event.preventDefault()
        panBy(0, -72)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, panBy, reset, zoomIn, zoomOut])

  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [])

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/85 text-white backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      data-image-zoom-viewer
      data-zoom-percent={controller.percent}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6"
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <span className="min-w-0 truncate text-[13px] font-medium text-white/90" title={filename}>
          {filename}
        </span>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => zoomOut()}
            disabled={!controller.canZoomOut}
            title="缩小 (-)"
            aria-label="缩小"
            className={controlClass}
          >
            <ZoomOut className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => reset()}
            title="重置为适应窗口 (0)"
            aria-label={`当前缩放 ${controller.percent}%，点击重置`}
            className="min-w-14 rounded-full bg-white/15 px-2.5 py-1 text-[11.5px] font-medium tabular-nums text-white transition-colors hover:bg-white/25"
          >
            {controller.percent}%
          </button>
          <button
            type="button"
            onClick={() => zoomIn()}
            disabled={!controller.canZoomIn}
            title="放大 (+)"
            aria-label="放大"
            className={controlClass}
          >
            <ZoomIn className="size-3.5" />
          </button>
          {actions}
          <button
            type="button"
            aria-label="关闭预览"
            title="关闭 (Esc)"
            onClick={onClose}
            className={controlClass}
          >
            <X className="size-4" />
          </button>
        </div>
      </div>

      <ZoomPanStage
        src={src}
        alt={alt}
        controller={controller}
        className="min-h-0 flex-1"
        onBackgroundClick={onClose}
      />

      <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
        <span className="rounded-full bg-black/45 px-3 py-1 text-[11px] text-white/75">
          滚轮缩放 · 拖拽移动 · 双击放大/还原
        </span>
      </div>
    </div>,
    document.body
  )
}
