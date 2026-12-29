// Loads pdf.js on first use. The viewer module reads the core library from `globalThis.pdfjsLib`,
// so the core has to be in place before the viewer is imported.

import { PIECE_WINDOW } from './appWindow'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

export type Core = typeof import('pdfjs-dist/legacy/build/pdf.mjs')
export type Viewer = typeof import('pdfjs-dist/legacy/web/pdf_viewer.mjs')

let coming: Promise<Core> | null = null
let loading: Promise<{ core: Core; viewer: Viewer }> | null = null

/** What reads and draws PDFs, without the viewer around it. */
export function loadCore() {
  coming ??= import('pdfjs-dist/legacy/build/pdf.mjs').then(core => {
    core.GlobalWorkerOptions.workerSrc = workerUrl
    ;(globalThis as unknown as { pdfjsLib: Core }).pdfjsLib = core
    return core
  })
  coming.catch(() => {
    coming = null
  })
  return coming
}

export function loadPdfjs() {
  loading ??= (async () => {
    const core = await loadCore()
    const viewer = await import('pdfjs-dist/legacy/web/pdf_viewer.mjs')
    return { core, viewer }
  })()
  loading.catch(() => {
    loading = null
  })
  return loading
}

type Worker = InstanceType<Core['PDFWorker']>
let spare: Worker | null = null

/** A worker for one PDF. The next one starts in the background, so a PDF never waits for it to load. */
export function takeWorker(core: Core): Worker {
  const mine = spare ?? new core.PDFWorker()
  spare = null
  // The window of a piece opens one PDF and no more.
  if (!PIECE_WINDOW) void mine.promise.then(() => window.setTimeout(() => prepareWorker(core), 1200)).catch(() => {})
  return mine
}

export function prepareWorker(core: Core) {
  spare ??= new core.PDFWorker()
}

/** Character maps, standard fonts and image decoders, shipped next to the app's own files (vite.config.ts). */
const asset = (dir: string) => new URL(`pdfjs/${dir}/`, document.baseURI).href

export const documentOptions = () => ({
  cMapUrl: asset('cmaps'),
  cMapPacked: true,
  standardFontDataUrl: asset('standard_fonts'),
  wasmUrl: asset('wasm'),
  iccUrl: asset('iccs'),
  // Fetched by the page: a worker can't always reach the app's own address scheme.
  useWorkerFetch: false,
  // Drawn by the graphics card.
  enableHWA: true,
})
