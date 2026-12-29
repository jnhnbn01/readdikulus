// Lets the PDF pages and the translation panel beside them point at the same sentence, and gives the
// selection popup what it needs about a passage picked in the PDF. Sentences are named by the paper's
// own keys (`unitId:sentenceIndex`), as in the text view.

import type { Spot } from './appWindow'
import type { AnnotationPosition, TextAnchor } from './api'

/** `scroll`: the page moved under a pointer that stayed where it was. The sentence is marked, but nothing goes to it. */
export type LinkSource = 'pdf' | 'panel' | 'scroll'
type Listener = (key: string, from: LinkSource) => void

function channel() {
  const all = new Set<Listener>()
  const c = {
    /** The latest sentence sent. */
    last: '',
    emit: (key: string, from: LinkSource) => {
      c.last = key
      all.forEach(f => f(key, from))
    },
    on: (f: Listener) => {
      all.add(f)
      return () => {
        all.delete(f)
      }
    },
  }
  return c
}

/** The sentence under the pointer; an empty key when there is none. */
export const hoverLink = channel()
/** A sentence was clicked: the other side shows it. */
export const gotoLink = channel()
/** The sentence at the top of the PDF while it scrolls. */
export const viewLink = channel()

/** A passage selected in the PDF. */
export type PdfPick = {
  text: string
  /** The sentence it starts in, when that part of the PDF is matched to the paper's text. */
  sentenceKey: string | null
  /** That sentence, for translating a word in the sense it has there. */
  context: string
  anchor: TextAnchor | null
  position: AnnotationPosition
  pageLabel: string
}

/** Reads a selection, for each PDF view on screen (two in split view), by its scrolling element. */
export const pdfReaders = new Map<Element, (range: Range) => PdfPick | null>()
/** The passage selected in a PDF view; undefined when the selection is not in one. */
export function readPdfSelection(range: Range): PdfPick | null | undefined {
  const node = range.commonAncestorContainer
  const view = (node instanceof Element ? node : node.parentElement)?.closest('.pdf-scroll')
  return view ? (pdfReaders.get(view)?.(range) ?? null) : undefined
}

/** Pictures of a paper's figures, tables and equations, from the PDF on screen. */
export type PdfPictures = {
  docId: string
  /** Draws block `block` at a scale; null when it isn't found in the PDF. */
  of: (block: number) => ((scale: number) => Promise<HTMLCanvasElement>) | null
  /** Where it is in the PDF. */
  spot: (block: number) => Promise<Spot | null>
  /** Shows it large. */
  enlarge: (block: number) => Promise<void>
}
let pictures: PdfPictures | null = null
const pictureListeners = new Set<() => void>()
export const pdfPictures = {
  get: () => pictures,
  set: (next: PdfPictures | null) => {
    pictures = next
    pictureListeners.forEach(f => f())
  },
  subscribe: (f: () => void) => {
    pictureListeners.add(f)
    return () => void pictureListeners.delete(f)
  },
}

/** The PDF view last pointed at: in split view, keys go to that one. */
export const pdfInUse: { view: Element | null } = { view: null }

/** Zoom keys pressed while the PDF is shown: 1 in, -1 out, 0 back to the default size. */
export const PDF_ZOOM_EVENT = 'readdikulus:pdf-zoom'
