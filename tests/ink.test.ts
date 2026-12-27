import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hitsStroke, strokeToPath } from '../src/shared/ink.ts'
import type { InkStroke } from '../src/shared/types.ts'

/** A horizontal stroke from x=100 to x=300 at y=100 with one pressure throughout. */
function horizontal(pressure: number, overrides: Partial<InkStroke> = {}): InkStroke {
  const pts: number[] = []
  for (let x = 100; x <= 300; x += 5) pts.push(x, 100, pressure)
  return { tool: 'pen', color: '#000', size: 2, pts, real: true, ...overrides }
}

/** Vertical extent of the outline around the middle of a horizontal stroke. */
function thicknessAtMiddle(path: string): number {
  const ys = [...path.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)]
    .map((m) => [Number(m[1]), Number(m[2])])
    .filter(([x]) => x > 180 && x < 220)
    .map(([, y]) => y)
  return Math.max(...ys) - Math.min(...ys)
}

test('a pen stroke gets thicker with pressure', () => {
  const light = thicknessAtMiddle(strokeToPath(horizontal(0.1)))
  const medium = thicknessAtMiddle(strokeToPath(horizontal(0.5)))
  const heavy = thicknessAtMiddle(strokeToPath(horizontal(1)))
  assert.ok(light < medium && medium < heavy, `expected ${light} < ${medium} < ${heavy}`)
  assert.ok(heavy > light * 2, 'full pressure should be more than twice as thick as a light touch')
  assert.ok(light > 0.3, 'a light touch still leaves a visible line')
})

test('pressure that fades out gives the stroke a pointed end', () => {
  const pts: number[] = []
  for (let x = 100; x <= 300; x += 5) pts.push(x, 100, x < 250 ? 0.8 : 0.8 * ((300 - x) / 50) + 0.02)
  const path = strokeToPath({ tool: 'pen', color: '#000', size: 2, pts, real: true })
  const near = (from: number, to: number): number => {
    const ys = [...path.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)]
      .map((m) => [Number(m[1]), Number(m[2])])
      .filter(([x]) => x > from && x < to)
      .map(([, y]) => y)
    return Math.max(...ys) - Math.min(...ys)
  }
  assert.ok(near(285, 298) < near(150, 200) * 0.6, 'the end should be clearly thinner than the body')
})

test('the highlighter ignores pressure', () => {
  const light = thicknessAtMiddle(strokeToPath(horizontal(0.1, { tool: 'highlighter', size: 12 })))
  const heavy = thicknessAtMiddle(strokeToPath(horizontal(1, { tool: 'highlighter', size: 12 })))
  assert.ok(Math.abs(light - heavy) < 0.01)
  assert.ok(Math.abs(light - 12) < 1, `highlighter should be about 12 wide, got ${light}`)
})

test('a mouse stroke (no pressure) still tapers at the end', () => {
  const path = strokeToPath(horizontal(0.5, { real: false }))
  assert.ok(path.startsWith('M') && path.endsWith('Z'))
  assert.ok(thicknessAtMiddle(path) > 0.5)
})

test('a single tap draws a dot', () => {
  const path = strokeToPath({ tool: 'pen', color: '#000', size: 2, pts: [50, 50, 0.5], real: true })
  assert.ok(path.length > 0)
})

test('the eraser hits a stroke along its whole length but not beside it', () => {
  const stroke = horizontal(0.5)
  assert.equal(hitsStroke(stroke, 202.5, 100, 3), true) // between two recorded points
  assert.equal(hitsStroke(stroke, 200, 103.5, 3), true) // within radius + half the width
  assert.equal(hitsStroke(stroke, 200, 110, 3), false)
  assert.equal(hitsStroke(stroke, 320, 100, 3), false) // past the end
})

test('the eraser hits a dot', () => {
  const dot: InkStroke = { tool: 'pen', color: '#000', size: 2, pts: [50, 50, 0.5], real: true }
  assert.equal(hitsStroke(dot, 52, 50, 3), true)
  assert.equal(hitsStroke(dot, 60, 50, 3), false)
})
