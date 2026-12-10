import { describe, expect, it } from 'vitest'
import { clampZoomPan, fitImageSize } from './useZoomPan'

describe('fitImageSize', () => {
  it('fits a large image inside the stage', () => {
    expect(fitImageSize(2400, 1600, 1200, 800)).toEqual({ width: 1200, height: 800 })
  })

  it('does not upscale a small image', () => {
    expect(fitImageSize(300, 200, 1200, 800)).toEqual({ width: 300, height: 200 })
  })
})

describe('clampZoomPan', () => {
  const box = { width: 100, height: 100, stageWidth: 300, stageHeight: 200 }

  it('centers an image smaller than the stage', () => {
    expect(clampZoomPan(0, 0, 1, box)).toEqual({ x: 100, y: 50 })
  })

  it('allows the left and top edges to stop at the stage edge', () => {
    const at = clampZoomPan(-9999, -9999, 4, box)
    expect(at).toEqual({ x: -100, y: -200 })
  })

  it('allows the right and bottom edges to stop at the stage edge', () => {
    const at = clampZoomPan(9999, 9999, 4, box)
    expect(at).toEqual({ x: 0, y: 0 })
  })

  it('centers a dimension that still fits after zooming', () => {
    expect(clampZoomPan(-9999, -9999, 2, box)).toEqual({ x: 50, y: 0 })
  })
})
