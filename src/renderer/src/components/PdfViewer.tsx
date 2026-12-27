import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
// Keep '../lib/pdf' above 'pdf_viewer.mjs': it sets the global the viewer needs.
import { loadPdf, type OutlineItem, type PdfDocument } from '../lib/pdf'
import { EventBus, LinkTarget, PDFFindController, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import 'pdfjs-dist/web/pdf_viewer.css'
import { pageItemsToText, reflowText, splitParagraphs, type TextItemLike } from '../../../shared/text'
import type { InkData, OpenedPdf } from '../../../shared/types'
import { InkController, type InkTool } from '../lib/inkController'

export interface SelectionInfo {
  text: string
  page: number
  /** Viewport position where the selection toolbar should appear. */
  x: number
  y: number
}

export interface FindStatus {
  current: number
  total: number
  notFound: boolean
}

export interface PdfViewerHandle {
  goToPage(page: number): void
  goToDest(dest: unknown): void
  zoomIn(): void
  zoomOut(): void
  fitWidth(): void
  find(query: string, direction?: 'next' | 'previous'): void
  clearFind(): void
  /** Text of one page, split into paragraphs with line breaks repaired. */
  getParagraphs(page: number): Promise<string[]>
  /** Text of the whole paper, page by page. */
  getFullText(): Promise<string>
  undoInk(): void
  redoInk(): void
  clearInkOnPage(page: number): void
}

interface Props {
  file: OpenedPdf | null
  initialPage: number
  cleanCopy: boolean
  /** Handwriting mode: the pen draws on the page instead of selecting text. */
  inkEnabled: boolean
  inkTool: InkTool
  onInkHistory(canUndo: boolean, canRedo: boolean): void
  onLoaded(pageCount: number, outline: OutlineItem[]): void
  onError(message: string): void
  onPageChange(page: number): void
  onScaleChange(scale: number): void
  onSelection(selection: SelectionInfo | null): void
  onFindStatus(status: FindStatus): void
}

const FIND_NOT_FOUND = 1

export const PdfViewerPane = forwardRef<PdfViewerHandle, Props>(function PdfViewerPane(props, ref) {
  const containerRef = useRef<HTMLDivElement>(null)
  const viewerDivRef = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<PDFViewer | null>(null)
  const linkServiceRef = useRef<PDFLinkService | null>(null)
  const eventBusRef = useRef<EventBus | null>(null)
  const docRef = useRef<PdfDocument | null>(null)
  const paragraphCache = useRef(new Map<number, string[]>())
  const inkRef = useRef<InkController | null>(null)
  /** Handwriting that still has to be written to disk, and for which paper. */
  const unsavedInk = useRef<{ docId: string; data: InkData; timer: number } | null>(null)
  const flushInk = useRef((): void => {
    const pending = unsavedInk.current
    if (!pending) return
    window.clearTimeout(pending.timer)
    unsavedInk.current = null
    void window.api.saveInk(pending.docId, pending.data)
  }).current
  const lastQuery = useRef('')

  // The viewer is created once; callbacks and options are read through a ref
  // so they are always current without re-creating it.
  const latest = useRef(props)
  latest.current = props

  useEffect(() => {
    const container = containerRef.current!
    const eventBus = new EventBus()
    const linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK })
    const findController = new PDFFindController({ eventBus, linkService })
    const viewer = new PDFViewer({
      container,
      viewer: viewerDivRef.current!,
      eventBus,
      linkService,
      findController
    })
    linkService.setViewer(viewer)
    viewerRef.current = viewer
    linkServiceRef.current = linkService
    eventBusRef.current = eventBus

    eventBus.on('pagesinit', () => {
      viewer.currentScaleValue = 'page-width'
      const start = latest.current.initialPage
      if (start > 1 && start <= viewer.pagesCount) viewer.currentPageNumber = start
    })
    eventBus.on('pagechanging', (e: { pageNumber: number }) => latest.current.onPageChange(e.pageNumber))

    const ink = new InkController(viewerDivRef.current!, {
      pageSize(page) {
        const viewport = viewer.getPageView(page - 1)?.viewport
        return viewport ? { width: viewport.width / viewport.scale, height: viewport.height / viewport.scale } : null
      },
      onChange(data) {
        const docId = latest.current.file?.docId
        if (!docId) return
        if (unsavedInk.current) window.clearTimeout(unsavedInk.current.timer)
        unsavedInk.current = { docId, data, timer: window.setTimeout(flushInk, 500) }
      },
      onHistory: (canUndo, canRedo) => latest.current.onInkHistory(canUndo, canRedo)
    })
    inkRef.current = ink
    eventBus.on('pagerendered', (e: { pageNumber: number }) => ink.pageRendered(e.pageNumber))
    window.addEventListener('beforeunload', flushInk)
    eventBus.on('scalechanging', (e: { scale: number }) => latest.current.onScaleChange(e.scale))
    const reportFind = (e: { state?: number; matchesCount?: { current: number; total: number } }): void => {
      latest.current.onFindStatus({
        current: e.matchesCount?.current ?? 0,
        total: e.matchesCount?.total ?? 0,
        notFound: e.state === FIND_NOT_FOUND
      })
    }
    eventBus.on('updatefindmatchescount', reportFind)
    eventBus.on('updatefindcontrolstate', reportFind)

    // Keep "fit width" fitting while the panels around the viewer are resized.
    let resizeTimer = 0
    const resizeObserver = new ResizeObserver(() => {
      window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        const preset = viewer.currentScaleValue
        if (docRef.current && (preset === 'page-width' || preset === 'auto' || preset === 'page-fit')) {
          viewer.currentScaleValue = preset
        }
        viewer.update()
      }, 80)
    })
    resizeObserver.observe(container)

    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey) return
      e.preventDefault()
      if (e.deltaY < 0) viewer.increaseScale()
      else viewer.decreaseScale()
    }
    container.addEventListener('wheel', onWheel, { passive: false })

    // Hold the right mouse button (or the pen's side button) and drag to move
    // the page around, in reading and in handwriting mode alike.
    let pan: { pointerId: number; x: number; y: number; left: number; top: number } | null = null
    const onPanStart = (e: PointerEvent): void => {
      if (e.button !== 2 || pan) return
      pan = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, left: container.scrollLeft, top: container.scrollTop }
      container.setPointerCapture(e.pointerId)
      container.classList.add('panning')
      e.preventDefault()
    }
    const onPanMove = (e: PointerEvent): void => {
      if (!pan || e.pointerId !== pan.pointerId) return
      container.scrollLeft = pan.left - (e.clientX - pan.x)
      container.scrollTop = pan.top - (e.clientY - pan.y)
    }
    const onPanEnd = (e: PointerEvent): void => {
      if (!pan || e.pointerId !== pan.pointerId) return
      pan = null
      container.classList.remove('panning')
      if (container.hasPointerCapture(e.pointerId)) container.releasePointerCapture(e.pointerId)
    }
    const noContextMenu = (e: Event): void => e.preventDefault()
    container.addEventListener('pointerdown', onPanStart)
    container.addEventListener('pointermove', onPanMove)
    container.addEventListener('pointerup', onPanEnd)
    container.addEventListener('pointercancel', onPanEnd)
    container.addEventListener('contextmenu', noContextMenu)

    const reportSelection = (): void => {
      const selection = window.getSelection()
      const text = selection?.toString().trim() ?? ''
      if (!selection || selection.isCollapsed || !text || !container.contains(selection.anchorNode)) {
        latest.current.onSelection(null)
        return
      }
      const rects = selection.getRangeAt(0).getClientRects()
      const rect = rects[rects.length - 1] ?? selection.getRangeAt(0).getBoundingClientRect()
      const anchor = selection.anchorNode instanceof Element ? selection.anchorNode : selection.anchorNode?.parentElement
      const page = Number(anchor?.closest('.page')?.getAttribute('data-page-number')) || viewer.currentPageNumber
      latest.current.onSelection({
        text: reflowText(text),
        page,
        x: rect.right,
        y: rect.bottom
      })
    }
    const onMouseUp = (): void => void window.setTimeout(reportSelection, 0)
    const onMouseDown = (): void => latest.current.onSelection(null)
    container.addEventListener('mouseup', onMouseUp)
    container.addEventListener('mousedown', onMouseDown)
    container.addEventListener('scroll', onMouseDown)

    // Runs before pdf.js's own copy handler (capture phase) so that copied
    // paragraphs arrive in DeepL and friends as whole sentences.
    const onCopy = (e: ClipboardEvent): void => {
      if (!latest.current.cleanCopy) return
      const text = window.getSelection()?.toString()
      if (!text || !e.clipboardData) return
      e.clipboardData.setData('text/plain', reflowText(text.normalize('NFKC').replaceAll('\u0000', '')))
      e.preventDefault()
      e.stopPropagation()
    }
    container.addEventListener('copy', onCopy, true)

    return () => {
      window.removeEventListener('beforeunload', flushInk)
      flushInk()
      ink.destroy()
      resizeObserver.disconnect()
      window.clearTimeout(resizeTimer)
      container.removeEventListener('wheel', onWheel)
      container.removeEventListener('pointerdown', onPanStart)
      container.removeEventListener('pointermove', onPanMove)
      container.removeEventListener('pointerup', onPanEnd)
      container.removeEventListener('pointercancel', onPanEnd)
      container.removeEventListener('contextmenu', noContextMenu)
      container.removeEventListener('mouseup', onMouseUp)
      container.removeEventListener('mousedown', onMouseDown)
      container.removeEventListener('scroll', onMouseDown)
      container.removeEventListener('copy', onCopy, true)
    }
  }, [])

  useEffect(() => {
    const viewer = viewerRef.current!
    const linkService = linkServiceRef.current!
    paragraphCache.current.clear()
    if (!props.file) return

    let cancelled = false
    const docId = props.file.docId
    void window.api.getInk(docId).then((data) => {
      if (!cancelled) inkRef.current?.load(data)
    })
    // pdf.js hands the buffer to its worker, so give it a private copy.
    const task = loadPdf(props.file.data.slice())
    task.promise.then(
      async (doc) => {
        if (cancelled) return
        docRef.current = doc
        viewer.setDocument(doc)
        linkService.setDocument(doc, null)
        const outline = ((await doc.getOutline().catch(() => null)) ?? []) as OutlineItem[]
        if (!cancelled) latest.current.onLoaded(doc.numPages, outline)
      },
      (error: unknown) => {
        if (!cancelled) latest.current.onError(error instanceof Error ? error.message : String(error))
      }
    )

    return () => {
      cancelled = true
      docRef.current = null
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      viewer.setDocument(null as any)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      linkService.setDocument(null as any, null)
      // Save this paper's handwriting before the overlays are reused.
      flushInk()
      inkRef.current?.reset()
      void task.destroy()
    }
  }, [props.file, flushInk])

  useEffect(() => inkRef.current?.setEnabled(props.inkEnabled), [props.inkEnabled])
  useEffect(() => inkRef.current?.setTool(props.inkTool), [props.inkTool])

  useImperativeHandle(ref, () => {
    const getParagraphs = async (page: number): Promise<string[]> => {
      const cached = paragraphCache.current.get(page)
      if (cached) return cached
      const doc = docRef.current
      if (!doc) return []
      const content = await (await doc.getPage(page)).getTextContent()
      const paragraphs = splitParagraphs(pageItemsToText(content.items as TextItemLike[]))
      if (docRef.current === doc) paragraphCache.current.set(page, paragraphs)
      return paragraphs
    }

    const dispatchFind = (type: '' | 'again', query: string, findPrevious: boolean): void => {
      eventBusRef.current?.dispatch('find', {
        source: null,
        type,
        query,
        caseSensitive: false,
        entireWord: false,
        highlightAll: true,
        findPrevious,
        matchDiacritics: false
      })
    }

    return {
      goToPage(page) {
        const viewer = viewerRef.current
        if (viewer && docRef.current && page >= 1 && page <= viewer.pagesCount) viewer.currentPageNumber = page
      },
      goToDest(dest) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (docRef.current) void linkServiceRef.current?.goToDestination(dest as any)
      },
      zoomIn: () => viewerRef.current?.increaseScale(),
      zoomOut: () => viewerRef.current?.decreaseScale(),
      fitWidth() {
        if (viewerRef.current && docRef.current) viewerRef.current.currentScaleValue = 'page-width'
      },
      find(query, direction) {
        if (!docRef.current) return
        const again = direction !== undefined && query === lastQuery.current
        lastQuery.current = query
        dispatchFind(again ? 'again' : '', query, direction === 'previous')
      },
      clearFind() {
        lastQuery.current = ''
        eventBusRef.current?.dispatch('findbarclose', { source: null })
      },
      undoInk: () => inkRef.current?.undo(),
      redoInk: () => inkRef.current?.redo(),
      clearInkOnPage: (page) => inkRef.current?.clearPage(page),
      getParagraphs,
      async getFullText() {
        const doc = docRef.current
        if (!doc) return ''
        const pages: string[] = []
        for (let page = 1; page <= doc.numPages; page++) {
          const paragraphs = await getParagraphs(page)
          if (paragraphs.length) pages.push(`[第 ${page} 页]\n${paragraphs.join('\n\n')}`)
        }
        return pages.join('\n\n')
      }
    }
  }, [])

  return (
    <div className="pdf-stage">
      <div className="pdf-container" ref={containerRef} tabIndex={0}>
        <div className="pdfViewer" ref={viewerDivRef} />
      </div>
    </div>
  )
})
