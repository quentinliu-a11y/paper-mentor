// Geometry for handwriting: turning recorded pen points into a filled outline
// whose width follows pressure, and testing whether the eraser touches a stroke.
import { getStroke, type StrokeOptions } from 'perfect-freehand'
import type { InkStroke } from './types.ts'

/**
 * Light pen pressure is reported as very small numbers by most tablets.
 * This curve lifts the low end so a normal writing touch gives a normal line
 * and only a deliberately light touch gives a hairline.
 */
const pressureCurve = (p: number): number => Math.pow(Math.min(1, Math.max(0, p)), 0.7)

function outlineOptions(stroke: InkStroke, complete: boolean): StrokeOptions {
  if (stroke.tool === 'highlighter') {
    return { size: stroke.size, thinning: 0, smoothing: 0.5, streamline: 0.4, simulatePressure: false, last: complete }
  }
  return {
    size: stroke.size,
    // How strongly pressure changes the width: 0 = constant, 1 = from nothing to double.
    thinning: 0.72,
    smoothing: 0.5,
    streamline: 0.3,
    // Without real pressure, derive it from speed: fast = thin, slow = thick,
    // and taper both ends so strokes still start and finish with a point.
    simulatePressure: !stroke.real,
    start: { taper: stroke.real ? 0 : stroke.size * 1.5, cap: true },
    end: { taper: stroke.real ? 0 : stroke.size * 4, cap: true },
    last: complete
  }
}

const n = (value: number): string => value.toFixed(2)

/**
 * SVG path data for the filled outline of a stroke. `complete` is false while
 * the stroke is still being drawn, so its end is not finalised yet.
 */
export function strokeToPath(stroke: InkStroke, complete = true): string {
  const input: number[][] = []
  for (let i = 0; i + 2 < stroke.pts.length; i += 3) {
    input.push([stroke.pts[i], stroke.pts[i + 1], stroke.real ? pressureCurve(stroke.pts[i + 2]) : 0.5])
  }
  const outline = getStroke(input, outlineOptions(stroke, complete))
  if (outline.length < 4) return ''

  // Smooth the outline polygon with quadratic curves through edge midpoints.
  let [a, b] = outline
  const c = outline[2]
  let d = `M${n(a[0])},${n(a[1])} Q${n(b[0])},${n(b[1])} ${n((b[0] + c[0]) / 2)},${n((b[1] + c[1]) / 2)} T`
  for (let i = 2; i < outline.length - 1; i++) {
    a = outline[i]
    b = outline[i + 1]
    d += `${n((a[0] + b[0]) / 2)},${n((a[1] + b[1]) / 2)} `
  }
  return d + 'Z'
}

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  const lengthSquared = dx * dx + dy * dy
  const t = lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / lengthSquared))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

/** True if a circle of `radius` around (x, y) touches the stroke. */
export function hitsStroke(stroke: InkStroke, x: number, y: number, radius: number): boolean {
  const reach = radius + stroke.size / 2
  const pts = stroke.pts
  if (pts.length === 3) return Math.hypot(x - pts[0], y - pts[1]) <= reach
  for (let i = 0; i + 5 < pts.length; i += 3) {
    if (distanceToSegment(x, y, pts[i], pts[i + 1], pts[i + 3], pts[i + 4]) <= reach) return true
  }
  return false
}
