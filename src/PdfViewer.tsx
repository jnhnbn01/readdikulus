import { setReadAt } from './ReadLine'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { EventBus, PDFViewer as PdfJsViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'
import { api, errorText, type Annotation, type Block, type CreateAnnotationInput, type Doc, type Lang, type PdfAreas, type PdfPageRects, type UpdateAnnotationInput } from './api'
import { AnnotationPopup, annPopAt, type AnnPop } from './AnnotationPopup'
import { matchAnnotationsToDoc } from './Annotations'
import { keepBoxColor, ZOTERO_COLORS } from './markColors'
import { MarkTools } from './MarkTools'
import { pageWheel } from './pageWheel'
import { BlockCopy, blockTools, holdBlock, webFigures } from './BlockCopy'
import type { Piece } from './appWindow'
import { stripFormatting } from './bookmarks'
import { GlossaryTerms } from './GlossaryTerms'
import { Glyph } from './Glyph'
import { PreviewCard, refPiece, refText, usePreviewTimers, type Preview } from './HoverPreview'
import { entryAt, type PrintedEntry, type TextBit } from './pdfRefs'
import { t, useT } from './i18n'
import { matches as matchesKey } from './keymap'
import { cropPage, trimToInk } from './pdfCrop'
import { CODE_ICON, openCode } from './aids'
import { usePaperMarks } from './PaperMarks'
import { PdfFind } from './PdfFind'
import {
  alignInputs,
  type AlignInput,
  blockSpot,
  boxIn,
  buildPdfIndex,
  cleanPdfText,
  firstSentenceBelow,
  floatName,
  floatNamed,
  inside,
  mergeLines,
  passageAt,
  regionAt,
  targetAt,
  type LinkTarget,
  type PageBox,
  type PdfIndex,
  type Rect,
  type Region,
} from './pdfGeometry'
import { loadPdfjs } from './pdfjs'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { inTauri } from './appWindow'
import { openPiece } from './floatPieces'
import { memoWidth, stack, widthBeside } from './marginNotes'
import { printScale, readScreen } from './printSize'
import { alignLetters, lettersReach } from './pdfLetters'
import { acquirePdf } from './pdfOpen'
import { usePdfBoxes, type PdfTool } from './pdfBoxes'
import { dropKept, forgetPages, keepPages, quickAhead, quickPages, restWhileFast, showKept } from './pdfBefore'
import { gotoLink, hoverLink, PDF_ZOOM_EVENT, pdfInUse, pdfPictures, pdfReaders, viewLink, type PdfPick, type PdfPictures } from './pdfLink'
import { modKey, shortcut } from './platform'
import { loadPos, posKey, sectionName } from './position'
import { dropTrail, goToOrigin, leave, rest, step, useTrail, visited, type Spot } from './trail'
import { TrailBack, trailKey, TrailOn } from './TrailBar'
import { buildToc, EdgeToc, FigureLightbox } from './Reader'
import { AUTHOR_CITE, buildReferenceIndex, resolveGroundedCitation } from './references'
import { useBookmarks } from './useBookmarks'

/** The parts of pdf.js's page view this file uses; its own types leave it as `any`. */
type PageView = {
  div: HTMLDivElement
  viewport: {
    width: number
    height: number
    rotation: number
    convertToPdfPoint: (x: number, y: number) => [number, number]
    convertToViewportPoint: (x: number, y: number) => [number, number]
  }
}
type Engine = { measured: Promise<void>; pdf: PDFDocumentProxy; view: PdfJsViewer; bus: EventBus; pages: PageBox[]; labels: string[] | null }
export type Place = { pageIndex: number; y: number }
/** A place to go to, and what to light up there. */
type Leap = { pageIndex: number; rect: Rect; how: 'top' | 'center'; marks?: PdfPageRects[] }
/**
 * Anchor View: the same paper twice, one side held where it was being read and the other free to move. What the two
 * tell each other goes through this. `leap` and `here` are the free side's.
 */
export type AnchorLink = { place: Place | null; leap: ((to: Leap) => void) | null; here: (() => Place | null) | null }
/** Something under the pointer that leads elsewhere in the paper. */
type RefHit = { id: string; label: string; rect: DOMRect; target: LinkTarget; dest?: { pageIndex: number; x: number | null; y: number | null }; /** A cited paper as the PDF prints it, that the text's bibliography doesn't have. */ printed?: PrintedEntry }

const SCALE_KEY = 'readdikulus.pdfScale'
const SPREAD_KEY = 'readdikulus.pdfSpread'
/** Two pages at once have a size of their own. */
const scaleKey = (spread: boolean) => (spread ? `${SCALE_KEY}.spread` : SCALE_KEY)
/** A scale as a zoom. */
const sizeOf = (scale: number): Zoom => String(scale) as Zoom
/** The zoom that was chosen: a fit, the size of the printed page, or a scale. */
type Zoom = 'auto' | 'page-width' | 'print' | (string & {})
const isFit = (z: Zoom) => z === 'auto' || z === 'page-width'
/** Shows the pages `k` times as large as they are drawn, in the middle, with the line at the top staying there. */
function stretched(box: HTMLElement, k: number) {
  const pages = box.querySelector<HTMLElement>('.pdfViewer')!
  const first = pages.querySelector<HTMLElement>('.page')
  if (!first || !(Math.abs(k - 1) > 0.001)) return void (pages.style.transform = '')
  const row = first.parentElement === pages ? first.offsetWidth : (first.parentElement!.lastElementChild as HTMLElement).offsetLeft + first.offsetWidth - first.offsetLeft
  const left = (room: number, width: number) => Math.max(0, (room - width) / 2)
  const [x, y] = [left(box.clientWidth, row * k) - k * left(box.clientWidth, row), (box.scrollTop - pages.offsetTop) * (1 - k)]
  pages.style.transformOrigin = '0 0'
  pages.style.transform = `translate(${x}px, ${y}px) scale(${k})`
}
const keptZoom = (spread: boolean): Zoom => {
  const v = localStorage.getItem(scaleKey(spread)) ?? ''
  return isFit(v) || v === 'print' || Number(v) > 0 ? v : 'auto'
}
const placeKey = (id: string) => `readdikulus.pdfpos.${id}`
/** Finding a paper's sentences in its PDF takes up to half a second, so it is kept while the paper is loaded. */
const indexCache = new WeakMap<Doc, PdfIndex>()
const searches = new WeakMap<Doc, { inputs: AlignInput[]; found: ReturnType<typeof api.paperPdfAlign>; areas: Promise<PdfAreas[] | null> }>()

/** Where the paper's sentences are in its PDF; one question per paper however often it is asked. */
function findSentences(doc: Doc) {
  let s = searches.get(doc)
  if (!s) {
    const inputs = alignInputs(doc, buildReferenceIndex(doc))
    const found = api.paperPdfAlign(doc.id, inputs.map(({ key, text }) => ({ key, text })))
    // Read from the PDF once per paper; without them figures are looked for between the lines of text.
    s = { inputs, found, areas: found.then(() => api.paperPdfAreas(doc.id)).catch(() => null) }
    searches.set(doc, s)
    // A failure (no connection to fetch the PDF) is worth another try when the paper is opened again.
    s.found.catch(() => searches.delete(doc))
  }
  return s
}

/** pdf.js's `SpreadMode`: one page in a row, or pages 1–2, 3–4 … */
const SPREAD_NONE = 0
const SPREAD_ODD = 1
/** pdf.js's own scroll modes: all pages below each other, or one at a time. */
const SCROLL_ALL = 0
const SCROLL_PAGE = 3
const PAGED_KEY = 'readdikulus.pdfPaged'

function TwoPagesIcon() {
  return (
    <svg width="17" height="15" viewBox="0 0 17 15" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8.5 1.8H3A1.4 1.4 0 0 0 1.6 3.2v8.6A1.4 1.4 0 0 0 3 13.2h11a1.4 1.4 0 0 0 1.4-1.4V3.2A1.4 1.4 0 0 0 14 1.8H8.5Zm0 0v11.4" />
      <path d="M4 5.2h2.2M4 7.7h2.2M10.8 5.2H13M10.8 7.7H13" strokeWidth="1.1" strokeOpacity=".7" />
    </svg>
  )
}

/** The id a sticky note has until something is written in it. */
const DRAFT = 'draft-note'
/** Side of a sticky note, in points, as Zotero makes them. */
const NOTE_SIZE = 22
const NOTE =
  '<svg viewBox="0 0 22 22" aria-hidden="true"><path d="M2.5 1h17A1.5 1.5 0 0 1 21 2.5V14l-7 7H2.5A1.5 1.5 0 0 1 1 19.5v-17A1.5 1.5 0 0 1 2.5 1Z" fill="currentColor"/><path d="M21 14l-7 7v-5.5a1.5 1.5 0 0 1 1.5-1.5Z" fill="#000" fill-opacity=".26"/><path d="M5 6.5h12M5 10.5h8.5" stroke="#000" stroke-opacity=".5" stroke-width="1.5" stroke-linecap="round"/></svg>'
const MEMO =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3.500h10v7H7.500L5 13v-2.500H3zM5.500 6h5M5.500 8.200h3"/></svg>'
const PIN =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M4 2.25h8a.75.75 0 0 1 .75.75v10.75L8 10.6l-4.75 3.15V3a.75.75 0 0 1 .75-.75Z"/></svg>'

/** The spot older versions gave to highlights they couldn't find (`pdfmap::is_placeholder`). */
function isPlaceholder(p: { pageIndex: number; rects?: Rect[] }): boolean {
  const r = p.rects?.[0]
  return p.pageIndex === 0 && p.rects?.length === 1 && !!r && r[0] === 72 && r[1] === 700 && (r[2] === 88 || r[2] === 200)
}

const normal = (r: Rect): Rect => [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])]
const typing = () => {
  const el = document.activeElement as HTMLElement | null
  return el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA' || !!el?.isContentEditable
}

const CROSS_REF =
  /(?:\b(?:Figures?|Figs?\.?|Tables?|Tabs?\.|Equations?|Eqs?\.?|Sections?|Secs?\.?|Appendix|App\.)\s*\(?(?:[A-Z]?\d+(?:[.-]\d+)*|[A-Z](?:\.\d+)*)\)?|§\s*\d+(?:\.\d+)*)/g

/** The text around a point of the page's text layer, with the offset of the character there. */
function textAround(x: number, y: number): { text: string; at: number; node: Text; nodeStart: number } | null {
  const caret = document.caretRangeFromPoint?.(x, y)
  const node = caret?.startContainer
  if (!(node instanceof Text) || !node.parentElement?.closest('.textLayer')) return null
  // The caret snaps to the nearest text: make sure the pointer is really on it.
  const probe = document.createRange()
  probe.selectNodeContents(node)
  const box = probe.getBoundingClientRect()
  if (x < box.left - 2 || x > box.right + 2 || y < box.top - 2 || y > box.bottom + 2) return null
  const span = node.parentElement
  const side = (dir: 'previousSibling' | 'nextSibling') => {
    let out = ''
    let n: Node | null = span[dir]
    for (let i = 0; i < 6 && n; i++, n = n[dir]) {
      const piece = n.nodeName === 'BR' ? ' ' : (n.textContent ?? '')
      out = dir === 'previousSibling' ? piece + out : out + piece
    }
    return out
  }
  const before = side('previousSibling')
  return { text: before + node.data + side('nextSibling'), at: before.length + caret!.startOffset, node, nodeStart: before.length }
}

function blockLabel(b: Block | undefined): string {
  if (!b) return ''
  if (b.kind === 'heading') return stripFormatting(b.unit.sentences.join(' ')).slice(0, 80)
  if (b.kind === 'equation') return t('Equation')
  if (b.kind !== 'figure' && b.kind !== 'table') return ''
  const cap = stripFormatting(b.caption?.sentences.join(' ') ?? '')
  return /^(?:Figure|Fig\.?|Table|Tab\.?)\s*[A-Z]?\d+(?:[.-]\d+)*/i.exec(cap)?.[0] ?? (b.kind === 'figure' ? t('Figure') : t('Table'))
}

/**
 * The paper's own PDF, with everything the text view offers on top of it. The pages are drawn by pdf.js;
 * `pdfGeometry` knows which sentence, figure, table or equation is where, from matching the paper's text to
 * the PDF (Rust `pdfalign`).
 */
