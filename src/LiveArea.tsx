import { useEffect, useRef, useState } from 'react'
import { type Annotation, api, errorText } from './api'
import type { Spot } from './appWindow'
import { cropPage } from './pdfCrop'
import { boxIn, cleanPdfText, type Rect } from './pdfGeometry'
import { loadCore } from './pdfjs'
import { alignLetters } from './pdfLetters'
import { acquirePdf } from './pdfOpen'

const percent = (part: number, whole: number) => `${(part / whole) * 100}%`

/** Places `el` over `box` of a page of this size, wherever the page's scale goes. */
function put(el: HTMLElement, [x0, y0, x1, y1]: Rect, size: { width: number; height: number }) {
  Object.assign(el.style, { left: percent(x0, size.width), top: percent(y0, size.height), width: percent(x1 - x0, size.width), height: percent(y1 - y0, size.height) })
}

/** The highlights of the paper on this page. */
function marksOn(list: Annotation[], pageIndex: number): { cls: string; color: string; rect: Rect }[] {
  return list.flatMap(({ annotationType: kind, color, position }) => {
    if (!position || (kind !== 'highlight' && kind !== 'underline')) return []
    const rects = position.pageIndex === pageIndex ? position.rects : position.pageIndex + 1 === pageIndex ? position.nextPageRects : undefined
    return (rects ?? []).map(rect => ({ cls: kind === 'highlight' ? 'rd-hl' : 'rd-ul', color, rect }))
  })
}

/**
 * A part of a PDF page that works as the page does: its text can be selected, its links followed. It is as wide as
 * its window. `onSize`: how high it is at this width.
 */
export function LiveArea({ docId, spot, onSize }: { docId: string; spot: Spot; onSize: (height: number) => void }) {
  const host = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<string | null>(null)
  const sized = useRef(onSize)
  sized.current = onSize

  useEffect(() => {
    const el = host.current
    if (!el) return
    const { pageIndex, rect } = spot
    const file = acquirePdf(docId, false)
    let dead = false
    let undo = () => {}
    void (async () => {
      const [core, { pdf }] = await Promise.all([loadCore(), file.opened])
      const page = await pdf.getPage(pageIndex + 1)
      if (dead) return
      const one = page.getViewport({ scale: 1 })
      const box = boxIn(one, rect)
      const [x0, y0, x1, y1] = box
      const sheet = document.createElement('div')
      sheet.className = 'live-page'
      el.replaceChildren(sheet)
      let canvas: HTMLCanvasElement | null = null

      // The letters and links follow the scale by themselves; only the picture is drawn anew.
      const fit = () => {
        const scale = el.clientWidth / (x1 - x0)
        el.style.height = `${(y1 - y0) * scale}px`
        sheet.style.setProperty('--scale-factor', String(scale))
        Object.assign(sheet.style, { width: `${one.width * scale}px`, height: `${one.height * scale}px`, left: `${-x0 * scale}px`, top: `${-y0 * scale}px` })
        return scale
      }
      let turn = 0
      const draw = async () => {
        const mine = ++turn
        const next = await cropPage(pdf, pageIndex, rect, fit() * (window.devicePixelRatio || 1))
        if (dead || mine !== turn) return
        put(next, box, one)
        if (canvas) canvas.replaceWith(next)
        else sheet.prepend(next)
        canvas = next
      }
      sized.current((y1 - y0) * fit())
      await draw()
      if (dead) return

      let timer = 0
      const watch = new ResizeObserver(() => {
        fit()
        window.clearTimeout(timer)
        timer = window.setTimeout(() => void draw().catch(() => {}), 140)
      })
      watch.observe(el)
      const under = document.createElement('div')
      under.className = 'rd-under'
      canvas!.after(under)
      const marks = async () => {
        const list = await api.annotationsList(docId).catch(() => null)
        if (!list || dead) return
        under.replaceChildren(
          ...marksOn(list, pageIndex).map(m => {
            const mark = Object.assign(document.createElement('div'), { className: m.cls })
            mark.style.position = 'absolute'
            mark.style.setProperty('--c', m.color)
            put(mark, boxIn(one, m.rect), one)
            return mark
          })
        )
      }
      window.addEventListener('focus', marks)
      undo = () => {
        watch.disconnect()
        window.clearTimeout(timer)
        window.removeEventListener('focus', marks)
      }
      void marks()

      const letters = Object.assign(document.createElement('div'), { className: 'textLayer' })
      sheet.append(letters)
      const text = new core.TextLayer({
        textContentSource: page.streamTextContent({ includeMarkedContent: true, disableNormalization: true }),
        container: letters,
        viewport: page.getViewport({ scale: fit() }),
      })
      await text.render()
      await alignLetters(core, pdf, page, letters).catch(() => {})
      if (dead) return
      // What is outside can't be seen, so it isn't to be selected either.
      const seen = el.getBoundingClientRect()
      for (const span of text.textDivs) {
        const r = span.getBoundingClientRect()
        const [x, y] = [(r.left + r.right) / 2, (r.top + r.bottom) / 2]
        if (r.right <= seen.left || r.left >= seen.right || y <= seen.top || y >= seen.bottom || !Number.isFinite(x)) {
          if (span.nextElementSibling?.nodeName === 'BR') span.nextElementSibling.remove()
          span.remove()
        }
      }

      for (const a of (await page.getAnnotations()) as { subtype?: string; rect: Rect; url?: string; dest?: unknown }[]) {
        if (dead) return
        if (a.subtype !== 'Link' || (!a.url && !a.dest)) continue
        const link = Object.assign(document.createElement('a'), { className: 'live-link', title: a.url ?? '' })
        put(link, boxIn(one, a.rect), one)
        link.onclick = () => void (a.url ? api.openExternalUrl(a.url) : api.pieceGoTo(`dest:${JSON.stringify(a.dest)}`)).catch(() => {})
        sheet.append(link)
      }
    })().catch(e => {
      if (dead) return
      setError(errorText(e))
      sized.current(90)
    })
    return () => {
      dead = true
      undo()
      file.release()
    }
  }, [docId, spot])

  if (error) return <p className="float-block">{error}</p>
  return (
    <div
      ref={host}
      className="live-area"
      onCopy={e => {
        const text = cleanPdfText(window.getSelection()?.toString() ?? '')
        if (!text) return
        e.clipboardData.setData('text/plain', text)
        e.preventDefault()
      }}
    />
  )
}
