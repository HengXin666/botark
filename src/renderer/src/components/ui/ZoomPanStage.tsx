import { cn } from '@/lib/cn'
import type { ZoomPanController } from '@/hooks/useZoomPan'

/**
 * The interactive image surface shared by the fullscreen lightbox and inline
 * document previews. The image is positioned in the stage's coordinate space
 * and transformed by the controller, so panning changes its actual on-screen
 * position rather than relying on scrollbars.
 */
export function ZoomPanStage({
  src,
  alt,
  controller,
  className,
  onBackgroundClick
}: {
  src: string
  alt: string
  controller: ZoomPanController
  className?: string
  onBackgroundClick?: () => void
}) {
  return (
    <div
      ref={controller.stageRef}
      data-image-zoom-stage
      data-zoom-scale={controller.view.scale.toFixed(3)}
      data-zoom-x={Math.round(controller.view.x)}
      data-zoom-y={Math.round(controller.view.y)}
      className={cn(
        'relative overflow-hidden touch-none select-none',
        controller.pannable
          ? controller.dragging
            ? 'cursor-grabbing'
            : 'cursor-grab'
          : 'cursor-zoom-in',
        className
      )}
      onPointerDown={controller.onPointerDown}
      onPointerMove={controller.onPointerMove}
      onPointerUp={controller.onPointerUp}
      onPointerCancel={controller.onPointerUp}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        if (controller.consumeDragClick()) return
        onBackgroundClick?.()
      }}
      onDoubleClick={controller.onDoubleClick}
      onDragStart={(event) => event.preventDefault()}
    >
      <img
        ref={controller.imgRef}
        src={src}
        alt={alt}
        draggable={false}
        onLoad={controller.onImageLoad}
        style={controller.imageStyle}
        className="absolute top-0 left-0 max-h-none max-w-none select-none"
      />
    </div>
  )
}
