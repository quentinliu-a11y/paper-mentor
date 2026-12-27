import { hitsStroke, strokeToPath } from '../../../shared/ink'
import type { InkData, InkStroke } from '../../../shared/types'

export interface InkTool {
  kind: 'pen' | 'highlighter' | 'eraser'
  color: string
  /** Width at medium pressure, in page units (PDF points). */
  size: number
}

interface PageSize {
  width: number
  height: number
}

interface Callbacks {
  /** Size of a page in page units, or null if the viewer does not know it yet. */
  pageSize(page: number): PageSize | null
  /** Called after every edit, with the (mutated in place) data of the open paper. */
  onChange(data: InkData): void
  onHistory(canUndo: boolean, canRedo: boolean): void
}

type Operation =
  | { kind: 'add'; page: number; stroke: InkStroke }
  | { kind: 'remove'; page: number; items: { index: number; stroke: InkStroke }[] }

interface PageLayers {
  /** Highlighter strokes; blended with the page so text stays readable. */
  marker: SVGSVGElement
  /** Pen strokes; also the surface that receives pen input. */
  pen: SVGSVGElement
  size: PageSize
  /** Path elements, index-aligned with the page's strokes. */
  paths: SVGPathElement[]
}

interface Gesture {
  page: number
  pointerId: number
  erasing: boolean
  stroke: InkStroke | null
  path: SVGPathElement | null
  erased: { index: number; stroke: InkStroke }[]
}

const SVG = 'http://www.w3.org/2000/svg'
const ERASER_RADIUS_PX = 7
const round = (value: number, digits: number): number => Number(value.toFixed(digits))

/**
 * Handwriting on top of the pages that pdf.js renders.
 *
 * Each page gets two SVG overlays whose coordinate system is the page itself
 * (PDF points), so ink scales with zoom without being redrawn. pdf.js throws
 * away unknown children of a page whenever it re-renders it, so a mutation
 * observer puts the overlays back before the next paint.
 */
export class InkController {
  private data: InkData = {}
  private layers = new Map<number, PageLayers>()
  private undoStack: Operation[] = []
  private redoStack: Operation[] = []
  private tool: InkTool = { kind: 'pen', color: '#1f1f1f', size: 1.8 }
  private enabled = false
  private gesture: Gesture | null = null
  private readonly rootObserver: MutationObserver
  private readonly pageObserver: MutationObserver

  constructor(
    private readonly root: HTMLElement,
    private readonly callbacks: Callbacks
  ) {
    this.pageObserver = new MutationObserver((records) => {
      for (const record of records) this.attach(record.target as HTMLElement)
    })
    this.rootObserver = new MutationObserver(() => this.attachAll())
    this.rootObserver.observe(root, { childList: true })
    this.attachAll()
  }

  destroy(): void {
    this.rootObserver.disconnect()
    this.pageObserver.disconnect()
  }

  // ---- document lifecycle ------------------------------------------------

  /** Forgets everything about the previous paper. */
  reset(): void {
    this.gesture = null
    this.data = {}
    for (const layers of this.layers.values()) {
      layers.marker.remove()
      layers.pen.remove()
    }
    this.layers.clear()
    this.undoStack = []
    this.redoStack = []
    this.reportHistory()
  }

  /** Shows the saved handwriting of the paper that was just opened. */
  load(data: InkData): void {
    this.data = data
    for (const page of this.layers.keys()) this.draw(page)
  }

  /** pdf.js finished rendering a page: its real size is known now. */
  pageRendered(page: number): void {
    const layers = this.layers.get(page)
    if (layers) this.updateSize(page, layers)
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    this.root.classList.toggle('ink-on', enabled)
  }

  setTool(tool: InkTool): void {
    this.tool = tool
    this.root.style.setProperty('--ink-cursor', cursorFor(tool))
  }

  // ---- overlays ----------------------------------------------------------

  private attachAll(): void {
    for (const pageDiv of this.root.querySelectorAll<HTMLElement>('.page')) {
      this.pageObserver.observe(pageDiv, { childList: true })
      this.attach(pageDiv)
    }
  }

  private attach(pageDiv: HTMLElement): void {
    const page = Number(pageDiv.dataset.pageNumber)
    if (!page || !pageDiv.isConnected) return
    let layers = this.layers.get(page)
    if (!layers) {
      layers = this.createLayers(page)
      this.layers.set(page, layers)
      this.updateSize(page, layers)
      this.draw(page)
    }
    if (layers.marker.parentNode !== pageDiv) pageDiv.append(layers.marker)
    if (layers.pen.parentNode !== pageDiv) pageDiv.append(layers.pen)
  }

