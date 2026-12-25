import type { PDFDocumentProxy } from 'pdfjs-dist'
import { api } from './api'
import type { PageBox, Rect } from './pdfGeometry'
import { dropLetters } from './pdfLetters'
import { documentOptions, loadPdfjs, takeWorker } from './pdfjs'

export type OpenPdf = {
  pdf: PDFDocumentProxy
  labels: string[] | null
  /** Every page's size: the first page's for all, until `measured`. */
  pages: PageBox[]
  measured: Promise<void>
}

type Kept = { opened: Promise<OpenPdf>; users: number; close: () => void }

/** PDFs left a moment ago stay open, so going back to their tab doesn't read and parse them again. */
const KEEP = 4
const kept = new Map<string, Kept>()

function open(docId: string): Kept {
  let task: { destroy: () => Promise<void> } | null = null
  let closed = false
  const opened = (async () => {
    const [{ core }, bytes] = await Promise.all([loadPdfjs(), api.paperPdfBytes(docId)])
    const worker = takeWorker(core)
    const loading = core.getDocument({ data: new Uint8Array(bytes), worker, ...documentOptions() })
    task = {
      destroy: async () => {
        await loading.destroy()
        worker.destroy()
      },
    }
    if (closed) void task.destroy()
    const pdf = await loading.promise
    const size = async (n: number): Promise<PageBox> => {
      const [x0, y0, x1, y1] = (await pdf.getPage(n)).view as Rect
      return { left: x0, bottom: y0, width: x1 - x0, height: y1 - y0 }
    }
    const [labels, first] = await Promise.all([pdf.getPageLabels().catch(() => null), size(1)])
    const pages = Array.from({ length: pdf.numPages }, () => first)
    // The first page is drawn before the worker is asked about hundreds of others.
    const measured = new Promise(r => setTimeout(r, 60))
      .then(() => Promise.all(pages.map((_, i) => size(i + 1))))
      .then(all => all.forEach((p, i) => (pages[i] = p)))
    measured.catch(() => {})
    return { pdf, labels, pages, measured }
  })()
  return {
    opened,
    users: 0,
    close: () => {
      closed = true
      void opened.then(o => dropLetters(o.pdf)).catch(() => {})
      void task?.destroy()
    },
  }
}

/** Starts opening a PDF that is about to be shown, while the paper's text is still on its way. */
export function warmPdf(docId: string) {
  if (!kept.has(docId)) acquirePdf(docId, false).release()
}

/**
 * Opens a paper's PDF, or takes the one still open. Call `release` when the view goes away. `fresh`
 * reads the file again, for a reload the reader asked for.
 */
export function acquirePdf(docId: string, fresh: boolean): { opened: Promise<OpenPdf>; release: () => void } {
  if (fresh) {
    const old = kept.get(docId)
    kept.delete(docId)
    if (old && old.users === 0) old.close()
  }
  const entry = kept.get(docId) ?? open(docId)
  // The last used is last in line to be closed.
  kept.delete(docId)
  kept.set(docId, entry)
  entry.users++
  entry.opened.catch(() => {
    if (kept.get(docId) === entry) kept.delete(docId)
  })
  let released = false
  return {
    opened: entry.opened,
    release: () => {
      if (released) return
      released = true
      entry.users--
      if (entry.users > 0) return
      if (kept.get(docId) !== entry) return entry.close()
      // Drawing data is dropped, fonts stay: pages come back at once without holding much memory.
      void entry.opened.then(o => entry.users === 0 && o.pdf.cleanup(true)).catch(() => {})
      for (const [id, x] of kept) {
        if (kept.size <= KEEP) break
        if (x.users > 0) continue
        kept.delete(id)
        x.close()
      }
    },
  }
}
