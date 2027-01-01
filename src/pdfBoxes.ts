// Text boxes and areas on the pages of a PDF, Zotero's `text` and `image` annotations: putting them there, writing
// in them, moving them and changing their size. A text box's words and an area's memo are the annotation's comment.
// The highlighting and underlining tools are taken up and put away here too: words dragged over are marked at once.

import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type Annotation, type AnnotationPosition, type CreateAnnotationInput, type UpdateAnnotationInput } from './api'
import { t } from './i18n'
import { BLACK, lastColor, penTags, type MarkTool } from './markColors'
import { boxIn, type PageBox, type Rect } from './pdfGeometry'
import { readPdfSelection } from './pdfLink'
import { fitText, MAX_WIDTH, pulled, resized, roundRect, TEXT_SIZE, textSizeAfter } from './textBox'

export type BoxKind = 'text' | 'image'
/** `cut`: a part of a page is held over the paper, as a screenshot is taken. Nothing is saved. */
export type PdfTool = MarkTool | 'cut'
type Viewport = {
  width: number
  height: number
  scale: number
  rotation: number
  convertToPdfPoint: (x: number, y: number) => [number, number]
  convertToViewportPoint: (x: number, y: number) => [number, number]
}
type Page = { div: HTMLDivElement; viewport: Viewport }
/** `id`: null for a new box, which is saved once something is written in it. */
type Writing = { docId: string; id: string | null; ann: Annotation; el: HTMLTextAreaElement; fixed: boolean; max: number }
type Grip = 'nw' | 'ne' | 'sw' | 'se' | 'n' | 'e' | 's' | 'w'
const GRIPS: Record<BoxKind, Grip[]> = {
  // Its height follows from its words.
  text: ['w', 'e', 'nw', 'ne', 'sw', 'se'],
  image: ['n', 'e', 's', 'w', 'nw', 'ne', 'sw', 'se'],
}

/** The smallest area, in points, as in Zotero. */
const MIN_AREA = 10
const NEW = 'new-box'
/** Pressed and let go within this many pixels, it was a click. */
const STILL = 4

const isPen = (tool: PdfTool | null): tool is 'highlight' | 'underline' => tool === 'highlight' || tool === 'underline'
const isBox = (a: Annotation) => a.annotationType === 'text' || a.annotationType === 'image'
const named = (a: Annotation, id: string | null) => !!id && (a.id === id || a.localId === id)
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi))