  private createLayers(page: number): PageLayers {
    const make = (className: string): SVGSVGElement => {
      const svg = document.createElementNS(SVG, 'svg')
      svg.setAttribute('class', className)
      svg.setAttribute('preserveAspectRatio', 'none')
      return svg
    }
    const pen = make('ink-pen')
    pen.addEventListener('pointerdown', (e) => this.onPointerDown(e, page))
    pen.addEventListener('pointermove', (e) => this.onPointerMove(e))
    pen.addEventListener('pointerup', (e) => this.onPointerEnd(e))
    pen.addEventListener('pointercancel', (e) => this.onPointerEnd(e))
    // The pen's side button would otherwise open a context menu mid-stroke.
    pen.addEventListener('contextmenu', (e) => e.preventDefault())
    return { marker: make('ink-marker'), pen, size: { width: 612, height: 792 }, paths: [] }
  }

  private updateSize(page: number, layers: PageLayers): void {
    const size = this.callbacks.pageSize(page)
    if (!size || !size.width || !size.height) return
    layers.size = size
    const viewBox = `0 0 ${round(size.width, 2)} ${round(size.height, 2)}`
    layers.marker.setAttribute('viewBox', viewBox)
    layers.pen.setAttribute('viewBox', viewBox)
  }

  private createPath(layers: PageLayers, stroke: InkStroke, complete: boolean): SVGPathElement {
    const path = document.createElementNS(SVG, 'path')
    path.setAttribute('d', strokeToPath(stroke, complete))
    path.setAttribute('fill', stroke.color)
    ;(stroke.tool === 'highlighter' ? layers.marker : layers.pen).append(path)
    return path
  }

  /** Rebuilds the paths of one page from its strokes. */
  private draw(page: number): void {
    const layers = this.layers.get(page)
    if (!layers) return
    layers.marker.replaceChildren()
    layers.pen.replaceChildren()
    layers.paths = (this.data[page] ?? []).map((stroke) => this.createPath(layers, stroke, true))
  }

  // ---- pen input ---------------------------------------------------------

  private toPage(e: PointerEvent, layers: PageLayers): { x: number; y: number; unitsPerPx: number } {
    const rect = layers.pen.getBoundingClientRect()
    const unitsPerPx = layers.size.width / rect.width
    return {
      x: (e.clientX - rect.left) * unitsPerPx,
      y: (e.clientY - rect.top) * (layers.size.height / rect.height),
      unitsPerPx
    }
  }

  private onPointerDown(e: PointerEvent, page: number): void {
    const layers = this.layers.get(page)
    if (!this.enabled || !layers || this.gesture) return
    // Fingers are ignored so a resting palm does not leave marks.
    if (e.pointerType === 'touch') return
    const penEraser = e.button === 5 || (e.buttons & 32) !== 0
    if (e.button !== 0 && !penEraser) return
    e.preventDefault()
    try {
      layers.pen.setPointerCapture(e.pointerId)
    } catch {
      // No capture for this pointer; the stroke simply ends at the page edge.
    }

    const erasing = this.tool.kind === 'eraser' || penEraser
    this.gesture = { page, pointerId: e.pointerId, erasing, stroke: null, path: null, erased: [] }
    if (erasing) {
      this.eraseAt(e, layers)
      return
    }
    const stroke: InkStroke = {
      tool: this.tool.kind === 'highlighter' ? 'highlighter' : 'pen',
      color: this.tool.color,
      size: this.tool.size,
      pts: [],
      real: e.pointerType === 'pen'
    }
    this.gesture.stroke = stroke
    this.addPoint(stroke, e, layers)
    this.gesture.path = this.createPath(layers, stroke, false)
  }

  private addPoint(stroke: InkStroke, e: PointerEvent, layers: PageLayers): void {
    const { x, y } = this.toPage(e, layers)
    const pts = stroke.pts
    // A pen reports 0 as it lifts; keep the last real value instead.
    const previous = pts.length ? pts[pts.length - 1] : 0.5
    const pressure = stroke.real ? e.pressure || previous : 0.5
    pts.push(round(x, 2), round(y, 2), round(pressure, 3))
  }

  private onPointerMove(e: PointerEvent): void {
    const gesture = this.gesture
    if (!gesture || e.pointerId !== gesture.pointerId) return
    const layers = this.layers.get(gesture.page)
    if (!layers) return
    // Tablets report faster than the screen refreshes; use every sample.
    const coalesced = e.getCoalescedEvents?.() ?? []
    const samples = coalesced.length ? coalesced : [e]
    if (gesture.erasing) {
      for (const sample of samples) this.eraseAt(sample, layers)
    } else if (gesture.stroke && gesture.path) {
      for (const sample of samples) this.addPoint(gesture.stroke, sample, layers)
      gesture.path.setAttribute('d', strokeToPath(gesture.stroke, false))
    }
  }

