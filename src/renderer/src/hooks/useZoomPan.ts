import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject
} from 'react'

export interface ZoomPanView {
  /** 1 = the image fitted inside the stage. */
  scale: number
  /** Translation in CSS pixels, relative to the stage's top-left corner. */
  x: number
  y: number
}

export interface ZoomFitBox {
  width: number
  height: number
  stageWidth: number
  stageHeight: number
}

export interface ZoomPanController {
  stageRef: RefObject<HTMLDivElement | null>
  imgRef: RefObject<HTMLImageElement | null>
  view: ZoomPanView
  percent: number
  dragging: boolean
  pannable: boolean
  canZoomIn: boolean
  canZoomOut: boolean
  imageStyle: CSSProperties
  setNaturalSize: (width: number, height: number) => void
  onImageLoad: (event: { currentTarget: HTMLImageElement }) => void
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void
  onDoubleClick: (event: ReactMouseEvent<HTMLDivElement>) => void
  consumeDragClick: () => boolean
  zoomIn: (anchor?: { x: number; y: number }) => void
  zoomOut: (anchor?: { x: number; y: number }) => void
  zoomTo: (scale: number, anchor?: { x: number; y: number }) => void
  reset: () => void
  panBy: (dx: number, dy: number) => void
}

export interface UseZoomPanOptions {
  src: string
  minScale?: number
  maxScale?: number
  /** always = wheel zooms; modifier = Ctrl/Cmd + wheel only. */
  wheel?: 'always' | 'modifier' | 'none'
  doubleClickScale?: number
}

/** Fit the image inside the stage without upscaling images smaller than it. */
export function fitImageSize(
  naturalWidth: number,
  naturalHeight: number,
  stageWidth: number,
  stageHeight: number
): { width: number; height: number } {
  if (naturalWidth <= 0 || naturalHeight <= 0 || stageWidth <= 0 || stageHeight <= 0) {
    return { width: 0, height: 0 }
  }
  const fit = Math.min(1, stageWidth / naturalWidth, stageHeight / naturalHeight)
  return { width: naturalWidth * fit, height: naturalHeight * fit }
}

/**
 * Keep the scaled image inside its stage: when one dimension overflows, its
 * edge may stop at the stage edge; when it does not overflow, it is centered.
 * This is what guarantees every corner is reachable by dragging.
 */
export function clampZoomPan(x: number, y: number, scale: number, box: ZoomFitBox): { x: number; y: number } {
  const width = box.width * scale
  const height = box.height * scale
  return {
    x:
      width <= box.stageWidth
        ? (box.stageWidth - width) / 2
        : Math.min(0, Math.max(box.stageWidth - width, x)),
    y:
      height <= box.stageHeight
        ? (box.stageHeight - height) / 2
        : Math.min(0, Math.max(box.stageHeight - height, y))
  }
}

const EPSILON = 0.001

