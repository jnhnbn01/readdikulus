import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import type { Annotation, Doc, Lang, UpdateAnnotationInput } from './api'
import { gotoLink, hoverLink, pdfPictures, viewLink } from './pdfLink'
import { linkedTo } from './HoverPreview'
import { loadPos } from './position'
import { Reader, SidePictures } from './Reader'
import { t, useT } from './i18n'

/** Blocks drawn at once: enough to fill the panel. The rest follows in slices of time the PDF doesn't need. */
const FIRST = 24
const MORE = 30

/**
 * Glides to a place that is given as "how far it still is", so it stays right when the panel's content
 * changes on the way or another sentence is pointed at. Quicker than the browser's own smooth scrolling.
 */
function glider(el: HTMLElement) {
  let raf = 0
  let left: (() => number) | null = null
  let before = 0
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)')
  const step = (now: number) => {
    raf = 0
    const rest = left?.() ?? 0
    const at = el.scrollTop
    const by = Math.abs(rest) < 1.5 ? rest : rest * (1 - Math.exp(-Math.min(50, now - before) / 18))
    before = now
    el.scrollTop = at + by
    // Arrived, or at the end of the panel.
    if (Math.abs(rest) < 1.5 || Math.abs(el.scrollTop - at) < 0.5) left = null
    else raf = requestAnimationFrame(step)
  }
  const stop = () => {
    cancelAnimationFrame(raf)
    raf = 0
    left = null
  }
  return {
    stop,
    to(distance: () => number) {
      const d = distance()
      const far = el.clientHeight * 1.2
      // A long way: start close to it.
      if (calm.matches) return void (el.scrollTop += d)
      if (Math.abs(d) > far) el.scrollTop += d - Math.sign(d) * el.clientHeight * 0.4
      left = distance
      if (raf) return
      // The first step now: it shows together with the mark.
      before = performance.now() - 16
      step(performance.now())
    },
  }
}

/**
 * The translation beside the PDF. Pointing at a sentence marks it on the page and the other way round;
 * clicking one brings the other into view. Scrolling the page leaves the panel where it is.
 */
