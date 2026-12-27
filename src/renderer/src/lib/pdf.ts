import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

// pdf.js's viewer module reads the core library from this global when it is
// first evaluated, so this file must be imported before 'pdf_viewer.mjs'.
;(globalThis as { pdfjsLib?: unknown }).pdfjsLib = pdfjs

// Copied from node_modules by scripts/copy-pdfjs-assets.mjs.
const assets = new URL('pdfjs/', document.baseURI).href

export type PdfDocument = pdfjs.PDFDocumentProxy

export function loadPdf(data: Uint8Array): pdfjs.PDFDocumentLoadingTask {
  return pdfjs.getDocument({
    data,
    cMapUrl: `${assets}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${assets}standard_fonts/`,
    wasmUrl: `${assets}wasm/`,
    iccUrl: `${assets}iccs/`
  })
}

export interface OutlineItem {
  title: string
  dest: unknown
  items: OutlineItem[]
}