  private onPointerEnd(e: PointerEvent): void {
    const gesture = this.gesture
    if (!gesture || e.pointerId !== gesture.pointerId) return
    this.gesture = null
    const layers = this.layers.get(gesture.page)
    if (!layers) return

    if (gesture.erasing) {
      if (gesture.erased.length) {
        if (!this.data[gesture.page]?.length) delete this.data[gesture.page]
        // Indexes were taken one removal at a time; undo re-inserts in reverse.
        this.commit({ kind: 'remove', page: gesture.page, items: gesture.erased })
      }
      return
    }
    if (gesture.stroke && gesture.path) {
      gesture.path.setAttribute('d', strokeToPath(gesture.stroke, true))
      ;(this.data[gesture.page] ??= []).push(gesture.stroke)
      layers.paths.push(gesture.path)
      this.commit({ kind: 'add', page: gesture.page, stroke: gesture.stroke })
    }
  }

  private eraseAt(e: PointerEvent, layers: PageLayers): void {
    const gesture = this.gesture!
    const strokes = this.data[gesture.page]
    if (!strokes?.length) return
    const { x, y, unitsPerPx } = this.toPage(e, layers)
    const radius = ERASER_RADIUS_PX * unitsPerPx
    for (let i = strokes.length - 1; i >= 0; i--) {
      if (!hitsStroke(strokes[i], x, y, radius)) continue
      gesture.erased.push({ index: i, stroke: strokes[i] })
      strokes.splice(i, 1)
      layers.paths.splice(i, 1)[0]?.remove()
    }
  }

  // ---- history -----------------------------------------------------------

  private commit(operation: Operation): void {
    this.undoStack.push(operation)
    this.redoStack = []
    this.changed()
  }

  private changed(): void {
    this.reportHistory()
    this.callbacks.onChange(this.data)
  }

  private reportHistory(): void {
    this.callbacks.onHistory(this.undoStack.length > 0, this.redoStack.length > 0)
  }

  /** Applies an operation forwards (`redo`) or backwards (`undo`). */
  private apply(operation: Operation, forwards: boolean): void {
    const strokes = (this.data[operation.page] ??= [])
    const removeStroke = (stroke: InkStroke): void => {
      const index = strokes.indexOf(stroke)
      if (index >= 0) strokes.splice(index, 1)
    }
    if (operation.kind === 'add') {
      if (forwards) strokes.push(operation.stroke)
      else removeStroke(operation.stroke)
    } else if (forwards) {
      for (const item of operation.items) removeStroke(item.stroke)
    } else {
      // Put the strokes back where they were, last removed first.
      for (const item of [...operation.items].reverse()) {
        strokes.splice(Math.min(item.index, strokes.length), 0, item.stroke)
      }
    }
    if (!strokes.length) delete this.data[operation.page]
    this.draw(operation.page)
  }

  undo(): void {
    const operation = this.undoStack.pop()
    if (!operation || this.gesture) return
    this.apply(operation, false)
    this.redoStack.push(operation)
    this.changed()
  }

  redo(): void {
    const operation = this.redoStack.pop()
    if (!operation || this.gesture) return
    this.apply(operation, true)
    this.undoStack.push(operation)
    this.changed()
  }

  /** Removes all handwriting from one page (can be undone). */
  clearPage(page: number): void {
    const strokes = this.data[page]
    if (!strokes?.length || this.gesture) return
    // Listed from the last stroke down, matching what the eraser records.
    const items = strokes.map((stroke, index) => ({ index, stroke })).reverse()
    delete this.data[page]
    this.draw(page)
    this.commit({ kind: 'remove', page, items })
  }
}

/** A small cursor that shows the tool, so the pointer does not cover the writing. */
function cursorFor(tool: InkTool): string {
  const shape =
    tool.kind === 'eraser'
      ? `<circle cx="12" cy="12" r="7" fill="rgba(255,255,255,0.6)" stroke="#555" stroke-width="1.2"/>`
      : tool.kind === 'highlighter'
        ? `<rect x="9" y="5" width="6" height="14" rx="1" fill="${tool.color}" stroke="#555" stroke-width="0.8"/>`
        : `<circle cx="12" cy="12" r="2.6" fill="${tool.color}" stroke="#fff" stroke-width="1"/>`
  const svg = `<svg xmlns="${SVG}" width="24" height="24" viewBox="0 0 24 24">${shape}</svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 12 12, crosshair`
}