export function TranslationPanel({
  doc,
  tr,
  lang,
  zoom,
  trLabel,
  translated,
  running,
  annotations,
  action,
  onJump,
  onOpenAnnotationSidebar,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onRetryUnit,
}: {
  doc: Doc
  tr: Record<string, string[]>
  lang: Lang
  zoom: number
  trLabel: string
  translated: number
  running: boolean
  annotations: Annotation[]
  /** Button that starts the translation, shown while there is none. */
  action: React.ReactNode
  /** A citation or "Figure 3" was clicked: `ref:12` or `block:34`, shown in the PDF. */
  onJump: (target: string) => void
  onOpenAnnotationSidebar: (id: string) => void
  onUpdateAnnotation: (id: string, patch: UpdateAnnotationInput) => Promise<void> | void
  onDeleteAnnotation: (id: string) => Promise<void> | void
  onRetryUnit?: (unitId: number) => Promise<void> | void
}) {
  useT()
  const pictures = useSyncExternalStore(pdfPictures.subscribe, pdfPictures.get)
  const box = useRef<HTMLDivElement>(null)
  const empty = translated === 0 && !running

  // ---- Drawing the paper part by part ----
  const blockOf = useMemo(() => {
    const map = new Map<string, number>()
    doc.blocks.forEach((b, i) => {
      const unit = 'unit' in b ? b.unit : 'caption' in b ? b.caption : null
      if (unit) map.set(String(unit.id), i)
    })
    return map
  }, [doc])
  const all = doc.blocks.length
  const around = useCallback(
    (key: string | undefined): [number, number] => {
      const at = blockOf.get(key?.split(':')[0] ?? '') ?? 0
      const from = Math.max(0, Math.min(at - 4, all - FIRST))
      return [from, Math.min(all, from + FIRST)]
    },
    [blockOf, all]
  )
  const [drawn, setDrawn] = useState(() => ({ doc, range: around(viewLink.last || loadPos(doc.id)?.s) }))
  // Another paper, or its text made anew: the same place, or its start.
  const range = drawn.doc === doc ? drawn.range : around(drawn.doc.id === doc.id ? viewLink.last : loadPos(doc.id)?.s)
  const [from, to] = range
  useEffect(() => {
    if (empty || (from === 0 && to === all && drawn.doc === doc)) return
    const timer = window.setTimeout(
      () => startTransition(() => setDrawn({ doc, range: to < all ? [from, Math.min(all, to + MORE)] : [Math.max(0, from - MORE), to] })),
      16
    )
    return () => window.clearTimeout(timer)
  }, [doc, drawn.doc, empty, from, to, all])
  // What is added above must not push down what is being read.
  const shownFrom = useRef({ doc, from })
  useLayoutEffect(() => {
    const el = box.current
    const was = shownFrom.current
    shownFrom.current = { doc, from }
    if (!el || was.doc !== doc || was.from <= from) return
    const top = (i: number) => el.querySelector(`[data-block-index="${i}"]`)?.getBoundingClientRect().top
    const [a, b] = [top(from), top(was.from)]
    if (a !== undefined && b !== undefined) el.scrollTop += b - a
  }, [doc, from])
  /** Draws the part a sentence is in, if it isn't there yet. */
  const need = useRef<(key: string) => void>(() => {})
  need.current = key => {
    const at = blockOf.get(key.split(':')[0]!)
    if (at === undefined || (at >= from && at < to)) return
    shownFrom.current = { doc, from: 0 }
    flushSync(() => setDrawn({ doc, range: around(key) }))
  }

  useEffect(() => {
    const el = box.current
    if (!el || empty) return
    const known = new Map<string, HTMLElement>()
    const look = (key: string) => el.querySelector<HTMLElement>(`.tr [data-s="${CSS.escape(key)}"]`)
    const find = (key: string) => {
      if (!key) return null
      const old = known.get(key)
      if (old?.isConnected) return old
      let s = look(key)
      if (!s) {
        need.current(key)
        s = look(key)
      }
      if (s) known.set(key, s)
      return s
    }
    const glide = glider(el)
    let marked: HTMLElement | null = null
    /** Puts the sentence `share` of the way down the panel, unless it is already in view and may stay. */
    const reveal = (s: HTMLElement, share: number, stay: boolean) => {
      const view = el.getBoundingClientRect()
      const r = s.getBoundingClientRect()
      if (stay && r.top >= view.top + 12 && r.bottom <= view.bottom - 60) return
      glide.to(() => (s.isConnected ? s.getBoundingClientRect().top - el.getBoundingClientRect().top - el.clientHeight * share : 0))
    }
    const offHover = hoverLink.on((key, from) => {
      if (from === 'panel') return
      marked?.classList.remove('s-hover')
      marked = find(key)
      marked?.classList.add('s-hover')
      if (marked && from === 'pdf') reveal(marked, 0.3, true)
    })
    const offGoto = gotoLink.on((key, from) => {
      const s = from === 'pdf' ? find(key) : null
      if (!s) return
      reveal(s, 0.3, true)
      s.classList.remove('bm-flash')
      void s.offsetWidth
      s.classList.add('bm-flash')
      window.setTimeout(() => s.classList.remove('bm-flash'), 1100)
    })
    // Opened beside a PDF that is already part-way through: it starts at the same place, and then moves only when it
    // is scrolled itself or a sentence is pointed at.
    let placed = false
    const place = (key: string) => {
      const s = placed ? null : find(key)
      if (!s) return
      placed = true
      reveal(s, 0.04, false)
    }
    place(viewLink.last)
    // Empty when the PDF is loaded; what follows is where it opens.
    const offView = viewLink.on(key => {
      if (key) place(key)
      else placed = false
    })
    const own = () => {
      placed = true
      glide.stop()
    }
    // The reader's own scrolling comes first.
    el.addEventListener('wheel', own, { passive: true })
    el.addEventListener('pointerdown', own)
    return () => {
      glide.stop()
      el.removeEventListener('wheel', own)
      el.removeEventListener('pointerdown', own)
      marked?.classList.remove('s-hover')
      offHover()
      offGoto()
      offView()
    }
  }, [doc.id, empty])

  const onHover = useCallback((key: string) => hoverLink.emit(key, 'panel'), [])

  return (
    <div className="tr-panel">
      {empty ? (
        <div className="tr-panel-empty">
          <p>{t('Translate the paper to read it here, sentence by sentence, beside the PDF.')}</p>
          {action}
        </div>
      ) : (
          <div
            ref={box}
            className="tr-panel-scroll split-scroll-pane"
            onPointerLeave={() => hoverLink.emit('', 'panel')}
            onClickCapture={e => {
              const link = (e.target as HTMLElement).closest<HTMLElement>('.cite-link, .int-link')
              const to = link ? linkedTo(link, doc) : {}
              if (to.ref === undefined && to.block === undefined) return
              e.preventDefault()
              e.stopPropagation()
              onJump(to.ref !== undefined ? `ref:${to.ref}` : `block:${to.block}`)
            }}
            onClick={e => {
              const target = e.target as HTMLElement
              if (e.altKey || target.closest('a, button, [data-ann-id], .pending')) return
              if (!window.getSelection()?.isCollapsed) return
              const key = target.closest<HTMLElement>('[data-s]')?.dataset.s
              if (key) gotoLink.emit(key, 'panel')
            }}
          >
            <SidePictures.Provider value={pictures?.docId === doc.id ? pictures : 'none'}>
              <Reader
                doc={doc}
                tr={tr}
                lang={lang}
                swapped={false}
                cols="tr"
                zoom={zoom}
                trLabel={trLabel}
                annotations={annotations}
                pane="side"
                range={range}
                onHoverSentence={onHover}
                onOpenAnnotationSidebar={onOpenAnnotationSidebar}
                onUpdateAnnotation={onUpdateAnnotation}
                onDeleteAnnotation={onDeleteAnnotation}
                onRetryUnit={onRetryUnit}
              />
            </SidePictures.Provider>
          </div>
      )}
    </div>
  )
}