export function PdfViewer({
  doc,
  tr,
  lang,
  annotations,
  tocDepth,
  jumpTo,
  linked,
  controls,
  cutSlot,
  split = false,
  margins = false,
  besidePen,
  held = false,
  roaming = false,
  onBeside,
  onMain,
  anchor,
  sharedTool,
  reloadKey,
  onJumped,
  onProgress,
  onActiveBlock,
  onOpenAnnotationSidebar,
  onCreateAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onUnavailable,
  onReadText,
}: {
  doc: Doc
  tr: Record<string, string[]>
  lang: Lang
  annotations: Annotation[]
  tocDepth: number
  jumpTo: { id: string; seq: number } | null
  /** The translation is beside the PDF, so the sentence under the pointer is marked in both. */
  linked: boolean
  /** The place in the dock for the marking tools. */
  controls: HTMLElement | null
  /** Where the tool that cuts out a part of the page goes, if not beside the marks. */
  cutSlot?: HTMLElement | null
  /** One of two papers side by side. */
  split?: boolean
  /** The memos on the annotations are shown beside the pages. */
  margins?: boolean
  /** What stands next to the pen in the dock. */
  besidePen?: React.ReactNode
  /** Anchor View: this side stays where it is; what it leads to is shown on the other side. */
  held?: boolean
  /** Anchor View: the free side. Where it goes isn't where the paper was left. */
  roaming?: boolean
  /** Shows a place on the other side of Anchor View, which opens if it isn't. */
  onBeside?: (jump: string) => void
  /** Anchor View: this side becomes the main view, and the other one closes. */
  onMain?: () => void
  anchor?: AnchorLink
  /** The marking tool in hand, when both sides of Anchor View are to have the same one. */
  sharedTool?: { tool: PdfTool | null; set: (tool: PdfTool | null) => void }
  reloadKey: number
  onJumped: () => void
  onProgress: (ratio: number, page?: number, pages?: number) => void
  onActiveBlock: (blockIndex: number) => void
  onOpenAnnotationSidebar?: (id: string) => void
  /** A sticky note, a text box or an area put on a page of `docId`. */
  onCreateAnnotation: (input: CreateAnnotationInput, docId: string) => Promise<Annotation | undefined>
  onUpdateAnnotation: (id: string, patch: UpdateAnnotationInput, docId: string) => Promise<void> | void
  onDeleteAnnotation: (id: string) => Promise<void> | void
  /** This paper has no PDF that can be shown. */
  onUnavailable: () => void
  onReadText: () => void
}) {
  useT()
  const stage = useRef<HTMLDivElement>(null)
  const container = useRef<HTMLDivElement | null>(null)
  const progressBar = useRef<HTMLDivElement>(null)
  const engine = useRef<Engine | null>(null)
  const [ready, setReady] = useState<Engine | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [cutError, setCutError] = useState<string | null>(null)
  const [index, setIndex] = useState<PdfIndex | null>(null)
  const indexRef = useRef<PdfIndex | null>(null)
  indexRef.current = index
  const docRef = useRef(doc)
  docRef.current = doc
  const [page, setPage] = useState(1)
  const [scale, setScale] = useState(1)
  /** Two pages side by side; two papers side by side leave no room for it. */
  const [spread, setSpread] = useState(() => !split && localStorage.getItem(SPREAD_KEY) === '1')
  const spreadRef = useRef(spread)
  /** One page at a time instead of all below each other. */
  const [paged, setPaged] = useState(() => !split && localStorage.getItem(PAGED_KEY) === '1')
  const pagedRef = useRef(paged)
  const zoomed = useRef<Zoom>('auto')
  /** The zoom as state, for the button that shows whether the printed size is on. */
  const [zoomShown, setZoomShown] = useState<Zoom>('auto')
  /** The scale is being set by `applyZoom`, not by a pinch or a key. */
  const setting = useRef(false)
  const hud = useRef<HTMLDivElement>(null)
  const zoomTimer = useRef(0)
  /** The zoom is told for a moment when it changes. */
  const showZoom = useRef(() => {
    window.clearTimeout(zoomTimer.current)
    hud.current?.classList.add('zooming')
    zoomTimer.current = window.setTimeout(() => hud.current?.classList.remove('zooming'), 1400)
  })
  const heldRef = useRef(held)
  heldRef.current = held
  /** How the held side looked before it had only half the room. */
  const before = useRef<{ zoom: Zoom; spread: boolean; place: Place | null; scale: number; left: number } | null>(null)
  const roomy = margins && !split && !held
  const roomyRef = useRef(roomy)
  roomyRef.current = roomy
  const [finding, setFinding] = useState(false)
  const [findFocus, setFindFocus] = useState(0)
  const [annPop, setAnnPop] = useState<AnnPop | null>(null)
  /** A sticky note just put on the page. It is saved once something is written in it. */
  const [draft, setDraft] = useState<Annotation | null>(null)
  useEffect(() => {
    if (!annPop?.ids.includes(DRAFT)) setDraft(null)
  }, [annPop])
  const [preview, setPreview] = useState<Preview | null>(null)
  /** Links are told apart by `RefHit.id`. */
  const previews = usePreviewTimers<string>(() => setPreview(null))
  /** The free side of Anchor View has a trail of its own, as long as it is there. */
  const trailOf = roaming ? `${doc.id}|free` : doc.id
  const trail = useTrail(trailOf)
  useEffect(() => (roaming ? () => dropTrail(trailOf) : undefined), [roaming, trailOf])
  const [tools, setTools] = useState<{ region: Region; rect: Rect } | null>(null)
  const [lightbox, setLightbox] = useState<{ images: string[]; index: number } | null>(null)
  const [section, setSection] = useState<number | null>(null)
  const refIndex = useMemo(() => buildReferenceIndex(doc), [doc])
  const annMap = useMemo(() => matchAnnotationsToDoc(doc, annotations), [doc, annotations])
  const { bookmarks, bookmarkedKeys, toggleBookmark, removeBookmark } = useBookmarks(doc, tr, false)
  const tocItems = useMemo(() => buildToc(doc, tr, false, tocDepth), [doc, tr, tocDepth])
  const live = useRef({ onProgress, onActiveBlock, onUnavailable, lang, linked, toggleBookmark })
  live.current = { onProgress, onActiveBlock, onUnavailable, lang, linked, toggleBookmark }

  // ---- Coordinates ----
  const pageView = useCallback((i: number) => (engine.current?.view.getPageView(i) as PageView | undefined) ?? null, [])
  /** The page under a screen point and the point in the page's own coordinates. */
  const pointAt = useCallback(
    (clientX: number, clientY: number, target: EventTarget | null) => {
      const div = (target as HTMLElement | null)?.closest?.<HTMLElement>('.pdfViewer .page')
      const pageIndex = Number(div?.dataset.pageNumber) - 1
      const v = div ? pageView(pageIndex) : null
      if (!div || !v) return null
      const box = div.getBoundingClientRect()
      const [x, y] = v.viewport.convertToPdfPoint(clientX - box.left, clientY - box.top)
      return { pageIndex, x, y }
    },
    [pageView]
  )
  const toScreen = useCallback(
    (pageIndex: number, r: Rect): DOMRect | null => {
      const v = pageView(pageIndex)
      // One page at a time: the others are not there.
      if (!v?.div.isConnected) return null
      const box = v.div.getBoundingClientRect()
      const [x0, y0, x1, y1] = boxIn(v.viewport, r)
      return new DOMRect(box.left + x0, box.top + y0, x1 - x0, y1 - y0)
    },
    [pageView]
  )

  // ---- Drawing on the pages ----
  const layer = useCallback(
    (pageIndex: number, over: boolean, group: string): HTMLElement | null => {
      const v = pageView(pageIndex)
      if (!v?.div.querySelector('.canvasWrapper')) return null
      const cls = over ? 'rd-over' : 'rd-under'
      let el = v.div.querySelector<HTMLElement>(`:scope > .${cls}`)
      if (!el) {
        el = document.createElement('div')
        el.className = cls
        v.div.append(el)
      }
      let g = el.querySelector<HTMLElement>(`:scope > [data-g="${group}"]`)
      if (!g) {
        g = document.createElement('div')
        g.dataset.g = group
        el.append(g)
      }
      return g
    },
    [pageView]
  )
  /** Adds one element per rectangle; sizes are shares of the page, so zooming needs no redraw. */
  const draw = useCallback(
    (g: HTMLElement, pageIndex: number, rects: Rect[], cls: string, color?: string) => {
      const vp = pageView(pageIndex)?.viewport
      if (!vp) return []
      return rects.map(r => {
        const [x0, y0, x1, y1] = boxIn(vp, r)
        const el = document.createElement('div')
        el.className = cls
        el.style.cssText = `left:${(x0 / vp.width) * 100}%;top:${(y0 / vp.height) * 100}%;width:${((x1 - x0) / vp.width) * 100}%;height:${((y1 - y0) / vp.height) * 100}%`
        if (color) el.style.setProperty('--c', color)
        g.append(el)
        return el
      })
    },
    [pageView]
  )

  // ---- Where the annotations are ----
  /** Annotations made in the text view have no place in the PDF until they are uploaded: find their words. */
  const [found, setFound] = useState<Map<string, PdfPageRects[]>>(new Map())
  const homeless = useMemo(
    () => annotations.filter(a => a.syncState !== 'pending-delete' && (!a.position?.rects?.length || isPlaceholder(a.position)) && !a.position?.paths?.length),
    [annotations]
  )
  const sentenceSpans = useCallback(
    (annId: string): PdfPageRects[] => {
      const out: PdfPageRects[] = []
      for (const [key, marks] of annMap.bySentence) {
        if (marks.some(m => m.annotation.id === annId)) out.push(...(index?.byKey.get(key)?.spans ?? []))
      }
      const unit = annMap.targetKey.get(annId)
      if (!out.length && unit) out.push(...(index?.byKey.get(unit)?.spans.slice(0, 1) ?? []))
      return out
    },
    [annMap, index]
  )
  const homelessId = homeless.map(a => `${a.id}|${a.text}`).join('\n')
  useEffect(() => {
    const marks = homeless.filter(a => a.text.trim().length > 1 && (a.annotationType === 'highlight' || a.annotationType === 'underline'))
    if (!index || !marks.length) return
    let gone = false
    const order = (a: Annotation) => (a.anchor ? a.anchor.unitId * 1000 + a.anchor.sentenceIndex : 0)
    void api
      .paperPdfAlign(doc.id, [...marks].sort((a, b) => order(a) - order(b)).map(a => ({ key: a.id, text: a.text })))
      .then(list => {
        if (gone) return
        const next = new Map<string, PdfPageRects[]>()
        for (const hit of list) {
          // The same words can occur elsewhere: they must be in the sentence the annotation belongs to.
          const home = sentenceSpans(hit.key)
          const first = hit.spans[0]
          const r = first?.rects[0]
          const cx = r ? (r[0] + r[2]) / 2 : 0
          const cy = r ? (r[1] + r[3]) / 2 : 0
          if (!home.length || home.some(s => s.pageIndex === first?.pageIndex && s.rects.some(q => inside(q, cx, cy, 4)))) next.set(hit.key, hit.spans)
        }
        setFound(next)
      })
      .catch(() => {})
    return () => {
      gone = true
    }
    // `homelessId` stands for the list, which is new on every sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id, index, homelessId])
  const placed = useMemo(() => {
    const lost = new Set(homeless.map(a => a.id))
    const out: { ann: Annotation; spans: PdfPageRects[] }[] = []
    for (const ann of draft ? [...annotations, draft] : annotations) {
      if (ann.syncState === 'pending-delete') continue
      const p = ann.position
      const spans =
        p && !lost.has(ann.id)
          ? [{ pageIndex: p.pageIndex, rects: p.rects ?? [] }, ...(p.nextPageRects?.length ? [{ pageIndex: p.pageIndex + 1, rects: p.nextPageRects }] : [])]
          : (found.get(ann.id) ?? sentenceSpans(ann.id))
      if (spans.length) out.push({ ann, spans })
    }
    return out
  }, [annotations, draft, homeless, found, sentenceSpans])
  const placedRef = useRef(placed)
  placedRef.current = placed
  const annsAt = useCallback((pageIndex: number, x: number, y: number) => {
    const hits: { id: string; rect: Rect; size: number }[] = []
    for (const { ann, spans } of placedRef.current) {
      // Text boxes take their clicks themselves (`pdfBoxes`).
      if (ann.annotationType === 'text' && ann.position?.rects?.length) continue
      let rects = spans.filter(s => s.pageIndex === pageIndex).flatMap(s => s.rects)
      if (ann.position?.paths?.length && ann.position.pageIndex === pageIndex) {
        rects = ann.position.paths.map(p => {
          const xs = p.filter((_, i) => i % 2 === 0)
          const ys = p.filter((_, i) => i % 2 === 1)
          return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
        })
      }
      const rect = rects.find(r => inside(r, x, y, ann.annotationType === 'note' ? 3 : 1))
      if (rect) hits.push({ id: ann.id, rect, size: rects.reduce((n, r) => n + (r[2] - r[0]) * (r[3] - r[1]), 0) })
    }
    // The smallest is the innermost of nested marks.
    return hits.sort((a, b) => a.size - b.size)
  }, [])

  const paintAnnotations = useCallback(
    (pageIndex: number) => {
      const g = layer(pageIndex, false, 'ann')
      const notes = layer(pageIndex, true, 'note')
      if (!g || !notes) return
      g.textContent = ''
      notes.textContent = ''
      for (const { ann, spans } of placedRef.current) {
        const kind = ann.annotationType
        // `pdfBoxes` draws these.
        if ((kind === 'text' || kind === 'image') && ann.position?.rects?.length) continue
        const paths = ann.position?.pageIndex === pageIndex ? ann.position.paths : undefined
        if (kind === 'ink' && paths?.length) {
          const vp = pageView(pageIndex)!.viewport
          const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
          svg.setAttribute('viewBox', `0 0 ${vp.width} ${vp.height}`)
          svg.setAttribute('class', 'rd-ink')
          for (const p of paths) {
            const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline')
            const pts: string[] = []
            for (let i = 0; i + 1 < p.length; i += 2) pts.push(vp.convertToViewportPoint(p[i]!, p[i + 1]!).join(','))
            line.setAttribute('points', pts.join(' '))
            line.setAttribute('fill', 'none')
            line.setAttribute('stroke', ann.color)
            line.setAttribute('stroke-linecap', 'round')
            line.setAttribute('stroke-width', String((ann.position?.width ?? 2) * (vp.width / (engine.current!.pages[pageIndex]?.width || vp.width))))
            svg.append(line)
          }
          g.append(svg)
          continue
        }
        const cls = kind === 'highlight' ? 'rd-hl' : kind === 'underline' ? 'rd-ul' : 'rd-box'
        for (const s of spans) {
          if (s.pageIndex !== pageIndex) continue
          if (kind === 'note') draw(notes, pageIndex, s.rects.slice(0, 1), 'rd-note', ann.color).forEach(el => (el.innerHTML = NOTE))
          else draw(g, pageIndex, s.rects, cls, ann.color)
        }
      }
    },
    [draw, layer, pageView]
  )
  /** Holds a part of a page over the paper, as live as the page. */
  const cutOut = useRef(async (_pageIndex: number, _rect: Rect) => {})
  cutOut.current = async (pageIndex, rect) => {
    const pdf = engine.current?.pdf
    const near = toScreen(pageIndex, rect)
    if (!pdf || !near) return
    const label = t('Page {n}', { n: engine.current?.labels?.[pageIndex] || pageIndex + 1 })
    await openPiece({ docId: doc.id, label, spot: { pageIndex, rect: rect.map(v => Math.round(v * 10) / 10) as Rect } }, near)
  }
  const boxes = usePdfBoxes({
    docId: doc.id,
    ready,
    annotations,
    container,
    pageView,
    layer,
    pages: () => engine.current?.pages ?? [],
    label: i => engine.current?.labels?.[i] || String(i + 1),
    openCard: (id, pageIndex, rect) => {
      const r = toScreen(pageIndex, rect)
      if (r) setAnnPop(annPopAt([id], r))
    },
    closeCard: () => setAnnPop(null),
    cardOpen: !!annPop,
    onCreate: input => onCreateAnnotation(input, doc.id),
    onUpdate: (id, patch) => onUpdateAnnotation(id, patch, doc.id),
    onDelete: onDeleteAnnotation,
    onCut: (pageIndex, rect) => void cutOut.current(pageIndex, rect).catch(e => setCutError(errorText(e))),
    shared: sharedTool,
  })
  const boxTool = useRef(boxes.tool)
  boxTool.current = boxes.tool
  // The tools are out of sight, as while the dock takes a question.
  const { setTool: takeTool } = boxes
  useEffect(() => {
    if (!controls && boxTool.current) takeTool(null)
  }, [controls, takeTool])
  // The frame of the box whose card is open has grips on it.
  const { select: selectBox, paint: paintBoxes } = boxes
  useEffect(() => {
    if (!annPop) return
    const a = annotations.find(x => x.id === annPop.activeId || x.localId === annPop.activeId)
    if (a) selectBox(a.annotationType === 'text' || a.annotationType === 'image' ? a.id : null)
    // The card's own changes; the list is new on every sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [annPop, selectBox])
  const paintPins = useCallback(
    (pageIndex: number) => {
      const g = layer(pageIndex, true, 'pin')
      if (!g) return
      g.textContent = ''
      for (const key of bookmarkedKeys) {
        const s = index?.byKey.get(key)?.spans[0]
        const r = s?.pageIndex === pageIndex ? s.rects[0] : undefined
        const vp = pageView(pageIndex)?.viewport
        if (!r || !vp) continue
        const [x0, y0] = boxIn(vp, r)
        const pin = document.createElement('button')
        pin.type = 'button'
        pin.className = 'rd-pin'
        pin.dataset.pin = key
        pin.title = t('Remove bookmark')
        pin.setAttribute('aria-label', t('Remove bookmark'))
        pin.style.cssText = `left:${(x0 / vp.width) * 100}%;top:${(y0 / vp.height) * 100}%`
        pin.innerHTML = PIN
        g.append(pin)
      }
    },
    [bookmarkedKeys, index, layer, pageView]
  )
  /** The reading guide's sentences, and a button in the margin of each passage with code. */
  const marks = usePaperMarks(doc, lang)
  const paintAids = useCallback(
    (pageIndex: number) => {
      const g = layer(pageIndex, false, 'guide')
      const pins = layer(pageIndex, true, 'code')
      const vp = pageView(pageIndex)?.viewport
      if (!g || !pins || !vp) return
      g.textContent = ''
      pins.textContent = ''
      if (!index) return
      for (const [key, kind] of marks.guide)
        for (const s of index.byKey.get(key)?.spans ?? []) if (s.pageIndex === pageIndex) draw(g, pageIndex, s.rects, `rd-guide k-${kind}`)
      const taken: Rect[] = []
      for (const [key, name] of marks.code) {
        const block = key.startsWith('b:') ? Number(key.slice(2)) : index.byKey.get(key)?.block
        const spot = key.startsWith('b:') ? blockSpot(index, doc, block!) : index.byKey.get(key)?.spans.map(s => ({ pageIndex: s.pageIndex, rect: s.rects[0]! }))[0]
        if (!spot || spot.pageIndex !== pageIndex) continue
        // A sentence can start in the middle of a line; the button belongs in the column's margin.
        let left = spot.rect[0]
        for (const p of index.byKey.values())
          if (p.block === block) for (const s of p.spans) if (s.pageIndex === pageIndex) for (const r of s.rects) if (r[0] < spot.rect[2] && r[2] > spot.rect[0]) left = Math.min(left, r[0])
        const [x0, y0, , y1] = boxIn(vp, [left, spot.rect[1], spot.rect[2], spot.rect[3]])
        let y = key.startsWith('b:') ? (y0 + y1) / 2 - 10 : y0
        while (taken.some(r => Math.abs(r[0] - x0) < 24 && Math.abs(r[1] - y) < 20)) y += 21
        taken.push([x0, y, x0, y])
        const pin = document.createElement('button')
        pin.type = 'button'
        pin.className = `code-pin${bookmarkedKeys.has(key) ? ' beside' : ''}`
        pin.dataset.code = key
        pin.title = t('Show the code: {name}', { name })
        pin.setAttribute('aria-label', pin.title)
        pin.style.cssText = `left:${(x0 / vp.width) * 100}%;top:${(y / vp.height) * 100}%`
        pin.innerHTML = CODE_ICON
        pins.append(pin)
      }
    },
    [bookmarkedKeys, doc, draw, index, layer, marks, pageView]
  )
  // ---- Memos beside the pages ----
  /** Long memos that were opened. */
  const unfolded = useRef(new Set<string>())
  const paintMemos = useCallback(
    (pageIndex: number) => {
      const g = layer(pageIndex, true, 'memo')
      const v = pageView(pageIndex)
      const box = container.current
      if (!g || !v || !box) return
      g.textContent = ''
      if (!margins) return
      const page = v.div.getBoundingClientRect()
      const view = box.getBoundingClientRect()
      const fits = box.scrollWidth <= box.clientWidth + 1
      const { width, height } = v.viewport
      const two = spreadRef.current
      const all: { ann: Annotation; side: 'left' | 'right'; x: number; y: number }[] = []
      for (const { ann, spans } of placedRef.current) {
        const first = spans[0]
        // The words of a text box are on the page already.
        if (!ann.comment.trim() || ann.annotationType === 'text' || first?.pageIndex !== pageIndex || !first.rects.length) continue
        const boxed = first.rects.map(r => boxIn(v.viewport, r))
        const x0 = Math.min(...boxed.map(r => r[0]))
        const x1 = Math.max(...boxed.map(r => r[2]))
        // Of two pages side by side each has only its outer margin.
        const side = two ? (pageIndex % 2 ? 'right' : 'left') : (x0 + x1) / 2 < width / 2 ? 'left' : 'right'
        all.push({ ann, side, x: side === 'left' ? x0 : x1, y: Math.min(...boxed.map(r => r[1])) })
      }
      for (const side of ['left', 'right'] as const) {
        const room = !fits ? 0 : side === 'left' ? page.left - view.left : view.left + box.clientWidth - page.right
        const wide = split || heldRef.current ? 0 : memoWidth(room, side === 'right')
        // Without room for its words a memo is a small mark at the page's edge. A sticky note is one already.
        const mine = all.filter(m => m.side === side && (wide || m.ann.annotationType !== 'note')).sort((a, b) => a.y - b.y)
        const cards = mine.map(({ ann }) => {
          const id = ann.localId ?? ann.id
          const memo = document.createElement('div')
          memo.className = `memo ${side}${wide ? '' : ' small'}`
          memo.style.setProperty('--c', ann.color)
          const card = document.createElement('div')
          card.className = 'memo-card'
          card.dataset.memo = ann.id
          const text = document.createElement('button')
          text.type = 'button'
          text.className = 'memo-text'
          text.title = wide ? t('Edit the memo') : ann.comment.trim()
          if (wide) {
            card.style.width = `${wide}px`
            text.textContent = ann.comment.trim()
          } else {
            text.setAttribute('aria-label', ann.comment.trim())
            text.innerHTML = MEMO
          }
          card.append(text)
          memo.append(card)
          g.append(memo)
          if (wide) {
            const open = unfolded.current.has(id)
            if (!open) text.classList.add('folded')
            if (open || text.scrollHeight > text.clientHeight + 2) {
              const more = document.createElement('button')
              more.type = 'button'
              more.className = 'memo-more'
              more.dataset.more = id
              more.textContent = open ? t('Show less') : t('Show more')
              card.append(more)
            }
          }
          return { memo, card }
        })
        const heights = cards.map(c => c.card.offsetHeight)
        const tops = stack(mine.map((m, i) => ({ at: m.y - (wide ? 7 : 0), height: heights[i]! })), height, wide ? 8 : 3)
        cards.forEach(({ memo, card }, i) => {
          const top = tops[i]!
          card.style.top = `${top}px`
          if (!wide) return
          // From the passage to the page's edge, and on to the memo.
          const { x, y } = mine[i]!
          const edge = side === 'left' ? 0 : width
          const to = side === 'left' ? -13 : width + 13
          const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
          svg.setAttribute('class', 'memo-line')
          svg.setAttribute('aria-hidden', 'true')
          const line = document.createElementNS('http://www.w3.org/2000/svg', 'path')
          line.setAttribute('d', `M${x} ${y + 7}H${edge}L${to} ${top + 15}`)
          svg.append(line)
          memo.prepend(svg)
        })
      }
    },
    [layer, margins, pageView, split]
  )
  /** The marked sentence, kept so a page drawn later shows it too. */
  const hovered = useRef('')
  const hoverLayers = useRef<HTMLElement[]>([])
  const paintHover = useCallback(
    (key: string) => {
      for (const g of hoverLayers.current) g.textContent = ''
      hoverLayers.current = []
      hovered.current = key
      for (const s of indexRef.current?.byKey.get(key)?.spans ?? []) {
        const g = layer(s.pageIndex, false, 'hover')
        if (!g) continue
        draw(g, s.pageIndex, s.rects, 'rd-hover')
        hoverLayers.current.push(g)
      }
    },
    [draw, layer]
  )
  const flashing = useRef<{ spans: PdfPageRects[]; until: number } | null>(null)
  const paintFlash = useCallback(
    (only?: number) => {
      const f = flashing.current
      if (!f || performance.now() > f.until) return
      for (const s of f.spans) {
        if (only !== undefined && s.pageIndex !== only) continue
        const g = layer(s.pageIndex, false, 'flash')
        if (!g) continue
        g.textContent = ''
        const els = draw(g, s.pageIndex, s.rects, 'rd-flash')
        window.setTimeout(() => els.forEach(e => e.remove()), 1400)
      }
    },
    [draw, layer]
  )
  const flash = useCallback(
    (spans: PdfPageRects[]) => {
      // Long enough for a page that still has to be drawn.
      flashing.current = { spans, until: performance.now() + 2500 }
      paintFlash()
    },
    [paintFlash]
  )
  const painters = useRef({ paintAids, paintAnnotations, paintBoxes, paintMemos, paintPins, paintFlash })
  painters.current = { paintAids, paintAnnotations, paintBoxes, paintMemos, paintPins, paintFlash }
  const paintAllMemos = useCallback(() => {
    for (let i = 0; i < (engine.current?.pages.length ?? 0); i++) painters.current.paintMemos(i)
  }, [])
  useEffect(() => {
    if (ready) paintAllMemos()
  }, [ready, placed, paintMemos, paintAllMemos])
  useEffect(() => {
    for (let i = 0; i < (ready?.pages.length ?? 0); i++) paintAnnotations(i)
  }, [ready, placed, paintAnnotations])
  useEffect(() => {
    for (let i = 0; i < (ready?.pages.length ?? 0); i++) paintAids(i)
  }, [ready, paintAids])
  useEffect(() => {
    for (let i = 0; i < (ready?.pages.length ?? 0); i++) paintPins(i)
  }, [ready, paintPins])

  // ---- Moving around ----
  const here = useCallback((): Place | null => {
    const box = container.current?.getBoundingClientRect()
    if (!box || !engine.current) return null
    for (let i = 0; i < engine.current.pages.length; i++) {
      const v = pageView(i)
      const r = v?.div.getBoundingClientRect()
      if (v && r && r.bottom > box.top + 6) return { pageIndex: i, y: v.viewport.convertToPdfPoint(0, Math.max(0, box.top - r.top))[1] }
    }
    return null
  }, [pageView])
  /** One page at a time: brings the page on screen before a place in it is looked for. */
  const showPage = useCallback(
    (pageIndex: number) => {
      const view = engine.current?.view
      if (view?.scrollMode === SCROLL_PAGE && !pageView(pageIndex)?.div.isConnected) view.currentPageNumber = pageIndex + 1
    },
    [pageView]
  )
  const scrollTo = useCallback(
    (pageIndex: number, rect: Rect, how: 'top' | 'center', smooth = true) => {
      const el = container.current
      showPage(pageIndex)
      const at = toScreen(pageIndex, rect)
      if (!el || !at) return
      const box = el.getBoundingClientRect()
      const lead = how === 'top' ? 24 : Math.max(60, (box.height - Math.min(at.height, box.height)) / 2 - 30)
      const top = Math.max(0, el.scrollTop + at.top - box.top - lead)
      // Zoomed in past the window's width: bring the right column into view.
      const left = el.scrollWidth > el.clientWidth + 4 && (at.left < box.left || at.right > box.right) ? Math.max(0, el.scrollLeft + at.left - box.left - 40) : el.scrollLeft
      // Gliding over many pages would draw every one of them on the way.
      el.scrollTo({ top, left, behavior: smooth && Math.abs(top - el.scrollTop) < box.height * 2.5 ? 'smooth' : 'auto' })
    },
    [showPage, toScreen]
  )
  /** Puts a line of the paper at the top of the view, at once. */
  const putAt = useCallback(
    (place: Place) => {
      const el = container.current
      showPage(place.pageIndex)
      const at = toScreen(place.pageIndex, [0, place.y, 1, place.y])
      if (el && at) el.scrollTo({ top: el.scrollTop + at.top - el.getBoundingClientRect().top, behavior: 'auto' })
    },
    [showPage, toScreen]
  )
  /** How the pages are shown, which a zoom belongs to. */
  const frame = useCallback(() => (split ? 'split' : spreadRef.current ? 'two' : 'one'), [split])
  /** A place as it looks: its sentence, its name, the zoom and how far it is moved sideways. */
  const spotAt = useCallback(
    (at: Place, zoom: Zoom = zoomed.current, left = (container.current?.scrollLeft ?? 0) / (engine.current?.view.currentScale || 1)): Spot => {
      const idx = indexRef.current
      const s = idx ? (firstSentenceBelow(idx, at.pageIndex, at.y - 4) ?? firstSentenceBelow(idx, at.pageIndex + 1, Infinity)) : null
      const page = engine.current?.labels?.[at.pageIndex] || String(at.pageIndex + 1)
      return { s, dy: 0, label: sectionName(docRef.current, s) || t('Page {n}', { n: page }), pdf: { ...at, left, zoom, frame: frame() } }
    },
    [frame]
  )
  const spotHere = useCallback((): Spot | null => {
    const at = here()
    return at && spotAt(at)
  }, [here, spotAt])
  const applyZoomRef = useRef<(to: Zoom) => void>(() => {})
  /** Shows a place just as it was. False when it can't be found yet. */
  const putSpot = useCallback(
    (spot: Spot): boolean => {
      if (spot.pdf) {
        const { zoom, left, frame: was, ...at } = spot.pdf
        if (was === frame() && zoom !== zoomed.current) applyZoomRef.current(zoom)
        putAt(at)
        if (container.current && engine.current) container.current.scrollLeft = left * engine.current.view.currentScale
        return true
      }
      const first = spot.s ? indexRef.current?.byKey.get(spot.s)?.spans[0] : null
      if (!first) return false
      scrollTo(first.pageIndex, first.rects[0]!, 'top', false)
      return true
    },
    [frame, putAt, scrollTo]
  )
  const goAlong = useCallback(
    (by: -1 | 1) => {
      const to = step(trailOf, by, spotHere())
      if (to) putSpot(to)
    },
    [trailOf, spotHere, putSpot]
  )
  /** Goes to a place and remembers this one for the Back button. */
  const leap = useCallback(
    (pageIndex: number, rect: Rect, how: 'top' | 'center', marks?: PdfPageRects[], kind: 'visit' | 'walk' = 'visit') => {
      if (heldRef.current) return anchor?.leap?.({ pageIndex, rect, how, marks })
      const from = spotHere()
      if (from) leave(trailOf, from, kind)
      scrollTo(pageIndex, rect, how)
      if (marks) flash(marks)
    },
    [anchor, flash, scrollTo, spotHere, trailOf]
  )
  const spotOf = useCallback((target: LinkTarget): { pageIndex: number; rect: Rect; spans: PdfPageRects[] } | null => {
    const idx = indexRef.current
    if (!idx) return null
    if (target.ref !== undefined) {
      const spans = idx.byKey.get(`ref:${target.ref}`)?.spans
      const first = spans?.[0]
      return first ? { pageIndex: first.pageIndex, rect: first.rects[0]!, spans: spans! } : null
    }
    if (target.float) return { ...target.float, spans: [{ pageIndex: target.float.pageIndex, rects: [target.float.rect] }] }
    if (target.block === undefined) return null
    const spot = blockSpot(idx, docRef.current, target.block)
    return spot && { ...spot, spans: [{ pageIndex: spot.pageIndex, rects: [spot.rect] }] }
  }, [])
  const jumpToSentence = useCallback(
    (key: string, how: 'top' | 'center' = 'center') => {
      const spans = indexRef.current?.byKey.get(key)?.spans
      const first = spans?.[0]
      if (!first) return false
      leap(first.pageIndex, first.rects[0]!, how, spans, 'walk')
      return true
    },
    [leap]
  )
  const jumpToHeading = useCallback((unitId: number) => void jumpToSentence(`${unitId}:0`, 'top'), [jumpToSentence])

  // ---- Links ----
  const resolveDest = useCallback(async (dest: unknown): Promise<{ pageIndex: number; x: number | null; y: number | null; name: string | null } | null> => {
    const pdf = engine.current?.pdf
    if (!pdf) return null
    const name = typeof dest === 'string' ? dest : null
    const d = (name ? await pdf.getDestination(name) : dest) as [unknown, { name?: string }, ...(number | null)[]] | null
    if (!Array.isArray(d)) return null
    const page = d[0]
    const pageIndex = typeof page === 'number' ? page : await pdf.getPageIndex(page as Parameters<typeof pdf.getPageIndex>[0])
    const kind = d[1]?.name
    const n = (i: number) => (typeof d[i] === 'number' ? (d[i] as number) : null)
    if (kind === 'XYZ') return { pageIndex, x: n(2), y: n(3), name }
    if (kind === 'FitH' || kind === 'FitBH') return { pageIndex, x: null, y: n(2), name }
    if (kind === 'FitR') return { pageIndex, x: n(2), y: n(5), name }
    return { pageIndex, x: null, y: null, name }
  }, [])
  const pageTexts = useRef(new Map<number, Promise<TextBit[]>>())
  useEffect(() => pageTexts.current.clear(), [ready])
  /** What a place in the PDF is. Which paper is cited is told by the words that stand there, not only by what is near. */
  const targetOf = useCallback(
    async (to: { pageIndex: number; x: number | null; y: number | null; name: string | null }): Promise<{ target: LinkTarget; printed?: PrintedEntry }> => {
      const target = indexRef.current ? targetAt(indexRef.current, docRef.current, to.pageIndex, to.x, to.y, to.name) : {}
      const pdf = engine.current?.pdf
      if (!pdf || to.y === null || (target.ref === undefined && !/^(cite|bib)/i.test(to.name ?? ''))) return { target }
      let text = pageTexts.current.get(to.pageIndex)
      if (!text) {
        text = pdf.getPage(to.pageIndex + 1).then(async p => (await p.getTextContent()).items.filter((x): x is typeof x & TextBit => 'str' in x))
        pageTexts.current.set(to.pageIndex, text)
      }
      const entry = entryAt(await text, to.x, to.y, buildReferenceIndex(docRef.current), target.ref)
      if (!entry) return { target }
      return entry.num === null ? { target: {}, printed: entry } : { target: { ref: entry.num }, printed: entry }
    },
    []
  )
  const follow = useCallback(
    async (dest: unknown) => {
      const to = await resolveDest(dest).catch(() => null)
      if (!to) return
      const { target, printed } = await targetOf(to)
      // Where it is printed is surer than where it was matched.
      if (printed) return leap(to.pageIndex, printed.rect, 'center', [{ pageIndex: to.pageIndex, rects: [printed.rect] }])
      const spot = spotOf(target)
      if (spot && spot.pageIndex === to.pageIndex) return leap(spot.pageIndex, spot.rect, spot.rect[3] - spot.rect[1] > 200 ? 'top' : 'center', spot.spans)
      const p = engine.current?.pages[to.pageIndex]
      const y = to.y ?? (p ? p.bottom + p.height : 0)
      const x = to.x ?? p?.left ?? 0
      leap(to.pageIndex, [x, y - 12, x + 1, y], 'top', to.y === null ? undefined : [{ pageIndex: to.pageIndex, rects: [[x, y - 12, Math.max(x + 60, (p?.left ?? 0) + (p?.width ?? 200) * 0.45), y]] }])
    },
    [leap, resolveDest, spotOf, targetOf]
  )
  const followRef = useRef(follow)
  followRef.current = follow

  // ---- Zoom ----
  /** How large an upright page is when it fits, with the memos beside it or without. Null for a page that lies. */
  const fitScale = useCallback((to: Zoom, roomy = roomyRef.current): number | null => {
    const view = engine.current?.view
    const room = container.current?.clientWidth
    const page = view?.getPageView(view.currentPageNumber - 1) as { width: number; height: number; scale: number } | undefined
    if (!room || !page || page.width > page.height) return null
    const pages = (page.width / page.scale) * (spreadRef.current ? 2 : 1)
    const alone = to === 'auto' ? Math.min(1.25, room / pages) : room / pages
    return roomy ? Math.min(alone, widthBeside(room, alone * pages) / pages) : alone
  }, [])
  /** The room there was when the zoom was last applied. */
  const fitted = useRef('')
  const applyZoom = useCallback(
    (to: Zoom) => {
      const view = engine.current?.view
      const box = container.current
      if (!view || !box) return
      fitted.current = `${box.clientWidth} ${box.clientHeight}`
      stretched(box, 1)
      zoomed.current = to
      setZoomShown(to)
      setting.current = true
      try {
        if (to === 'print') view.currentScale = printScale()
        else if (!isFit(to)) view.currentScale = Number(to)
        else {
          const beside = roomyRef.current ? fitScale(to) : null
          // The memos take their room from the pages, up to a point.
          if (beside !== null && beside < fitScale(to, false)! - 0.001) view.currentScale = beside
          else view.currentScaleValue = to
        }
      } finally {
        setting.current = false
      }
      if (!split && !before.current) localStorage.setItem(scaleKey(spreadRef.current), to)
    },
    [split, fitScale]
  )

  applyZoomRef.current = applyZoom

  // ---- Loading ----
  // Before the view goes: the effects below are cleaned up only after that.
  useLayoutEffect(
    () => () => {
      if (engine.current) keepPages(doc.id, engine.current.view)
    },
    [doc.id]
  )
  const reloaded = useRef(reloadKey)
  useEffect(() => {
    const host = stage.current
    if (!host) return
    let dead = false
    let destroy: (() => void) | undefined
    const box = document.createElement('div')
    box.className = 'pdf-scroll'
    box.tabIndex = -1
    // pdf.js measures its invisible text in the default font of the page's language; with the app's (say,
    // Korean) the browser would lay it out in another font, and selections would miss the letters.
    box.lang = 'en'
    const inner = document.createElement('div')
    inner.className = 'pdfViewer'
    box.append(inner)
    host.prepend(box)
    container.current = box
    // The unseen letters one selects are laid out only when the wheel rests: thousands of them come with each page that scrolls by.
    let resting = 0
    const rest = () => {
      resting = 0
      box.classList.remove('moving')
    }
    const wait = () => {
      window.clearTimeout(resting)
      resting = window.setTimeout(rest, 140)
    }
    const wheel = (e: WheelEvent) => {
      if (!resting && !e.ctrlKey && !e.metaKey && !e.buttons) {
        // Pages that have theirs keep them, and what is marked in them.
        for (const page of inner.querySelectorAll('.page')) page.classList.toggle('lettered', !!page.querySelector('.textLayer span'))
        box.classList.add('moving')
      }
      if (box.classList.contains('moving')) wait()
    }
    box.addEventListener('wheel', wheel, { passive: true })
    // One who takes the pointer up at once wants to select.
    box.addEventListener('pointerdown', rest, true)
    // Where the paper is as wide as its room, it goes on under the scrollbar, up to the round corners.
    const lap = () => {
      const first = inner.querySelector('.page')
      const last = first?.parentElement === inner ? first : first?.parentElement?.lastElementChild
      const from = box.getBoundingClientRect().left
      box.classList.toggle('fills', !!first && !!last && first.getBoundingClientRect().left <= from + 1 && last.getBoundingClientRect().right >= from + box.clientWidth - 1)
    }
    const room = new ResizeObserver(lap)
    room.observe(box)
    room.observe(inner)
    engine.current = null
    setReady(null)
    setError(null)
    setAnnPop(null)
    setTools(null)
    previews.close()
    viewLink.emit('', 'pdf')
    void (async () => {
      try {
        if (reloaded.current !== reloadKey) forgetPages(doc.id)
        const file = acquirePdf(doc.id, reloaded.current !== reloadKey)
        reloaded.current = reloadKey
        destroy = file.release
        const [{ core, viewer }, { pdf, labels, pages, measured }] = await Promise.all([loadPdfjs(), file.opened])
        if (dead) return
        const bus = new viewer.EventBus()
        const links = new viewer.PDFLinkService({ eventBus: bus })
        links.goToDestination = dest => followRef.current(dest)
        links.addLinkAttributes = (link, url) => {
          link.href = url
          link.title = url
          link.onclick = () => {
            void api.openExternalUrl(url).catch(() => {})
            return false
          }
        }
        const view = new viewer.PDFViewer({
          container: box,
          viewer: inner,
          eventBus: bus,
          linkService: links,
          findController: new viewer.PDFFindController({ eventBus: bus, linkService: links }),
          annotationMode: core.AnnotationMode.ENABLE,
          removePageBorders: true,
          enableSelectionRendering: false,
        })
        links.setViewer(view)
        const made: Engine = { measured, pdf, view, bus, pages, labels }
        engine.current = made
        bus.on('pagesinit', () => {
          if (dead) return
          if (spreadRef.current) view.spreadMode = SPREAD_ODD
          if (pagedRef.current || heldRef.current) view.scrollMode = SCROLL_PAGE
          // A column in split view is too narrow for the size kept for a whole window.
          applyZoom(heldRef.current && before.current ? sizeOf(before.current.scale) : split || heldRef.current ? 'page-width' : keptZoom(spreadRef.current))
          showKept(doc.id, view)
          setReady(made)
        })
        bus.on('pagechanging', (e: { pageNumber: number }) => setPage(e.pageNumber))
        bus.on('scalechanging', (e: { scale: number; presetValue?: string }) => {
          setScale(e.scale)
          lap()
          if (!setting.current && !e.presetValue) {
            // Pinched, or changed by a key.
            zoomed.current = e.scale.toFixed(3)
            setZoomShown(zoomed.current)
            if (!split && !before.current) localStorage.setItem(scaleKey(spreadRef.current), zoomed.current)
          }
          showZoom.current()
          setTools(null)
          setAnnPop(null)
          for (let i = 0; i < made.pages.length; i++) painters.current.paintMemos(i)
        })
        const drawn = (e: { pageNumber: number }) => {
          painters.current.paintAids(e.pageNumber - 1)
          painters.current.paintAnnotations(e.pageNumber - 1)
          painters.current.paintBoxes(e.pageNumber - 1)
          painters.current.paintPins(e.pageNumber - 1)
          painters.current.paintMemos(e.pageNumber - 1)
          painters.current.paintFlash(e.pageNumber - 1)
        }
        bus.on('pagerender', drawn)
        bus.on('pagerendered', (e: { pageNumber: number }) => {
          dropKept(view, e.pageNumber - 1)
          drawn(e)
        })
        bus.on('textlayerrendered', (e: { pageNumber: number; error?: unknown }) => {
          const page = view.getPageView(e.pageNumber - 1) as { pdfPage?: PDFPageProxy; textLayer?: { div: HTMLElement } } | undefined
          if (e.error || !page?.pdfPage || !page.textLayer) return
          void alignLetters(core, pdf, page.pdfPage, page.textLayer.div).catch(() => {})
        })
        view.setDocument(pdf)
        links.setDocument(pdf, null)
        const release = destroy
        destroy = () => {
          view.setDocument(null as unknown as PDFDocumentProxy)
          links.setDocument(null, null)
          release()
        }
      } catch (e) {
        if (dead) return
        setError(errorText(e))
        live.current.onUnavailable()
      }
    })()
    return () => {
      dead = true
      room.disconnect()
      window.clearTimeout(resting)
      engine.current = null
      container.current = null
      destroy?.()
      box.remove()
    }
  }, [doc.id, reloadKey])

  // Find the paper's sentences in the PDF. Asked for at once, answered while the PDF opens.
  useEffect(() => {
    if (doc.blocks.length && !indexCache.has(doc)) findSentences(doc)
  }, [doc])
  useEffect(() => {
    // Without its text yet there is nothing to look for.
    if (!ready || !doc.blocks.length) return setIndex(null)
    const known = indexCache.get(doc)
    if (known) return setIndex(known)
    let gone = false
    const { inputs, found, areas } = findSentences(doc)
    void Promise.all([found, ready.measured])
      .then(async ([list]) => {
        // Saved ones are there at once. The first time they take a moment, and the sentences don't wait for them.
        const soon = await Promise.race([areas, new Promise<undefined>(done => window.setTimeout(done, 150))])
        if (soon === undefined && !gone) setIndex(buildPdfIndex(doc, inputs, list, ready.pages))
        const made = buildPdfIndex(doc, inputs, list, ready.pages, soon ?? (await areas))
        indexCache.set(doc, made)
        if (!gone) setIndex(made)
      })
      // A scanned PDF has no text to match: the pages still show, without what depends on it.
      .catch(() => {})
    return () => {
      gone = true
    }
  }, [doc, ready])

  // Reopen where the paper was left: the last place in the PDF or the text.
  const restored = useRef<Engine | null>(null)
  const settled = useRef(false)
  useEffect(() => {
    const el = container.current
    if (!ready || !el) return
    const first = restored.current !== ready
    if (first) {
      restored.current = ready
      settled.current = false
    } else if (settled.current) return
    if (jumpTo || roaming) {
      settled.current = true
      return
    }
    // Looking something up when it was last on screen: that is still what is shown.
    const visit = visited(trailOf)
    if (visit?.pdf) {
      putSpot(visit)
      settled.current = true
      return
    }
    const text = loadPos(doc.id)
    let saved: ({ pageIndex: number; y: number; s: string | null } & Partial<NonNullable<Spot['pdf']>>) | null = null
    try {
      saved = JSON.parse(localStorage.getItem(placeKey(doc.id)) ?? 'null')
    } catch {
      /* unreadable: start from the text view's place */
    }
    if (!visit && saved && (text?.s ?? null) === saved.s) {
      putSpot({ s: saved.s, dy: 0, label: '', pdf: { pageIndex: saved.pageIndex, y: saved.y, left: saved.left ?? 0, zoom: saved.zoom ?? zoomed.current, frame: saved.frame ?? '' } })
      settled.current = true
      return
    }
    const key = visit?.s ?? text?.s
    if (!key) {
      settled.current = true
      return
    }
    const spot = index?.byKey.get(key)?.spans
    if (!index) return
    settled.current = true
    if (spot?.[0]) scrollTo(spot[0].pageIndex, spot[0].rects[0]!, 'top', false)
  }, [ready, index, doc.id, jumpTo, roaming, scrollTo, putSpot, trailOf])

  // Jumps asked for elsewhere: an annotation, `sentence:12:0`, `block:34` or `ref:Table 2`.
  const [placedFree, setPlacedFree] = useState(false)
  useEffect(() => {
    if (!jumpTo || !ready || (roaming && !placedFree)) return
    const [kind, ...rest] = jumpTo.id.split(':')
    const arg = rest.join(':')
    // A part of a page: `area:3:72,400,300,520`.
    if (kind === 'area') {
      const pageIndex = Number(rest[0])
      const rect = (rest[1] ?? '').split(',').map(Number)
      if (ready.pages[pageIndex] && rect.length === 4 && rect.every(Number.isFinite)) leap(pageIndex, rect as Rect, 'center', [{ pageIndex, rects: [rect as Rect] }])
      return onJumped()
    }
    // A link of the PDF, followed in the window of a piece.
    if (kind === 'dest') {
      void followRef.current(JSON.parse(arg))
      return onJumped()
    }
    const known = kind === 'block' || kind === 'sentence' || kind === 'ref'
    // Annotations carry their own place; everything else waits for the sentences.
    const ann = known ? null : placed.find(p => p.ann.id === jumpTo.id || p.ann.localId === jumpTo.id)
    if (ann) {
      const s = ann.spans.find(x => x.rects.length) ?? { pageIndex: ann.spans[0]!.pageIndex, rects: [] }
      const r = s.rects[0]
      if (r) leap(s.pageIndex, r, 'center', ann.spans)
      return onJumped()
    }
    if (!index) return
    if (kind === 'sentence') {
      if (!jumpToSentence(arg)) {
        const unit = Number(arg.split(':')[0])
        const near = [...index.byKey.keys()].find(k => k.startsWith(`${unit}:`))
        if (near) jumpToSentence(near)
      }
    } else if (kind === 'block' || kind === 'ref') {
      const hit = kind === 'ref' ? resolveGroundedCitation(arg, refIndex) : null
      const target: LinkTarget = kind === 'block' ? { block: Number(arg) } : { block: hit?.blockIndex, ref: hit?.refNum }
      let spot = spotOf(target)
      // A block that isn't matched: the next one that is.
      for (let b = (target.block ?? doc.blocks.length) + 1; !spot && b < doc.blocks.length; b++) spot = spotOf({ block: b })
      // An entry that isn't, either: the one beside it in the list.
      for (let d = 1; !spot && target.ref !== undefined && d < 6; d++) spot = spotOf({ ref: target.ref - d }) ?? spotOf({ ref: target.ref + d })
      if (spot) leap(spot.pageIndex, spot.rect, kind === 'block' ? 'top' : 'center', spot.spans)
    }
    onJumped()
  }, [jumpTo, ready, roaming, placedFree, index, placed, doc.blocks.length, refIndex, jumpToSentence, leap, onJumped, spotOf])

  // ---- Scrolling ----
  /** Until then, scrolling comes from the panel and must not send it anywhere. */
  const quietUntil = useRef(0)
  useEffect(() => {
    const el = container.current
    if (!ready || !el) return
    let raf = 0
    let slow = 0
    const paint = () => {
      raf = 0
      quickPages(doc.id, ready.view)
      const max = el.scrollHeight - el.clientHeight
      let ratio = max > 40 ? Math.min(1, Math.max(0, el.scrollTop / max)) : 0
      const one = ready.view.scrollMode === SCROLL_PAGE
      if (one) ratio = Math.min(1, (ready.view.currentPageNumber - 1 + (max > 40 ? ratio : 1)) / Math.max(1, ready.pages.length))
      if (progressBar.current) progressBar.current.style.transform = `scaleX(${ratio.toFixed(4)})`
      if (!el.closest('.split-scroll-pane')) setReadAt(ratio)
    }
    /** How much of the paper lies above, up to its references. */
    const readTo = (at: Place): number => {
      const share = (i: number, y: number) => {
        const p = ready.pages[i]
        return p?.height ? i + Math.min(1, Math.max(0, (p.bottom + p.height - y) / p.height)) : i
      }
      let end = ready.pages.length
      for (const [k, v] of indexRef.current?.byKey ?? []) {
        const first = k.startsWith('ref:') ? v.spans[0] : null
        if (first?.rects[0]) end = Math.min(end, share(first.pageIndex, first.rects[0][3]))
      }
      const page = pageView(at.pageIndex)?.div.offsetHeight ?? 0
      const seen = page ? Math.min(1, el.clientHeight / page) * (spreadRef.current ? 2 : 1) : 0
      const at0 = share(at.pageIndex, at.y)
      return end - seen > 0.2 ? Math.min(1, at0 / (end - seen)) : 1
    }
    const settle = () => {
      slow = 0
      void quickAhead(doc.id, ready.view)
      // Looked at closer, or moved a little: it is still read where it is held.
      if (heldRef.current) return
      const idx = indexRef.current
      const at = here()
      if (!at) return
      const key = idx ? (firstSentenceBelow(idx, at.pageIndex, at.y - 4) ?? firstSentenceBelow(idx, at.pageIndex + 1, Infinity)) : null
      if (key) {
        const block = idx!.byKey.get(key)!.block
        const blocks = docRef.current.blocks
        for (let b = block; b >= 0; b--) {
          const heading = blocks[b]!
          if (heading.kind !== 'heading' || heading.level <= 1) continue
          live.current.onActiveBlock(b)
          setSection(heading.unit.id)
          break
        }
        if (performance.now() > quietUntil.current) viewLink.emit(key, 'pdf')
      }
      if (roaming || !settled.current) return
      // Looked up, not read: where the paper is read stays as it is.
      const spot = spotAt(at)
      if (!rest(trailOf, spot)) return
      live.current.onProgress(readTo(at), at.pageIndex, ready.pages.length)
      if (idx === null && !key) return
      const top = el.scrollTop < 24 && (ready.view.scrollMode !== SCROLL_PAGE || at.pageIndex === 0)
      localStorage.setItem(placeKey(doc.id), JSON.stringify({ ...spot.pdf, s: top ? null : key }))
      if (top) localStorage.removeItem(posKey(doc.id))
      else if (key) localStorage.setItem(posKey(doc.id), JSON.stringify({ s: key, dy: 0 }))
    }
    const pace = restWhileFast(ready.view)
    const onScroll = () => {
      pace.scrolled()
      if (!raf) raf = requestAnimationFrame(paint)
      if (!slow) slow = window.setTimeout(settle, 140)
      setTools(null)
      previews.close()
    }
    paint()
    slow = window.setTimeout(settle, 300)
    el.addEventListener('scroll', onScroll, { passive: true })
    // "Fit" follows the space there is.
    let fit = 0
    let just = true
    const ro = new ResizeObserver(() => {
      // The pages grow and shrink with the room as it is dragged, as they are drawn; they are drawn anew when it rests.
      if (!just) el.classList.add('sizing')
      if (isFit(zoomed.current)) stretched(el, (fitScale(zoomed.current) ?? ready.view.currentScale) / ready.view.currentScale)
      window.clearTimeout(fit)
      const refit = () => {
        // A divider that is still held can move on: the pages are drawn anew once, when it is let go.
        if (document.documentElement.classList.contains('col-resizing')) return void (fit = window.setTimeout(refit, 120))
        el.classList.remove('sizing')
        if (engine.current !== ready) return
        // The held side shows the same lines as before, wherever it was scrolled to.
        const place = heldRef.current && isFit(zoomed.current) ? here() : null
        if (isFit(zoomed.current) && fitted.current !== `${el.clientWidth} ${el.clientHeight}`) applyZoom(zoomed.current)
        if (place) putAt(place)
        paintAllMemos()
      }
      // A paper just opened is fitted at once; later, not while a sidebar still slides in or out.
      fit = window.setTimeout(refit, just ? 80 : 230)
      just = false
    })
    ro.observe(el)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(slow)
      window.clearTimeout(fit)
      el.classList.remove('sizing')
      pace.stop()
      el.removeEventListener('scroll', onScroll)
      ro.disconnect()
    }
  }, [ready, index, doc.id, here, roaming, applyZoom, fitScale, putAt, paintAllMemos, pageView, spotAt, trailOf])

  // Two PDFs can be side by side: the one last pointed at takes the keys.
  const inUse = useCallback(() => !heldRef.current && (!pdfInUse.view?.isConnected || pdfInUse.view === container.current), [])
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const use = () => {
      if (!heldRef.current) pdfInUse.view = container.current
    }
    if (!pdfInUse.view?.isConnected) use()
    el.addEventListener('pointerenter', use)
    el.addEventListener('pointerdown', use)
    return () => {
      el.removeEventListener('pointerenter', use)
      el.removeEventListener('pointerdown', use)
    }
  }, [ready])

  /** One page at a time: the next one from its top, the one before from its end. True when there is one. */
  const turn = useCallback((by: 1 | -1, atTop = by > 0): boolean => {
    const view = engine.current?.view
    const el = container.current
    if (!view || !el || heldRef.current || view.scrollMode !== SCROLL_PAGE) return false
    if (!(by > 0 ? view.nextPage() : view.previousPage())) return false
    el.scrollTop = atTop ? 0 : el.scrollHeight
    return true
  }, [])
  const atEdge = (el: HTMLElement, by: number) => (by > 0 ? el.scrollTop + el.clientHeight >= el.scrollHeight - 2 : el.scrollTop <= 1)

  const zoom = useCallback(
    (step: -1 | 0 | 1) => {
      if (step === 0) applyZoom('auto')
      else engine.current?.view.updateScale({ steps: step, drawingDelay: 250 })
    },
    [applyZoom]
  )
  // The memos want room beside the pages, or give it back.
  useEffect(() => {
    if (ready && !heldRef.current && isFit(zoomed.current)) applyZoom(zoomed.current)
    paintAllMemos()
  }, [ready, margins, applyZoom, paintAllMemos])
  // The printed size depends on the screen, and the window can be moved to another one.
  useEffect(() => {
    let gone = false
    let timer = 0
    let off: (() => void) | undefined
    const look = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        void readScreen().then(changed => {
          if (changed && !gone && zoomed.current === 'print') applyZoom('print')
        })
      }, 250)
    }
    look()
    window.addEventListener('focus', look)
    if (inTauri)
      void getCurrentWindow()
        .onMoved(look)
        .then(stop => (gone ? stop() : (off = stop)))
        .catch(() => {})
    return () => {
      gone = true
      window.clearTimeout(timer)
      window.removeEventListener('focus', look)
      off?.()
    }
  }, [applyZoom])
  useEffect(() => {
    const el = container.current
    if (!ready || !el) return
    const onKey = (e: Event) => {
      if (inUse()) zoom((e as CustomEvent<-1 | 0 | 1>).detail)
    }
    const by = (factor: number, e: { clientX: number; clientY: number }) => {
      const origin: [number, number] = [e.clientX, e.clientY]
      if (!heldRef.current) return ready.view.updateScale({ scaleFactor: factor, drawingDelay: 300, origin })
      // Not smaller than the page fits its half, or than it was before.
      const page = pageView(ready.view.currentPageNumber - 1)?.div
      const now = ready.view.currentScale
      const fit = page ? (now * el.clientWidth) / (page.offsetWidth + 2) : now
      const was = before.current?.scale ?? fit
      if (factor < 1 && now * factor <= Math.min(fit, was)) {
        const place = here()
        applyZoom(was < fit ? sizeOf(was) : 'page-width')
        if (place) putAt(place)
        return
      }
      ready.view.updateScale({ scaleFactor: factor, drawingDelay: 300, origin })
    }
    // Sideways turns pages; up and down stays on the page.
    // What scrolls is moved, not what is in it: that would change how far it scrolls.
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    const SPRING = 'transform .42s cubic-bezier(.2, 1.35, .4, 1)'
    let letGo = 0
    const slide = (x: number, transition: string) => {
      if (still) return
      el.style.transition = transition
      el.style.transform = x ? `translateX(${x.toFixed(1)}px)` : ''
    }
    const wheel = pageWheel({
      turn: by => {
        if (!turn(by, true)) return false
        window.clearTimeout(letGo)
        el.scrollLeft = by > 0 ? 0 : el.scrollWidth
        // The next page comes in from the side it was pulled from.
        slide(by * 70, 'none')
        void el.offsetWidth
        slide(0, SPRING)
        return true
      },
      atEdge: by => (by > 0 ? el.scrollLeft + el.clientWidth >= el.scrollWidth - 2 : el.scrollLeft <= 1),
      pull: part => {
        window.clearTimeout(letGo)
        if (!part) return slide(0, SPRING)
        // The further, the harder.
        slide(-Math.sign(part) * 90 * (1 - Math.exp(-1.6 * Math.abs(part))), 'none')
        letGo = window.setTimeout(() => slide(0, SPRING), 130)
      },
    })
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) {
        if (!heldRef.current && ready.view.scrollMode === SCROLL_PAGE && Math.abs(e.deltaX) > Math.abs(e.deltaY) && wheel(e.deltaMode ? e.deltaX * 30 : e.deltaX, performance.now())) e.preventDefault()
        return
      }
      e.preventDefault()
      by(Math.exp(-e.deltaY / 120), e)
    }
    // Trackpad pinches in WebKit.
    type Pinch = Event & { scale: number; clientX: number; clientY: number }
    let last = 1
    const start = (e: Event) => {
      e.preventDefault()
      last = 1
    }
    const change = (e: Event) => {
      e.preventDefault()
      const p = e as Pinch
      if (Math.abs(p.scale / last - 1) < 0.02) return
      by(p.scale / last, p)
      last = p.scale
    }
    // Beside the words, which are selected by dragging, the held page itself is dragged.
    const onDown = (e: PointerEvent) => {
      const on = e.target as HTMLElement
      if (!heldRef.current || e.button !== 0 || el.matches('.placing, .marking') || on.closest('.textLayer span, button, a, input, textarea, .rd-over *')) return
      e.preventDefault()
      el.setPointerCapture(e.pointerId)
      el.classList.add('dragged')
      let [x, y] = [e.clientX, e.clientY]
      const move = (ev: PointerEvent) => {
        el.scrollBy(x - ev.clientX, y - ev.clientY)
        ;[x, y] = [ev.clientX, ev.clientY]
      }
      const stop = () => {
        el.classList.remove('dragged')
        el.removeEventListener('pointermove', move)
        el.removeEventListener('pointerup', stop)
        el.removeEventListener('pointercancel', stop)
      }
      el.addEventListener('pointermove', move)
      el.addEventListener('pointerup', stop)
      el.addEventListener('pointercancel', stop)
    }
    el.addEventListener('pointerdown', onDown)
    window.addEventListener(PDF_ZOOM_EVENT, onKey)
    el.addEventListener('wheel', onWheel, { passive: false })
    el.addEventListener('gesturestart', start)
    el.addEventListener('gesturechange', change)
    return () => {
      window.clearTimeout(letGo)
      slide(0, 'none')
      el.removeEventListener('pointerdown', onDown)
      window.removeEventListener(PDF_ZOOM_EVENT, onKey)
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('gesturestart', start)
      el.removeEventListener('gesturechange', change)
    }
  }, [ready, zoom, inUse, applyZoom, putAt, pageView, turn, here])

  // ---- One page or two ----
  /** Where the single page was left. The line at the top of two pages is the left one's, so a page on the right would be lost. */
  const single = useRef<{ made: Engine; top: number; at: Place } | null>(null)
  const togglePaged = useCallback(() => {
    const view = engine.current?.view
    if (!view) return
    const at = here()
    const on = !pagedRef.current
    pagedRef.current = on
    setPaged(on)
    localStorage.setItem(PAGED_KEY, on ? '1' : '0')
    setTools(null)
    setAnnPop(null)
    previews.close()
    view.scrollMode = on ? SCROLL_PAGE : SCROLL_ALL
    if (at) putAt(at)
  }, [here, putAt])
  const toggleSpread = useCallback(() => {
    const made = engine.current
    const box = container.current
    if (!made || !box) return
    const { view } = made
    const kept = single.current
    const at = kept?.made === made && Math.abs(kept.top - box.scrollTop) < 2 ? kept.at : here()
    const on = !spreadRef.current
    spreadRef.current = on
    setSpread(on)
    localStorage.setItem(SPREAD_KEY, on ? '1' : '0')
    setTools(null)
    setAnnPop(null)
    previews.close()
    view.spreadMode = on ? SPREAD_ODD : SPREAD_NONE
    applyZoom(keptZoom(on))
    // Still at the line that was at the top.
    if (at) putAt(at)
    single.current = on && at ? { made, top: box.scrollTop, at } : null
    paintAllMemos()
  }, [here, putAt, applyZoom, paintAllMemos])

  // ---- Anchor View ----
  // Held: the page that was read, at the line and in the size it had, cut off by its half. It can be scrolled, but
  // doesn't turn. Let go, it looks as it did before.
  const wasHeld = useRef(false)
  useLayoutEffect(() => {
    const made = engine.current
    const el = container.current
    el?.classList.toggle('held', held)
    if (held === wasHeld.current) return
    wasHeld.current = held
    if (!made || !el) {
      if (held || !before.current) return
      // Let go while no pages are there: the next ones are shown as they were before.
      spreadRef.current = before.current.spread
      setSpread(before.current.spread)
      before.current = null
      return
    }
    setTools(null)
    setAnnPop(null)
    previews.close()
    const look = (zoom: Zoom, two: boolean) => {
      spreadRef.current = two
      setSpread(two)
      made.view.spreadMode = two ? SPREAD_ODD : SPREAD_NONE
      made.view.scrollMode = heldRef.current || pagedRef.current ? SCROLL_PAGE : SCROLL_ALL
      applyZoom(zoom)
    }
    if (held) {
      // The pages still have their size from before, so the line at the top is still the one that was there.
      const place = here()
      const scale = made.view.currentScale
      const left = el.scrollLeft
      before.current = { zoom: zoomed.current, spread: spreadRef.current, place, scale, left }
      if (anchor) anchor.place = place
      if (pdfInUse.view === el) pdfInUse.view = null
      look(sizeOf(scale), false)
      if (place) {
        putAt(place)
        // Alone, a page can't be scrolled past its end: read near there, it would come down. Room below keeps the line.
        const at = toScreen(place.pageIndex, [0, place.y, 1, place.y])
        const short = at ? at.top - el.getBoundingClientRect().top : 0
        const inner = el.querySelector<HTMLElement>('.pdfViewer')
        if (short > 1 && inner) {
          inner.style.paddingBottom = `${parseFloat(getComputedStyle(inner).paddingBottom) + Math.ceil(short)}px`
          putAt(place)
        }
      }
      el.scrollLeft = before.current.spread ? 0 : left
    } else {
      const { zoom = 'auto', spread: two = false, place: from = null, left = 0, scale: was = 1 } = before.current ?? {}
      before.current = null
      el.querySelector<HTMLElement>('.pdfViewer')?.style.removeProperty('padding-bottom')
      look(zoom, two)
      const to = anchor?.place ?? from
      if (to) putAt(to)
      if (to === from) el.scrollLeft = left
      // The free side was kept: the way back to where this one was held.
      if (from && to && to !== from) leave(trailOf, spotAt(from, zoom, left / was), 'stay')
      // The outline and the translation follow this side again.
      el.dispatchEvent(new Event('scroll'))
    }
    paintAllMemos()
  }, [held, anchor, applyZoom, here, paintAllMemos, previews, putAt, spotAt, toScreen, trailOf])
  // Free: starts where the other side is held, and goes where that one leads.
  useEffect(() => {
    if (!roaming || !ready || !anchor) return
    if (anchor.place) putAt(anchor.place)
    setPlacedFree(true)
    const mine = (to: Leap) => leap(to.pageIndex, to.rect, to.how, to.marks)
    anchor.leap = mine
    anchor.here = here
    return () => {
      if (anchor.leap === mine) anchor.leap = null
      if (anchor.here === here) anchor.here = null
    }
  }, [roaming, ready, anchor, here, leap, putAt])

  // ---- What is under the pointer ----
  const linkData = useRef(new Map<number, Promise<Map<string, { dest?: unknown; url?: string }>>>())
  const linkTargets = useRef(new Map<string, { index: PdfIndex | null; found: Promise<{ dest: { pageIndex: number; x: number | null; y: number | null }; target: LinkTarget; printed?: PrintedEntry } | null> }>())
  useEffect(() => {
    linkData.current.clear()
    linkTargets.current.clear()
  }, [ready])
  /** The link's target, from the PDF's own link (`a[data-element-id]`). */
  const pdfLinkAt = useCallback(
    async (a: HTMLElement): Promise<RefHit | null> => {
      const pageIndex = Number(a.closest<HTMLElement>('.page')?.dataset.pageNumber) - 1
      const pdf = engine.current?.pdf
      const id = a.dataset.elementId
      if (!pdf || !id || !(pageIndex >= 0)) return null
      let all = linkData.current.get(pageIndex)
      if (!all) {
        all = pdf.getPage(pageIndex + 1).then(async p => new Map((await p.getAnnotations()).map(x => [x.id as string, x as { dest?: unknown; url?: string }])))
        linkData.current.set(pageIndex, all)
      }
      const link = (await all).get(id)
      if (!link?.dest) return null
      // Asked again with every move of the pointer over the link.
      const key = `${pageIndex}:${id}`
      let to = linkTargets.current.get(key)
      if (!to || to.index !== indexRef.current) {
        const found = resolveDest(link.dest).then(async dest => dest && { dest, ...(await targetOf(dest)) })
        linkTargets.current.set(key, (to = { index: indexRef.current, found }))
      }
      const found = await to.found
      if (!found) return null
      const { dest, target, printed } = found
      const label = target.float?.label || blockLabel(target.block === undefined ? undefined : docRef.current.blocks[target.block]) || t('Page {n}', { n: dest.pageIndex + 1 })
      return { id: `${pageIndex}:${id}`, label, rect: a.getBoundingClientRect(), target, dest, printed }
    },
    [resolveDest, targetOf]
  )
  /** "[12]" or "Fig. 3" in a PDF whose text has no links. */
  const textRefAt = useCallback(
    (x: number, y: number, block: number | null): RefHit | null => {
      const around = textAround(x, y)
      if (!around) return null
      const { text, at, node, nodeStart } = around
      const hit = (from: number, to: number, label: string, target: LinkTarget): RefHit | null => {
        const range = document.createRange()
        range.setStart(node, Math.max(0, Math.min(node.length, from - nodeStart)))
        range.setEnd(node, Math.max(0, Math.min(node.length, to - nodeStart)))
        const rect = range.getBoundingClientRect()
        if (x < rect.left - 2 || x > rect.right + 2) return null
        return spotOf(target) || target.ref !== undefined ? { id: `t:${label}:${Math.round(rect.left)}:${Math.round(rect.top)}`, label, rect, target } : null
      }
      for (const m of text.matchAll(/\[([\d\s,;\u2013-]{1,60})\]/g)) {
        if (at < m.index || at > m.index + m[0].length) continue
        for (const n of m[1]!.matchAll(/\d+/g)) {
          const from = m.index + 1 + n.index
          if (at >= from && at <= from + n[0].length && refIndex.byNum.has(Number(n[0]))) return hit(from, from + n[0].length, `[${n[0]}]`, { ref: Number(n[0]) })
        }
      }
      for (const m of text.matchAll(CROSS_REF)) {
        if (at < m.index || at > m.index + m[0].length) continue
        // The bracket of "(see Sec. 4.1)" is not its.
        const name = (m[0].includes('(') ? m[0] : m[0].replace(/\)$/, '')).replace(/\s+/g, ' ')
        const target = resolveGroundedCitation(name, refIndex)
        // "Figure 3" at the start of its own caption leads nowhere.
        if (target?.blockIndex !== undefined && target.blockIndex !== block) return hit(m.index, m.index + name.length, name, { block: target.blockIndex })
        // One the paper's text doesn't have, but its pages do.
        const float = target || !indexRef.current ? undefined : floatNamed(indexRef.current, floatName(name))
        const here = float && pointAt(x, y, node.parentElement!)
        if (float && !(here?.pageIndex === float.pageIndex && inside(float.rect, here.x, here.y, 40))) return hit(m.index, m.index + name.length, name, { float })
      }
      // "Guo et al. (2024)", but not in the bibliography itself.
      if (block === null || !refIndex.byBlockIndex.has(block))
        for (const m of text.matchAll(AUTHOR_CITE)) {
          if (at < m.index || at > m.index + m[0].length) continue
          const ref = refIndex.byAuthor(m[1]!, m[2]!)
          if (ref !== null) return hit(m.index, m.index + m[0].length, m[0], { ref })
        }
      return null
    },
    [refIndex, spotOf, pointAt]
  )

  const trimmedRef = useRef<(region: Region) => Promise<Rect | null>>(async r => r.rect)
  const showPreview = useCallback(
    async (hit: RefHit) => {
      const pdf = engine.current?.pdf
      if (!pdf) return
      const { ref } = hit.target
      const entry = ref === undefined ? undefined : refIndex.byNum.get(ref)
      if (entry || hit.printed) {
        const num = entry?.num ?? null
        const text = entry ? refText(entry.body) : hit.printed!.text.replace(/^\s*\[[^\]]{1,40}\]\s*/, '')
        return setPreview({ kind: 'ref', num, text, rect: hit.rect, piece: refPiece(docRef.current.id, num, text) })
      }
      const spot = spotOf(hit.target)
      const box = engine.current!.pages[spot?.pageIndex ?? hit.dest?.pageIndex ?? 0]
      if (!box) return
      const kind = hit.target.block === undefined ? undefined : docRef.current.blocks[hit.target.block]?.kind
      const whole = kind === 'figure' || kind === 'table' || kind === 'equation'
      let at: { pageIndex: number; rect: Rect }
      if (spot && (whole || hit.target.float)) at = { pageIndex: spot.pageIndex, rect: spot.rect }
      else {
        // A section, or a place nothing is known about: the lines that start there, in their column.
        const pageIndex = spot?.pageIndex ?? hit.dest!.pageIndex
        const top = spot ? spot.rect[3] + 4 : (hit.dest?.y ?? box.bottom + box.height) + 4
        const x = spot ? spot.rect[0] : (hit.dest?.x ?? box.left)
        const mid = box.left + box.width / 2
        const lines = (indexRef.current?.onPage.get(pageIndex) ?? []).flatMap(p => p.rects)
        const two = lines.length > 0 && lines.filter(r => r[2] < mid + 6 || r[0] > mid - 6).length > lines.length * 0.7
        const [left, right] = !two ? [box.left + 24, box.left + box.width - 24] : x < mid - 10 ? [box.left + 24, mid] : [mid, box.left + box.width - 24]
        at = { pageIndex, rect: [left, Math.max(box.bottom, top - 190), right, top] }
      }
      const round = (r: Rect) => r.map(v => Math.round(v * 10) / 10) as Rect
      const { block } = hit.target
      const region = whole ? indexRef.current?.regions.find(r => r.blocks.includes(block!)) : undefined
      const held = whole ? holdBlock(docRef.current.id, block!, docRef.current.blocks[block!]!) : undefined
      // The same as the button on the figure itself holds.
      const piece: Piece = held
        ? { docId: held.docId, label: held.label, block: held.index, spot: region && { pageIndex: region.pageIndex, rect: (await trimmedRef.current(region)) ?? region.rect } }
        : { docId: docRef.current.id, label: hit.label, spot: { pageIndex: at.pageIndex, rect: round(at.rect) } }
      const jump = block !== undefined ? `block:${block}` : `area:${at.pageIndex}:${round(at.rect).join(',')}`
      if (!previews.isShown(hit.id)) return
      const base = { kind: 'crop' as const, label: hit.label, rect: hit.rect, piece, jump }
      setPreview({ ...base, src: null })
      const canvas = await cropPage(pdf, at.pageIndex, at.rect, 2)
      if (previews.isShown(hit.id)) setPreview({ ...base, src: canvas.toDataURL('image/png') })
    },
    [refIndex, spotOf, previews]
  )
  const wantPreview = useCallback(
    (hit: RefHit) => previews.open(hit.id, () => void showPreview(hit).catch(() => {})),
    [previews, showPreview]
  )

  const tight = useRef(new WeakMap<Region, Promise<Rect | null>>())
  const trimmed = useCallback((region: Region) => {
    let p = tight.current.get(region)
    if (!p) {
      p = trimToInk(engine.current!.pdf, region.pageIndex, region.rect).catch(() => region.rect)
      tight.current.set(region, p)
    }
    return p
  }, [])
  trimmedRef.current = trimmed
  /** Enlarges a block: the figure's own picture, or the cut from the PDF followed by the figure's pieces. */
  const enlarge = useCallback(
    async (block: number, picture: ((scale: number) => Promise<HTMLCanvasElement>) | null) => {
      const own = webFigures(doc)?.get(block) ?? []
      const cut = own.length !== 1 && picture ? [(await picture(4)).toDataURL('image/png')] : []
      const images = [...cut, ...own]
      if (images.length) setLightbox({ images, index: 0 })
    },
    [doc]
  )
  // The translation beside the PDF copies and enlarges the same pictures.
  useEffect(() => {
    if (split || !ready || !index) return
    const mine: PdfPictures = {
      docId: doc.id,
      of: block => {
        const region = index.regions.find(r => r.blocks.includes(block))
        return region ? async scale => cropPage(ready.pdf, region.pageIndex, (await trimmed(region)) ?? region.rect, scale) : null
      },
      spot: async block => {
        const region = index.regions.find(r => r.blocks.includes(block))
        return region ? { pageIndex: region.pageIndex, rect: (await trimmed(region)) ?? region.rect } : null
      },
      enlarge: block => enlarge(block, mine.of(block)),
    }
    pdfPictures.set(mine)
    return () => {
      if (pdfPictures.get() === mine) pdfPictures.set(null)
    }
  }, [split, ready, index, doc.id, trimmed, enlarge])
  const hoverRegion = useRef<Region | null>(null)
  const pointed = useRef('')

  useEffect(() => {
    const el = container.current
    if (!ready || !el) return
    let raf = 0
    let last: MouseEvent | null = null
    let pointing: HTMLElement | null = null
    let scrolled = 0
    /** The sentence came under the pointer by scrolling: the translation hasn't been brought to it. */
    let unasked = false
    const setSentence = (key: string, meant = true) => {
      if (pointed.current === key && !(meant && unasked)) return
      pointed.current = key
      unasked = !meant && !!key
      if (!live.current.linked) return
      paintHover(key)
      hoverLink.emit(key, meant ? 'pdf' : 'scroll')
    }
    const onScrolled = () => (scrolled = performance.now())
    const under = (e: MouseEvent) => {
      const at = pointAt(e.clientX, e.clientY, e.target as HTMLElement)
      const idx = indexRef.current
      return { at, idx, passage: at && idx ? passageAt(idx, at.pageIndex, at.x, at.y) : null }
    }
    const look = () => {
      raf = 0
      const e = last
      // Not while a passage is being dragged over, or a box is to be put somewhere.
      if (!e || e.buttons & 1 || boxTool.current) return
      const target = e.target as HTMLElement
      const { at, idx, passage } = under(e)
      const link = target.closest<HTMLElement>('.linkAnnotation a[data-element-id]')
      const ref = link || !at ? null : textRefAt(e.clientX, e.clientY, passage ? idx!.byKey.get(passage)!.block : null)
      if (link) {
        void pdfLinkAt(link)
          .then(hit => {
            if (hit && link.matches(':hover')) wantPreview(hit)
          })
          .catch(() => {})
      } else if (ref) wantPreview(ref)
      else previews.leave()
      // On the piece of text itself: a class on the whole view would have every page's styles worked out again.
      const points = !!ref || (!!at && annsAt(at.pageIndex, at.x, at.y).length > 0) ? target : null
      if (points !== pointing) {
        pointing?.classList.remove('points')
        points?.classList.add('points')
        pointing = points
      }

      const region = at && idx ? regionAt(idx, at.pageIndex, at.x, at.y) : null
      if (region === hoverRegion.current) return
      hoverRegion.current = region
      if (!region) return setTools(null)
      void trimmed(region).then(rect => {
        // Nothing is drawn there after all.
        if (hoverRegion.current === region) setTools(rect ? { region, rect } : null)
      })
    }
    const onMove = (e: MouseEvent) => {
      // After scrolling the browser tells of the pointer again, though it is where it was.
      const still = performance.now() - scrolled < 200 || (!!last && last.clientX === e.clientX && last.clientY === e.clientY)
      last = e
      // The sentence at once, so it is marked in the very next frame; links and tools after it.
      if (!(e.buttons & 1) && !boxTool.current) {
        const { idx, passage } = under(e)
        setSentence(passage && idx!.sentenceKeys.has(passage) ? passage : '', !still)
      }
      if (!raf) raf = requestAnimationFrame(look)
    }
    const onLeave = (e: MouseEvent) => {
      last = null
      setSentence('')
      previews.leave()
      if ((e.relatedTarget as HTMLElement | null)?.closest?.('.pdf-block-tools')) return
      hoverRegion.current = null
      setTools(null)
    }
    const onDown = () => previews.close()
    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      const pin = target.closest<HTMLElement>('[data-pin]')
      if (pin) return live.current.toggleBookmark(pin.dataset.pin!)
      const memo = target.closest<HTMLElement>('[data-memo]')
      if (memo) {
        const more = target.closest<HTMLElement>('[data-more]')?.dataset.more
        if (!more) return setAnnPop(annPopAt([memo.dataset.memo!], memo.getBoundingClientRect()))
        if (!unfolded.current.delete(more)) unfolded.current.add(more)
        const page = memo.closest<HTMLElement>('.page')
        return painters.current.paintMemos(Number(page?.dataset.pageNumber) - 1)
      }
      const code = target.closest<HTMLElement>('[data-code]')
      if (code) return openCode(docRef.current.id, live.current.lang, code.dataset.code!)
      if (target.closest('.linkAnnotation')) return
      const at = pointAt(e.clientX, e.clientY, target)
      if (!at) return
      const idx = indexRef.current
      const passage = idx ? passageAt(idx, at.pageIndex, at.x, at.y) : null
      const key = passage && idx!.sentenceKeys.has(passage) ? passage : null
      if (e.altKey) {
        if (key) live.current.toggleBookmark(key)
        return
      }
      if (!window.getSelection()?.isCollapsed) return
      // With a marking tool in hand a click only opens what is marked already.
      const ref = boxTool.current ? null : textRefAt(e.clientX, e.clientY, passage ? idx!.byKey.get(passage)!.block : null)
      const spot = ref && spotOf(ref.target)
      if (spot) return leap(spot.pageIndex, spot.rect, 'center', spot.spans)
      const marks = annsAt(at.pageIndex, at.x, at.y)
      if (marks.length) {
        const r = toScreen(at.pageIndex, marks[0]!.rect)
        if (r) setAnnPop(annPopAt(marks.map(m => m.id), r))
        return
      }
      if (key && live.current.linked && !boxTool.current) gotoLink.emit(key, 'pdf')
    }
    const onDouble = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest('[data-memo]')) return
      const at = pointAt(e.clientX, e.clientY, e.target)
      const mark = at && annsAt(at.pageIndex, at.x, at.y)[0]
      if (!mark) return
      window.getSelection()?.removeAllRanges()
      setAnnPop(null)
      onOpenAnnotationSidebar?.(mark.id)
    }
    /** A right click puts a sticky note there. On selected text it stays the system's menu, for copying. */
    const onMenu = (e: MouseEvent) => {
      if (!window.getSelection()?.isCollapsed) return
      const at = pointAt(e.clientX, e.clientY, e.target)
      if (!at || (e.target as HTMLElement).closest('[data-memo]')) return
      e.preventDefault()
      previews.close()
      const note = annsAt(at.pageIndex, at.x, at.y).find(m => placedRef.current.some(p => p.ann.id === m.id && p.ann.annotationType === 'note'))
      if (note) {
        const r = toScreen(at.pageIndex, note.rect)
        if (r) setAnnPop(annPopAt([note.id], r))
        return
      }
      const page = engine.current?.pages[at.pageIndex]
      const within = (v: number, size?: number) => Math.round(Math.max(0, size ? Math.min(v, size - NOTE_SIZE) : v) * 100) / 100
      const x = within(at.x - NOTE_SIZE / 2, page?.width)
      const y = within(at.y - NOTE_SIZE / 2, page?.height)
      const rect: Rect = [x, y, x + NOTE_SIZE, y + NOTE_SIZE]
      const now = new Date().toISOString()
      setDraft({
        id: DRAFT,
        annotationType: 'note',
        color: ZOTERO_COLORS[0]!.hex,
        text: '',
        comment: '',
        pageLabel: engine.current?.labels?.[at.pageIndex] || String(at.pageIndex + 1),
        sortIndex: '',
        position: { pageIndex: at.pageIndex, rects: [rect] },
        tags: [],
        syncState: 'local',
        dateAdded: now,
        dateModified: now,
      })
      const r = toScreen(at.pageIndex, rect)
      if (r) setAnnPop(annPopAt([DRAFT], r))
    }
    el.addEventListener('contextmenu', onMenu)
    el.addEventListener('mousemove', onMove)
    el.addEventListener('scroll', onScrolled, { passive: true })
    el.addEventListener('mouseleave', onLeave)
    el.addEventListener('mousedown', onDown)
    el.addEventListener('click', onClick)
    el.addEventListener('dblclick', onDouble)
    return () => {
      cancelAnimationFrame(raf)
      el.removeEventListener('contextmenu', onMenu)
      el.removeEventListener('mousemove', onMove)
      el.removeEventListener('scroll', onScrolled)
      el.removeEventListener('mouseleave', onLeave)
      el.removeEventListener('mousedown', onDown)
      el.removeEventListener('click', onClick)
      el.removeEventListener('dblclick', onDouble)
    }
  }, [ready, annsAt, previews, leap, onOpenAnnotationSidebar, paintHover, pdfLinkAt, pointAt, spotOf, textRefAt, toScreen, trimmed, wantPreview])

  // The panel's side of the link.
  useEffect(() => {
    if (!ready || !linked) {
      paintHover('')
      return
    }
    let dwell = 0
    const show = (key: string, always: boolean) => {
      const first = indexRef.current?.byKey.get(key)?.spans[0]
      const el = container.current
      const at = first && toScreen(first.pageIndex, first.rects[0]!)
      if (!first || !el || (!at && engine.current?.view.scrollMode !== SCROLL_PAGE)) return
      const box = el.getBoundingClientRect()
      if (at && at.top > box.top + 10 && at.bottom < box.bottom - 80) return
      if (!always && pointed.current) return
      quietUntil.current = performance.now() + 900
      scrollTo(first.pageIndex, first.rects[0]!, 'center')
    }
    const offHover = hoverLink.on((key, from) => {
      if (from !== 'panel') return
      window.clearTimeout(dwell)
      paintHover(key)
      // Resting on a sentence that is off the screen brings it in; passing over it doesn't.
      if (key) dwell = window.setTimeout(() => show(key, false), 500)
    })
    const offGoto = gotoLink.on((key, from) => {
      if (from !== 'panel') return
      show(key, true)
      const spans = indexRef.current?.byKey.get(key)?.spans
      if (spans) flash(spans)
    })
    return () => {
      window.clearTimeout(dwell)
      offHover()
      offGoto()
    }
  }, [ready, linked, flash, paintHover, scrollTo, toScreen])

  // The outline around the figure, table or equation whose tools are showing.
  useEffect(() => {
    if (!tools) return
    const g = layer(tools.region.pageIndex, false, 'region')
    if (g) draw(g, tools.region.pageIndex, [tools.rect], 'rd-region')
    return () => {
      if (g) g.textContent = ''
    }
  }, [tools, draw, layer])

  // ---- Selection ----
  useEffect(() => {
    if (!ready) return
    const read = (range: Range): PdfPick | null => {
      const root = range.commonAncestorContainer
      const walker = document.createTreeWalker(root instanceof Text ? root.parentElement! : root, NodeFilter.SHOW_TEXT)
      const byPage = new Map<number, Rect[]>()
      let raw = ''
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        const layerEl = node.parentElement?.closest('.textLayer')
        const pageDiv = layerEl?.closest<HTMLElement>('.page')
        if (!pageDiv || !range.intersectsNode(node)) continue
        const pageIndex = Number(pageDiv.dataset.pageNumber) - 1
        const v = pageView(pageIndex)
        if (!v) continue
        const part = document.createRange()
        part.setStart(node, node === range.startContainer ? range.startOffset : 0)
        part.setEnd(node, node === range.endContainer ? range.endOffset : node.length)
        const str = part.toString()
        if (!str) continue
        const span = node.parentElement!.closest('.textLayer > *') ?? node.parentElement!
        const newLine = raw && (span.previousElementSibling?.nodeName === 'BR' || !byPage.has(pageIndex))
        raw += (newLine && node.previousSibling === null ? '\n' : '') + str
        if (!str.trim()) continue
        const box = pageDiv.getBoundingClientRect()
        const list = byPage.get(pageIndex) ?? []
        for (const r of part.getClientRects()) {
          if (r.width < 0.5 || r.height < 0.5) continue
          const [x0, y0] = v.viewport.convertToPdfPoint(r.left - box.left, r.top - box.top)
          const [x1, y1] = v.viewport.convertToPdfPoint(r.right - box.left, r.bottom - box.top)
          const [left, low, right, high] = normal([x0, y0, x1, y1])
          const tall = v.viewport.rotation % 360 === 0 ? lettersReach(span) : undefined
          list.push(tall ? [left, tall[0], right, tall[1]] : [left, low, right, high])
        }
        byPage.set(pageIndex, list)
      }
      const text = cleanPdfText(raw)
      const pages = [...byPage].filter(([, rects]) => rects.length).sort((a, b) => a[0] - b[0])
      const [pageIndex, rects] = pages[0] ?? []
      if (!text || pageIndex === undefined || !rects) return null
      const next = pages[1]?.[0] === pageIndex + 1 ? pages[1][1] : undefined
      const idx = indexRef.current
      const first = rects[0]!
      const passage = idx ? passageAt(idx, pageIndex, (first[0] + first[2]) / 2, (first[1] + first[3]) / 2) : null
      const key = passage && idx!.sentenceKeys.has(passage) ? passage : null
      const [unitId, sentenceIndex] = (key ?? '').split(':').map(Number) as [number, number]
      const d = docRef.current
      const block = key ? d.blocks[idx!.byKey.get(key)!.block] : undefined
      const unit = block && (block.kind === 'para' || block.kind === 'heading' ? block.unit : block.kind === 'figure' || block.kind === 'table' ? block.caption : null)
      const sentence = unit?.sentences[sentenceIndex] ?? ''
      const context = stripFormatting(sentence) || text
      return {
        text,
        sentenceKey: key,
        context,
        anchor: key ? { unitId, sentenceIndex, startOffset: 0, endOffset: sentence.length, context } : null,
        position: { pageIndex, rects: mergeLines(rects), ...(next ? { nextPageRects: mergeLines(next) } : {}) },
        pageLabel: engine.current?.labels?.[pageIndex] || String(pageIndex + 1),
      }
    }
    const el = container.current
    if (!el) return
    pdfReaders.set(el, read)
    return () => void pdfReaders.delete(el)
  }, [ready, pageView])

  // ---- Keys ----
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!inUse()) return
      if (matchesKey(e, 'findInPaper')) {
        e.preventDefault()
        setFinding(true)
        setFindFocus(n => n + 1)
      } else if (typing()) return
      else if (pagedRef.current && !modKey(e) && !e.altKey && !e.ctrlKey && !e.metaKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', ' '].includes(e.key)) {
        const el = container.current
        const by = e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey) ? -1 : 1
        const sideways = e.key === 'ArrowLeft' || e.key === 'ArrowRight'
        if (el && (sideways ? el.scrollWidth <= el.clientWidth + 2 : atEdge(el, by)) && turn(by, sideways || by > 0)) e.preventDefault()
      } else if (modKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'd') {
        const at = here()
        const idx = indexRef.current
        const target = pointed.current || (hovered.current && live.current.linked ? hovered.current : '') || (at && idx ? firstSentenceBelow(idx, at.pageIndex, at.y - 4) : null)
        if (!target) return
        e.preventDefault()
        toggleBookmark(target)
      } else {
        const by = trailKey(e)
        if (!by) return
        if (!(by < 0 ? trail.past : trail.future).length) return by < 0 && !roaming && goToOrigin(doc.id) ? e.preventDefault() : undefined
        e.preventDefault()
        goAlong(by)
      }
    }
    const onBookmark = (e: Event) => {
      // Sent from the selected text, which in split view may be the other paper's.
      if ((split || heldRef.current) && !container.current?.contains(e.target as Node)) return
      const k = (e as CustomEvent<string>).detail
      if (k) toggleBookmark(k)
    }
    window.addEventListener('keydown', key)
    window.addEventListener('readdikulus:toggle-bookmark', onBookmark)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('readdikulus:toggle-bookmark', onBookmark)
    }
  }, [trail, here, goAlong, toggleBookmark, inUse, split, roaming, doc.id])

  // ---- Copying a figure, table or equation ----
  const scroller = useCallback(() => container.current, [])
  const toolbox = () => {
    if (!tools || !ready) return null
    const at = toScreen(tools.region.pageIndex, tools.rect)
    const box = container.current?.getBoundingClientRect()
    if (!at || !box) return null
    const { region, rect } = tools
    const picture = (scale: number) => cropPage(ready.pdf, region.pageIndex, rect, scale)
    // Above a one-line equation, which it would cover; it still touches it, for the pointer to get there.
    const low = at.bottom - at.top < 70
    return (
      <div
        className="pdf-block-tools"
        style={{ left: Math.min(at.right, box.right - 14), top: Math.max(low ? at.top - 25 : at.top + 4, box.top + 6) }}
        onMouseLeave={e => {
          if (container.current?.contains(e.relatedTarget as Node)) return
          hoverRegion.current = null
          setTools(null)
        }}
      >
        <BlockCopy
          {...blockTools(
            region.blocks.map(i => doc.blocks[i]!),
            doc.math,
            picture,
            () => enlarge(region.blocks[0]!, picture),
            { docId: doc.id, indices: region.blocks },
            webFigures(doc)?.get(region.blocks[0]!),
            at,
            async () => ({ pageIndex: region.pageIndex, rect })
          )}
        />
      </div>
    )
  }

  const goToPage = (value: string) => {
    const n = ready?.labels ? ready.labels.indexOf(value.trim()) + 1 || Number(value) : Number(value)
    if (ready && n >= 1 && n <= ready.pages.length) ready.view.currentPageNumber = n
  }
  /** The held side has another size than it was read at. */
  const resized = held && !!before.current && Math.abs(scale / before.current.scale - 1) > 0.005
  const pageLabel = ready?.labels?.[page - 1] || String(page)
  // Beside the numbers printed on the pages (485 of an article on pages 484–503) goes the last of them.
  const lastLabel = ready?.labels?.[ready.pages.length - 1]
  const lastPage = lastLabel && /^\d+$/.test(lastLabel) ? lastLabel : ready?.pages.length

  return (
    <div className="pdf-viewer">
      {ready &&
        controls &&
        !held &&
        createPortal(<MarkTools tool={boxes.tool} setTool={boxes.setTool} cutSlot={cutSlot} beside={besidePen} />, controls)}

      <div className="pdf-stage" ref={stage}>
        <div ref={progressBar} className="pdf-progress" aria-hidden="true" />
        {held && (
          <div className="pdf-hud pdf-held" role="status">
            <Glyph name="pin" size={13} />
            {t('Held here')}
            <button
              type="button"
              className="pdf-held-zoom"
              onClick={() => {
                const place = here()
                applyZoom(resized ? sizeOf(before.current!.scale) : 'page-width')
                if (place) putAt(place)
              }}
              title={resized ? t('Back to the size you were reading at') : t('Fit width')}
            >
              {Math.round(scale * 100)}%
            </button>
            {onMain && (
              <button type="button" className="pdf-main-btn" onClick={onMain} title="Main View" aria-label="Main View">
                <Glyph name="fit" size={15} />
              </button>
            )}
          </div>
        )}
        {ready && !held && (
          <div className="pdf-hud" ref={hud}>
            <TrailBack docId={roaming ? null : doc.id} trail={trail} onStep={goAlong} />
            <span className="pdf-pages">
              <input
                key={pageLabel}
                defaultValue={pageLabel}
                style={{ width: `calc(${Math.max(pageLabel.length, String(lastPage).length)}ch + 3px)` }}
                aria-label={t('Page')}
                onFocus={e => e.target.select()}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    goToPage(e.currentTarget.value)
                    e.currentTarget.blur()
                  }
                }}
              />
              <span>/ {lastPage}</span>
            </span>
            <TrailOn trail={trail} onStep={goAlong} />
            {/* While reading, only the page. The rest is there when pointed at; a zoom that changes is told for a moment. */}
            <span className="pdf-hud-more">
              <span className="pdf-hud-tools" role="group" aria-label={t('Zoom')}>
                <span className="dock-sep" aria-hidden="true" />
                <button type="button" className="pdf-zoom-value" onClick={() => applyZoom('page-width')} title={t('Fit width')}>
                  {Math.round(scale * 100)}%
                </button>
                <span className="pdf-zoom-step">
                  <button type="button" onClick={() => zoom(1)} title={t('Zoom in')} aria-label={t('Zoom in')}>
                    <Glyph name="plus" size={11} />
                  </button>
                  <button type="button" onClick={() => zoom(-1)} title={t('Zoom out')} aria-label={t('Zoom out')}>
                    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M3.600 8h8.800" /></svg>
                  </button>
                </span>
                <button type="button" className={`pdf-print${zoomShown === 'print' ? ' on' : ''}`} aria-pressed={zoomShown === 'print'} onClick={() => applyZoom(zoomShown === 'print' ? 'auto' : 'print')} title={t('Printed size')} aria-label={t('As large as the printed page')}>
                  1:1
                </button>
                {!split && (
                  <>
                    <span className="dock-sep" aria-hidden="true" />
                    {/* Each shows how it is now, and changes to the other. */}
                    <button type="button" className="pdf-spread" onClick={toggleSpread} title={spread ? t('One page wide') : t('Show two pages side by side')} aria-label={spread ? t('One page wide') : t('Show two pages side by side')}>
                      {spread ? <TwoPagesIcon /> : <Glyph name="onePage" size={16} />}
                    </button>
                    <button type="button" className="pdf-spread" onClick={togglePaged} title={paged ? t('Scroll through all pages') : t('Turn the pages one by one')} aria-label={paged ? t('Scroll through all pages') : t('Turn the pages one by one')}>
                      <Glyph name={paged ? 'pageOnly' : 'pagesBelow'} size={16} />
                    </button>
                  </>
                )}
              </span>
            </span>
            {onMain && (
              <button type="button" className="pdf-main-btn" onClick={onMain} title="Main View" aria-label="Main View">
                <Glyph name="fit" size={15} />
              </button>
            )}
          </div>
        )}
        {!ready && !error && (
          <div className="pdf-viewer-state">
            <span className="working-spin" aria-hidden="true" />
            <span>{t('Loading original PDF…')}</span>
          </div>
        )}
        {error && (
          <div className="pdf-viewer-state" role="alert">
            <span>{error}</span>
            <button type="button" className="ui-btn" onClick={onReadText}>
              {t('Read the text version')}
            </button>
          </div>
        )}
        {cutError && !error && (
          <div className="pdf-viewer-state" role="alert">
            <span>{cutError}</span>
            <button type="button" className="ui-btn" onClick={() => setCutError(null)}>
              {t('Close')}
            </button>
          </div>
        )}
        {ready && finding && <PdfFind bus={ready.bus} focus={findFocus} onClose={() => setFinding(false)} />}
      </div>

      {ready && <GlossaryTerms key={`${doc.id}:${reloadKey}`} root={container} docId={doc.id} lang={lang} layoutKey={ready} scope=".textLayer" />}
      {ready && index && !split && !held && (
        <EdgeToc
          rootRef={container}
          docId={doc.id}
          tocItems={tocItems}
          bookmarks={bookmarks}
          activeUnitId={section}
          onJumpHeading={jumpToHeading}
          onJumpSentence={jumpToSentence}
          onRemoveBookmark={removeBookmark}
        />
      )}
      {toolbox()}
      {preview && <PreviewCard shown={preview} onHold={previews.hold} onClose={previews.close} onBeside={onBeside} />}
      <AnnotationPopup
        pop={annPop}
        setPop={setAnnPop}
        annotations={draft ? [...annotations, draft] : annotations}
        scroller={scroller}
        fresh={!!draft}
        textBox={boxes}
        onUpdate={(id, patch) => {
          if (id !== DRAFT) {
            keepBoxColor(annotations.find(a => a.id === id), patch.color)
            return onUpdateAnnotation(id, patch, doc.id)
          }
          if (!draft) return
          if (patch.comment)
            void onCreateAnnotation({ annotationType: 'note', color: draft.color, text: '', comment: patch.comment, position: draft.position, pageHint: draft.position?.pageIndex, pageLabel: draft.pageLabel }, doc.id)
          else setDraft({ ...draft, ...patch })
        }}
        onDelete={id => (id === DRAFT ? undefined : onDeleteAnnotation(id))}
        onOpenSidebar={
          onOpenAnnotationSidebar && !draft
            ? id => {
                setAnnPop(null)
                onOpenAnnotationSidebar(id)
              }
            : undefined
        }
      />
      {lightbox && <FigureLightbox images={lightbox.images} index={lightbox.index} onChange={index => setLightbox(lb => (lb ? { ...lb, index } : null))} onClose={() => setLightbox(null)} />}
    </div>
  )
}