export function usePdfBoxes(o: {
  docId: string
  ready: unknown
  annotations: Annotation[]
  container: React.RefObject<HTMLDivElement | null>
  pageView: (i: number) => unknown
  layer: (pageIndex: number, over: boolean, group: string) => HTMLElement | null
  pages: () => PageBox[]
  label: (pageIndex: number) => string
  /** Shows the card of a box. */
  openCard: (id: string, pageIndex: number, rect: Rect) => void
  closeCard: () => void
  cardOpen: boolean
  onCreate: (input: CreateAnnotationInput) => Promise<Annotation | undefined>
  onUpdate: (id: string, patch: UpdateAnnotationInput) => Promise<void> | void
  onDelete: (id: string) => Promise<void> | void
  onCut: (pageIndex: number, rect: Rect) => void
  /** Two views of one paper have the same tool in hand. */
  shared?: { tool: PdfTool | null; set: (tool: PdfTool | null) => void }
}) {
  const [tool, setToolState] = useState<PdfTool | null>(null)
  const toolRef = useRef(tool)
  toolRef.current = tool
  const now = useRef(o)
  now.current = o
  /** The box with grips on it. */
  const selected = useRef<string | null>(null)
  const writing = useRef<Writing | null>(null)
  /** Boxes as they are while they are dragged or saved, drawn in place of the ones in the list. */
  const live = useRef(new Map<string, Annotation>())
  /** The click that follows a press which already did something. */
  const swallow = useRef(false)
  /** The box that was pressed: the page may be drawn anew before the click arrives. */
  const pressed = useRef<string | null>(null)

  const page = useCallback((i: number) => now.current.pageView(i) as Page | null, [])
  const all = useCallback(() => {
    const out: Annotation[] = []
    const taken = new Set<string>()
    for (const a of now.current.annotations) {
      if (!isBox(a) || a.syncState === 'pending-delete' || !a.position?.rects?.length) continue
      const key = live.current.has(a.id) ? a.id : a.localId && live.current.has(a.localId) ? a.localId : null
      if (key) taken.add(key)
      out.push(key ? live.current.get(key)! : a)
    }
    for (const [key, a] of live.current) if (!taken.has(key) && key === NEW) out.push(a)
    return out
  }, [])
  const find = useCallback((id: string | null) => all().find(a => named(a, id)), [all])

  /** Where a box goes on the page, in shares of it, so that zooming needs no redraw. */
  const place = useCallback((el: HTMLElement, vp: Viewport, a: Annotation) => {
    const p = a.position!
    const r = p.rects![0]! as Rect
    const pc = (v: number, of: number) => `${(v / of) * 100}%`
    el.style.setProperty('--c', a.color)
    // Written in the colour of the page's own letters, which are light on dark paper.
    el.classList.toggle('black', a.color.toLowerCase() === BLACK)
    if (a.annotationType === 'image') {
      const [x0, y0, x1, y1] = boxIn(vp, r)
      el.style.left = pc(x0, vp.width)
      el.style.top = pc(y0, vp.height)
      el.style.width = pc(x1 - x0, vp.width)
      el.style.height = pc(y1 - y0, vp.height)
      return
    }
    const [cx, cy] = vp.convertToViewportPoint((r[0] + r[2]) / 2, (r[1] + r[3]) / 2)
    const turn = (((vp.rotation - (p.rotation ?? 0)) % 360) + 360) % 360
    el.style.left = pc(cx, vp.width)
    el.style.top = pc(cy, vp.height)
    // Laid out in the PDF's points and then enlarged: the system font's letters are spaced differently at every
    // size, so lines would break elsewhere as the page is zoomed.
    el.style.width = `${r[2] - r[0]}px`
    el.style.height = `${r[3] - r[1]}px`
    el.style.fontSize = `${p.fontSize ?? TEXT_SIZE}px`
    el.style.transform = `scale(var(--total-scale-factor)) rotate(${turn}deg) translate(-50%, -50%)`
  }, [])

  const paint = useCallback(
    (pageIndex: number) => {
      const g = now.current.layer(pageIndex, true, 'box')
      const vp = page(pageIndex)?.viewport
      if (!g || !vp) return
      g.textContent = ''
      for (const a of all()) {
        if (a.position!.pageIndex !== pageIndex || (writing.current && named(a, writing.current.id))) continue
        const text = a.annotationType === 'text'
        const el = document.createElement('div')
        el.className = text ? 'rd-text' : 'rd-area'
        place(el, vp, a)
        const id = a.localId ?? a.id
        if (text) {
          el.dataset.box = a.id
          el.textContent = a.comment
        } else
          // Only the frame is in the way of the pointer: the words inside can still be selected.
          for (const side of ['n', 'e', 's', 'w']) {
            const edge = document.createElement('i')
            edge.className = `rd-edge ${side}`
            edge.dataset.box = a.id
            el.append(edge)
          }
        if (selected.current && (named(a, selected.current) || id === selected.current)) {
          el.classList.add('on')
          for (const grip of GRIPS[text ? 'text' : 'image']) {
            const b = document.createElement('b')
            b.className = `rd-grip ${grip}`
            b.dataset.grip = grip
            b.dataset.of = a.id
            el.append(b)
          }
        }
        g.append(el)
      }
      const w = writing.current
      if (w && w.ann.position!.pageIndex === pageIndex) {
        place(w.el, vp, w.ann)
        const host = now.current.layer(pageIndex, true, 'write')
        // The page was drawn anew at another size.
        if (host && w.el.parentElement !== host) {
          host.append(w.el)
          w.el.focus({ preventScroll: true })
        }
      }
    },
    [all, page, place]
  )
  const paintAll = useCallback(() => {
    for (let i = 0; i < now.current.pages().length; i++) paint(i)
  }, [paint])
  useEffect(() => {
    if (o.ready) paintAll()
  }, [o.ready, o.annotations, paintAll])

  const select = useCallback(
    (id: string | null) => {
      if (selected.current === id) return
      selected.current = id
      paintAll()
    },
    [paintAll]
  )

  /** Draws `a` until the list has it. */
  const settle = useCallback(
    async (key: string, a: Annotation, saving: () => Promise<unknown> | unknown) => {
      live.current.set(key, a)
      paint(a.position!.pageIndex)
      try {
        return await saving()
      } finally {
        window.setTimeout(() => {
          // Changed once more meanwhile: that one is still being saved.
          if (live.current.get(key) !== a) return
          live.current.delete(key)
          paint(a.position!.pageIndex)
        }, 80)
      }
    },
    [paint]
  )

  const make = useCallback((kind: BoxKind, position: AnnotationPosition): Annotation => {
    const at = new Date().toISOString()
    return {
      id: NEW,
      annotationType: kind,
      color: lastColor(kind),
      text: '',
      comment: '',
      pageLabel: now.current.label(position.pageIndex),
      sortIndex: '',
      position,
      tags: [],
      syncState: 'local',
      dateAdded: at,
      dateModified: at,
    }
  }, [])
  const create = useCallback(
    (a: Annotation) =>
      settle(NEW, a, () =>
        now.current.onCreate({
          annotationType: a.annotationType,
          color: a.color,
          text: '',
          comment: a.comment,
          position: a.position,
          pageHint: a.position!.pageIndex,
          pageLabel: a.pageLabel,
        })
      ) as Promise<Annotation | undefined>,
    [settle]
  )

  // ---- Writing ----
  const finish = useCallback(() => {
    const w = writing.current
    if (!w) return
    writing.current = null
    const text = w.el.value.trim()
    w.el.remove()
    const page = w.ann.position!.pageIndex
    if (w.docId !== now.current.docId) {
      // Another paper was opened in its place meanwhile.
      const position = fitText(w.ann.position!, text, w)
      if (text && w.id) void api.annotationUpdate(w.docId, w.id, { comment: text, position }).catch(() => {})
      else if (text)
        void api
          .annotationCreate(w.docId, { annotationType: 'text', color: w.ann.color, text: '', comment: text, position, pageHint: page, pageLabel: w.ann.pageLabel })
          .catch(() => {})
      return
    }
    if (w.id === null) {
      if (text) void create({ ...w.ann, comment: text, position: fitText(w.ann.position!, text, w) })
    } else {
      const before = find(w.id)
      if (!text) void now.current.onDelete(w.id)
      else if (before && before.comment !== text) {
        const a = { ...before, comment: text, position: fitText(before.position!, text, w) }
        void settle(w.id, a, () => now.current.onUpdate(w.id!, { comment: text, position: a.position }))
      }
    }
    paint(page)
  }, [create, find, paint, settle])

  const write = useCallback(
    (ann: Annotation, id: string | null, fixed: boolean) => {
      finish()
      now.current.closeCard()
      selected.current = null
      const p = ann.position!
      const box = now.current.pages()[p.pageIndex]
      const r = p.rects![0]!
      // As far as the edge of the page.
      const max = box && !p.rotation ? clamp(box.left + box.width - 5 - r[0], 40, MAX_WIDTH) : MAX_WIDTH
      const el = document.createElement('textarea')
      el.className = 'rd-text rd-text-write'
      el.value = ann.comment
      el.rows = 1
      el.spellcheck = false
      el.setAttribute('aria-label', t('Text box'))
      const w: Writing = { docId: now.current.docId, id, ann, el, fixed, max }
      const fit = () => {
        w.ann = { ...w.ann, position: fitText(w.ann.position!, el.value, w) }
        const vp = page(p.pageIndex)?.viewport
        if (vp) place(el, vp, w.ann)
      }
      el.addEventListener('input', fit)
      el.addEventListener('blur', () => {
        // Not when the page under it is only being drawn anew.
        window.setTimeout(() => writing.current === w && el.isConnected && document.activeElement !== el && document.hasFocus() && finish())
      })
      el.addEventListener('keydown', e => {
        e.stopPropagation()
        if (e.isComposing || e.keyCode === 229) return
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
          e.preventDefault()
          finish()
        }
      })
      writing.current = w
      fit()
      paintAll()
      el.focus({ preventScroll: true })
      el.setSelectionRange(el.value.length, el.value.length)
    },
    [finish, page, paintAll, place]
  )
  const writeIn = useCallback(
    (id: string) => {
      const a = find(id)
      if (!a?.position || a.annotationType !== 'text') return
      const size = a.position.fontSize ?? TEXT_SIZE
      const r = a.position.rects![0]!
      write(a, a.id, r[3] - r[1] >= 2 * size)
    },
    [find, write]
  )
  const letters = useCallback(
    (id: string, dir: 1 | -1) => {
      const a = find(id)
      if (!a?.position?.rects) return
      const size = a.position.fontSize ?? TEXT_SIZE
      const fontSize = textSizeAfter(size, dir)
      if (fontSize === size) return
      const r = a.position.rects[0]!
      // Lines broken by the box's width stay as they are, larger or smaller; so the width goes along.
      const fixed = r[3] - r[1] >= 2 * size
      const scaled = fixed ? resized(a.position, ((r[2] - r[0]) * fontSize) / size, ((r[3] - r[1]) * fontSize) / size) : a.position
      const position = fitText({ ...scaled, fontSize }, a.comment, { fixed })
      void settle(a.id, { ...a, position }, () => now.current.onUpdate(a.id, { position }))
    },
    [find, settle]
  )

  const setTool = useCallback(
    (kind: PdfTool | null) => {
      finish()
      now.current.closeCard()
      select(null)
      window.getSelection()?.removeAllRanges()
      setToolState(kind)
    },
    [finish, select]
  )
  useEffect(() => {
    const on = now.current.container.current?.classList
    on?.toggle('placing', !!tool)
    on?.toggle('marking', isPen(tool))
  }, [tool, o.ready])

  const { shared } = o
  useEffect(() => {
    if (shared && shared.tool !== toolRef.current) setTool(shared.tool)
    // Only when the other view changed it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shared?.tool, !!shared])
  useEffect(() => {
    if (now.current.shared && now.current.shared.tool !== tool) now.current.shared.set(tool)
  }, [tool])

  // ---- The pointer ----
  useEffect(() => {
    const el = now.current.container.current
    if (!o.ready || !el) return
    let stop: ((done: boolean) => void) | null = null

    /** Follows the pointer until it lets go. `end` hears whether it went anywhere. */
    const follow = (e: MouseEvent, move: (dx: number, dy: number) => void, end: (moved: boolean) => void) => {
      let moved = false
      const onMove = (m: MouseEvent) => {
        if (!(m.buttons & 1)) return stop?.(true)
        m.preventDefault()
        m.stopPropagation()
        const dx = m.clientX - e.clientX
        const dy = m.clientY - e.clientY
        if (!moved && Math.hypot(dx, dy) < STILL) return
        moved = true
        move(dx, dy)
      }
      const onUp = () => stop?.(true)
      stop = done => {
        stop = null
        window.removeEventListener('mousemove', onMove, true)
        window.removeEventListener('mouseup', onUp, true)
        end(done && moved)
      }
      window.addEventListener('mousemove', onMove, true)
      window.addEventListener('mouseup', onUp, true)
    }

    const change = (a: Annotation, e: MouseEvent, to: (dx: number, dy: number) => AnnotationPosition) => {
      const pageIndex = a.position!.pageIndex
      let position = a.position!
      follow(
        e,
        (dx, dy) => {
          if (!live.current.has(a.id)) now.current.closeCard()
          position = to(dx, dy)
          live.current.set(a.id, { ...a, position })
          paint(pageIndex)
        },
        moved => {
          swallow.current = moved
          if (moved) void settle(a.id, { ...a, position }, () => now.current.onUpdate(a.id, { position }))
          // Let go by Escape. A mere click leaves everything as it is, or it would lose what it was on.
          else if (live.current.delete(a.id)) paint(pageIndex)
        }
      )
    }

    /** The words are selected as always (`dragSelect`); let go, they are marked instead of asked about. */
    const pen = (e: MouseEvent, kind: 'highlight' | 'underline') => {
      const color = lastColor(kind)
      el.style.setProperty('--mark', color)
      const up = (m: MouseEvent) => {
        // Put away by Escape meanwhile.
        if (toolRef.current !== kind) return
        const selection = window.getSelection()
        const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null
        const moved = Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) >= STILL
        const pick = moved && range ? readPdfSelection(range) : null
        selection?.removeAllRanges()
        swallow.current = moved
        if (!pick) return
        const { text, anchor, position, pageLabel } = pick
        void now.current.onCreate({ annotationType: kind, color, text, comment: '', tags: penTags(kind), anchor, position, pageHint: position.pageIndex, pageLabel })
      }
      window.addEventListener('mouseup', up, { capture: true, once: true })
    }

    const onDown = (e: MouseEvent) => {
      swallow.current = false
      pressed.current = null
      const target = e.target as HTMLElement
      if (e.button !== 0 || e.ctrlKey || target === writing.current?.el) return
      const wrote = !!writing.current
      finish()
      const kind = toolRef.current
      if (isPen(kind)) {
        select(null)
        return pen(e, kind)
      }
      const div = target.closest<HTMLElement>('.pdfViewer .page')
      const pageIndex = Number(div?.dataset.pageNumber) - 1
      const v = div ? page(pageIndex) : null
      const grip = target.dataset.grip as Grip | undefined
      const hit = find(target.dataset.of ?? target.closest<HTMLElement>('[data-box]')?.dataset.box ?? null)

      if (kind && v && div) {
        e.preventDefault()
        const box = div.getBoundingClientRect()
        const x0 = clamp(e.clientX - box.left, 0, box.width)
        const y0 = clamp(e.clientY - box.top, 0, box.height)
        const g = now.current.layer(pageIndex, true, 'draft')
        const sketch = document.createElement('div')
        sketch.className = `rd-sketch ${kind}`
        if (kind !== 'cut') sketch.style.setProperty('--c', lastColor(kind))
        let x1 = x0
        let y1 = y0
        follow(
          e,
          (dx, dy) => {
            x1 = clamp(x0 + dx, 0, box.width)
            y1 = clamp(y0 + dy, 0, box.height)
            sketch.style.cssText += `;left:${Math.min(x0, x1)}px;top:${Math.min(y0, y1)}px;width:${Math.abs(x1 - x0)}px;height:${Math.abs(y1 - y0)}px`
            if (!sketch.parentElement) g?.append(sketch)
          },
          moved => {
            sketch.remove()
            // Escape: the tool is already put away.
            if (!toolRef.current) return
            swallow.current = true
            const vp = v.viewport
            if (kind === 'image' || kind === 'cut') {
              const rect = roundRect(corners(vp, x0, y0, x1, y1))
              // Too small to be meant.
              if (!moved || rect[2] - rect[0] < MIN_AREA || rect[3] - rect[1] < MIN_AREA) return
              setToolState(null)
              if (kind === 'cut') return now.current.onCut(pageIndex, rect)
              void create(make('image', { pageIndex, rects: [rect] })).then(made => {
                if (!made) return
                select(made.id)
                now.current.openCard(made.id, pageIndex, rect)
              })
              return
            }
            setToolState(null)
            // The box is upright as the page is seen, whichever way the PDF stores it.
            const rotation = vp.rotation % 360
            const wide = Math.abs(x1 - x0) / vp.scale
            const fixed = moved && wide >= TEXT_SIZE * 2
            const w = fixed ? wide : TEXT_SIZE
            const left = Math.min(x0, x1)
            const top = fixed ? Math.min(y0, y1) : y0 - (TEXT_SIZE * 0.6 * vp.scale)
            const [cx, cy] = vp.convertToPdfPoint(left + (w * vp.scale) / 2, top + (TEXT_SIZE * vp.scale) / 2)
            const rect = roundRect([cx - w / 2, cy - TEXT_SIZE / 2, cx + w / 2, cy + TEXT_SIZE / 2])
            write(make('text', { pageIndex, rects: [rect], fontSize: TEXT_SIZE, rotation }), null, fixed)
          }
        )
        return
      }

      if (!hit || !v) {
        select(null)
        // The click only ended the writing.
        if (wrote) swallow.current = true
        return
      }
      e.preventDefault()
      pressed.current = hit.id
      const vp = page(hit.position!.pageIndex)!.viewport
      const r = hit.position!.rects![0]! as Rect
      if (!grip) {
        const b = now.current.pages()[hit.position!.pageIndex]
        const origin = vp.convertToPdfPoint(0, 0)
        change(hit, e, (dx, dy) => {
          const p = vp.convertToPdfPoint(dx, dy)
          let mx = p[0] - origin[0]
          let my = p[1] - origin[1]
          if (b) {
            mx = clamp(mx, b.left - r[0], b.left + b.width - r[2])
            my = clamp(my, b.bottom - r[1], b.bottom + b.height - r[3])
          }
          return { ...hit.position!, rects: [roundRect([r[0] + mx, r[1] + my, r[2] + mx, r[3] + my])] }
        })
        return
      }
      const [left, top, right, bottom] = boxIn(vp, r)
      const least = MIN_AREA * vp.scale
      change(hit, e, (dx, dy) => {
        if (hit.annotationType === 'text') {
          // Along the lines of the box, which may be turned.
          const a = ((vp.rotation - (hit.position!.rotation ?? 0)) * Math.PI) / 180
          const x = (dx * Math.cos(a) + dy * Math.sin(a)) / vp.scale
          const y = (dy * Math.cos(a) - dx * Math.sin(a)) / vp.scale
          return pulled(hit.position!, hit.comment, grip, x, y)
        }
        return {
          ...hit.position!,
          rects: [
            roundRect(
              corners(
                vp,
                grip.includes('w') ? clamp(left + dx, 0, right - least) : left,
                grip.includes('n') ? clamp(top + dy, 0, bottom - least) : top,
                grip.includes('e') ? clamp(right + dx, left + least, vp.width) : right,
                grip.includes('s') ? clamp(bottom + dy, top + least, vp.height) : bottom
              )
            ),
          ],
        }
      })
    }

    const onClick = (e: MouseEvent) => {
      if (swallow.current) {
        swallow.current = false
        e.preventDefault()
        e.stopPropagation()
        return
      }
      const target = e.target as HTMLElement
      if (target === writing.current?.el) return e.stopPropagation()
      const hit = find(pressed.current)
      if (!hit) return
      e.stopPropagation()
      select(hit.id)
      now.current.openCard(hit.id, hit.position!.pageIndex, hit.position!.rects![0]! as Rect)
    }
    const onDouble = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      if (target === writing.current?.el) return e.stopPropagation()
      if (toolRef.current) return e.stopPropagation()
      const id = pressed.current
      if (!id || find(id)?.annotationType !== 'text') return
      e.preventDefault()
      e.stopPropagation()
      writeIn(id)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        // Closes the card first; the box stays in hand.
        if (now.current.cardOpen || (!toolRef.current && !stop && !selected.current)) return
        if (toolRef.current) {
          e.preventDefault()
          toolRef.current = null
          setToolState(null)
        }
        stop?.(false)
        select(null)
        return
      }
      if ((e.key !== 'Backspace' && e.key !== 'Delete') || e.metaKey || e.ctrlKey || e.altKey || now.current.cardOpen || !selected.current) return
      const on = document.activeElement as HTMLElement | null
      if (on?.tagName === 'INPUT' || on?.tagName === 'TEXTAREA' || on?.isContentEditable) return
      const a = find(selected.current)
      if (!a) return
      e.preventDefault()
      select(null)
      void now.current.onDelete(a.id)
    }
    /** Pressed elsewhere in the window: a box isn't in hand any more, unless it was its own card. */
    const onAway = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      if (el.contains(target)) return
      finish()
      if (!target.closest?.('.ann-pop')) select(null)
    }
    el.addEventListener('mousedown', onDown, true)
    el.addEventListener('click', onClick, true)
    el.addEventListener('dblclick', onDouble, true)
    window.addEventListener('mousedown', onAway)
    // Before the card hears of it.
    window.addEventListener('keydown', onKey, true)
    return () => {
      stop?.(false)
      el.removeEventListener('mousedown', onDown, true)
      el.removeEventListener('click', onClick, true)
      el.removeEventListener('dblclick', onDouble, true)
      window.removeEventListener('mousedown', onAway)
      window.removeEventListener('keydown', onKey, true)
      finish()
    }
  }, [o.ready, create, find, finish, make, page, paint, select, settle, write, writeIn])

  return { tool, setTool, paint, select, writeIn, letters }
}

/** Two corners on the page as it is seen, as a rectangle of the PDF's. */
function corners(vp: Viewport, x0: number, y0: number, x1: number, y1: number): Rect {
  const [ax, ay] = vp.convertToPdfPoint(x0, y0)
  const [bx, by] = vp.convertToPdfPoint(x1, y1)
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)]
}