export function useZoomPan({
  src,
  minScale = 1,
  maxScale = 8,
  wheel = 'always',
  doubleClickScale = 2.5
}: UseZoomPanOptions): ZoomPanController {
  const stageRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const [stage, setStage] = useState({ width: 0, height: 0 })
  const [natural, setNatural] = useState({ width: 0, height: 0 })
  const [view, setView] = useState<ZoomPanView>({ scale: 1, x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)

  const viewRef = useRef(view)
  viewRef.current = view
  const naturalRef = useRef(natural)
  naturalRef.current = natural
  const movedRef = useRef(false)
  const pointersRef = useRef(new Map<number, { x: number; y: number }>())
  const dragRef = useRef<{
    id: number
    startX: number
    startY: number
    originX: number
    originY: number
  } | null>(null)
  const pinchRef = useRef<{
    startDistance: number
    startScale: number
    worldX: number
    worldY: number
  } | null>(null)

  const measure = useCallback((): ZoomFitBox | null => {
    const el = stageRef.current
    const stageWidth = el?.clientWidth ?? 0
    const stageHeight = el?.clientHeight ?? 0
    const { width, height } = fitImageSize(
      naturalRef.current.width,
      naturalRef.current.height,
      stageWidth,
      stageHeight
    )
    if (!width || !height) return null
    return { width, height, stageWidth, stageHeight }
  }, [])

  const applyScale = useCallback(
    (nextScale: number | ((prev: number) => number), anchor?: { x: number; y: number }) => {
      setView((prev) => {
        const box = measure()
        if (!box) return prev
        const requested = typeof nextScale === 'function' ? nextScale(prev.scale) : nextScale
        const scale = Math.min(maxScale, Math.max(minScale, requested))
        if (Math.abs(scale - prev.scale) < EPSILON) return prev
        const ax = anchor?.x ?? box.stageWidth / 2
        const ay = anchor?.y ?? box.stageHeight / 2
        const ratio = scale / prev.scale
        const clamped = clampZoomPan(ax - (ax - prev.x) * ratio, ay - (ay - prev.y) * ratio, scale, box)
        return { scale, x: clamped.x, y: clamped.y }
      })
    },
    [maxScale, measure, minScale]
  )

  const zoomIn = useCallback((anchor?: { x: number; y: number }) => applyScale((scale) => scale * 1.25, anchor), [applyScale])
  const zoomOut = useCallback((anchor?: { x: number; y: number }) => applyScale((scale) => scale / 1.25, anchor), [applyScale])
  const zoomTo = useCallback((scale: number, anchor?: { x: number; y: number }) => applyScale(scale, anchor), [applyScale])

  const reset = useCallback(() => {
    setView(() => {
      const box = measure()
      if (!box) return { scale: 1, x: 0, y: 0 }
      return { scale: 1, x: (box.stageWidth - box.width) / 2, y: (box.stageHeight - box.height) / 2 }
    })
  }, [measure])

  const panBy = useCallback(
    (dx: number, dy: number) => {
      setView((prev) => {
        const box = measure()
        if (!box) return prev
        const clamped = clampZoomPan(prev.x + dx, prev.y + dy, prev.scale, box)
        return { ...prev, x: clamped.x, y: clamped.y }
      })
    },
    [measure]
  )

  const setNaturalSize = useCallback((width: number, height: number) => {
    setNatural((prev) => (prev.width === width && prev.height === height ? prev : { width, height }))
  }, [])

  const onImageLoad = useCallback(
    (event: { currentTarget: HTMLImageElement }) => {
      setNaturalSize(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)
    },
    [setNaturalSize]
  )

  // Start from the fitted state whenever the source changes.
  useEffect(() => {
    setNatural({ width: 0, height: 0 })
    setView({ scale: 1, x: 0, y: 0 })
  }, [src])

  // Watch the stage so fullscreen resizes and inline pane swaps recenter correctly.
  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const measureStage = () => setStage({ width: el.clientWidth, height: el.clientHeight })
    measureStage()
    const observer = new ResizeObserver(measureStage)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    setView((prev) => {
      const box = measure()
      if (!box) return prev
      const clamped = clampZoomPan(prev.x, prev.y, prev.scale, box)
      if (Math.abs(clamped.x - prev.x) < EPSILON && Math.abs(clamped.y - prev.y) < EPSILON) return prev
      return { ...prev, x: clamped.x, y: clamped.y }
    })
  }, [measure, natural.height, natural.width, stage.height, stage.width])

  // If the browser finished loading before React attached onLoad, pick the size up.
  useEffect(() => {
    const img = imgRef.current
    if (img?.complete && img.naturalWidth > 0) setNaturalSize(img.naturalWidth, img.naturalHeight)
  }, [setNaturalSize, src])

  useEffect(() => {
    const el = stageRef.current
    if (!el || wheel === 'none') return
    const onWheel = (event: WheelEvent) => {
      if (wheel === 'modifier' && !event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      const rect = el.getBoundingClientRect()
      const factor = Math.exp(-event.deltaY * 0.0015)
      applyScale((scale) => scale * factor, {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [applyScale, wheel])

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const el = stageRef.current
    if (!el) return
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (event.pointerType !== 'touch') movedRef.current = false

    if (event.pointerType === 'touch' && pointersRef.current.size === 2) {
      const points = Array.from(pointersRef.current.values())
      const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y)
      const rect = el.getBoundingClientRect()
      const midX = (points[0].x + points[1].x) / 2 - rect.left
      const midY = (points[0].y + points[1].y) / 2 - rect.top
      const current = viewRef.current
      pinchRef.current = {
        startDistance: Math.max(1, distance),
        startScale: current.scale,
        worldX: (midX - current.x) / current.scale,
        worldY: (midY - current.y) / current.scale
      }
      dragRef.current = null
      setDragging(true)
      return
    }

    if (viewRef.current.scale <= minScale + EPSILON) return
    dragRef.current = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: viewRef.current.x,
      originY: viewRef.current.y
    }
    movedRef.current = false
    setDragging(true)
    try {
      el.setPointerCapture(event.pointerId)
    } catch {
      /* pointer capture is best-effort */
    }
  }, [minScale])

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!pointersRef.current.has(event.pointerId)) return
      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
      const box = measure()
      if (!box) return

      const pinch = pinchRef.current
      if (pinch && pointersRef.current.size >= 2) {
        const points = Array.from(pointersRef.current.values())
        const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y)
        const scale = Math.min(maxScale, Math.max(minScale, pinch.startScale * (distance / pinch.startDistance)))
        const rect = stageRef.current?.getBoundingClientRect()
        if (!rect) return
        const midX = (points[0].x + points[1].x) / 2 - rect.left
        const midY = (points[0].y + points[1].y) / 2 - rect.top
        const clamped = clampZoomPan(midX - pinch.worldX * scale, midY - pinch.worldY * scale, scale, box)
        movedRef.current = true
        setView({ scale, x: clamped.x, y: clamped.y })
        return
      }

      const drag = dragRef.current
      if (!drag || drag.id !== event.pointerId) return
      const dx = event.clientX - drag.startX
      const dy = event.clientY - drag.startY
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) movedRef.current = true
      const clamped = clampZoomPan(drag.originX + dx, drag.originY + dy, viewRef.current.scale, box)
      setView({ ...viewRef.current, x: clamped.x, y: clamped.y })
    },
    [maxScale, measure, minScale]
  )

  const endPointer = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(event.pointerId)
    if (pinchRef.current) {
      pinchRef.current = null
      setDragging(false)
      return
    }
    if (dragRef.current?.id === event.pointerId) {
      dragRef.current = null
      setDragging(false)
    }
  }, [])

  const onDoubleClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      event.preventDefault()
      const box = measure()
      if (!box) return
      const rect = stageRef.current?.getBoundingClientRect()
      if (viewRef.current.scale > minScale + EPSILON) {
        reset()
        return
      }
      applyScale(doubleClickScale, {
        x: event.clientX - (rect?.left ?? 0),
        y: event.clientY - (rect?.top ?? 0)
      })
    },
    [applyScale, doubleClickScale, measure, minScale, reset]
  )

  const consumeDragClick = useCallback(() => {
    if (!movedRef.current) return false
    movedRef.current = false
    return true
  }, [])

  const box = measure()
  const pannable = view.scale > minScale + EPSILON
  const imageStyle: CSSProperties = box
    ? {
        width: box.width,
        height: box.height,
        transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})`,
        transformOrigin: '0 0'
      }
    : { opacity: 0 }

  return {
    stageRef,
    imgRef,
    view,
    percent: Math.round(view.scale * 100),
    dragging,
    pannable,
    canZoomIn: view.scale < maxScale - EPSILON,
    canZoomOut: view.scale > minScale + EPSILON,
    imageStyle,
    setNaturalSize,
    onImageLoad,
    onPointerDown,
    onPointerMove,
    onPointerUp: endPointer,
    onDoubleClick,
    consumeDragClick,
    zoomIn,
    zoomOut,
    zoomTo,
    reset,
    panBy
  }
}
