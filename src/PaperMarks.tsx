import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Doc, GuideKind, Lang } from './api'
import { CODE_ICON, codeMaps, GUIDE_KINDS, guides, openCode, shownPoints, useAids, useCodePanelShown, useGuideMarks, useHiddenKinds } from './aids'
import { t } from './i18n'

export type PaperMarks = { guide: Map<string, GuideKind>; code: Map<string, string> }

/** What to mark in a paper: the guide's sentences by kind, and the passages with code by name while the code panel is open. */
export function usePaperMarks(doc: Doc, lang: Lang): PaperMarks {
  useAids(doc, lang)
  const guide = guides.use(doc.id, lang).data
  const code = codeMaps.use(doc.id, lang).data
  const codeOpen = useCodePanelShown(doc.id)
  const on = useGuideMarks()
  const hidden = useHiddenKinds()
  return useMemo(
    () => ({
      guide: new Map(on ? shownPoints(guide, hidden).map(p => [p.at.key, p.kind]) : []),
      code: new Map((codeOpen ? code : null)?.links.map(l => [l.at.key, `${l.what} · ${l.name}`])),
    }),
    [guide, code, codeOpen, on, hidden]
  )
}

type HighlightLike = { add(r: Range): void; clear(): void }
type Registry = { get(name: string): HighlightLike | undefined; set(name: string, h: HighlightLike): void }

function layer(kind: GuideKind): HighlightLike | null {
  const css = (window as unknown as { CSS?: { highlights?: Registry } }).CSS
  const Ctor = (window as unknown as { Highlight?: new () => HighlightLike }).Highlight
  if (!css?.highlights || !Ctor) return null
  const name = `rd-guide-${kind}`
  if (!css.highlights.get(name)) css.highlights.set(name, new Ctor())
  return css.highlights.get(name)!
}

/** Ranges of every text view on screen (two in split view), drawn together: a highlight is page-wide. */
const all = new Map<object, { kind: GuideKind; range: Range }[]>()
function draw() {
  for (const { id } of GUIDE_KINDS) layer(id)?.clear()
  for (const list of all.values()) for (const m of list) layer(m.kind)?.add(m.range)
}

type Pin = { key: string; name: string; x: number; y: number }

/** Marks the text view: colours the guide's sentences and puts a button beside passages with code. The paper's own elements stay as they are. */
export function TextMarks({ root, doc, lang, marks, layoutKey }: { root: React.RefObject<HTMLDivElement | null>; doc: Doc; lang: Lang; marks: PaperMarks; layoutKey: unknown }) {
  const [pins, setPins] = useState<Pin[]>([])
  useEffect(() => {
    const el = root.current
    if (!el || (!marks.guide.size && !marks.code.size)) return setPins([])
    const me = {}
    let timer = 0
    const scan = () => {
      timer = 0
      const list: { kind: GuideKind; range: Range }[] = []
      for (const [key, kind] of marks.guide) {
        for (const s of el.querySelectorAll<HTMLElement>(`[data-s="${CSS.escape(key)}"]`)) {
          const range = document.createRange()
          range.selectNodeContents(s)
          list.push({ kind, range })
        }
      }
      all.set(me, list)
      draw()
      const box = el.getBoundingClientRect()
      const next: Pin[] = []
      for (const [key, name] of marks.code) {
        const at = key.startsWith('b:')
          ? el.querySelector<HTMLElement>(`[data-block-index="${CSS.escape(key.slice(2))}"]`)
          : (el.querySelector<HTMLElement>(`.en [data-s="${CSS.escape(key)}"]`) ?? el.querySelector<HTMLElement>(`[data-s="${CSS.escape(key)}"]`))
        const line = at?.getClientRects()[0]
        const row = at?.closest<HTMLElement>('[data-block-index]')?.getBoundingClientRect()
        if (!line || !row || !line.width) continue
        const y = Math.round(line.top - box.top + (key.startsWith('b:') ? line.height / 2 - 10 : 0))
        // Two sentences on one line: the second button goes under the first.
        const free = next.filter(p => Math.abs(p.y - y) < 20).length
        next.push({ key, name, x: Math.round(row.left - box.left), y: y + free * 21 })
      }
      setPins(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    }
    const later = () => {
      if (!timer) timer = window.setTimeout(scan, 300)
    }
    scan()
    // Rows change as the paper loads and translates, and move as its pictures arrive.
    const mo = new MutationObserver(later)
    mo.observe(el, { childList: true, subtree: true, characterData: true })
    const ro = new ResizeObserver(later)
    ro.observe(el)
    return () => {
      mo.disconnect()
      ro.disconnect()
      window.clearTimeout(timer)
      all.delete(me)
      draw()
    }
  }, [root, marks, layoutKey])
  if (!pins.length || !root.current) return null
  return createPortal(
    pins.map(p => (
      <button
        key={p.key}
        type="button"
        className="code-pin in-text"
        style={{ left: p.x, top: p.y }}
        title={t('Show the code: {name}', { name: p.name })}
        aria-label={t('Show the code: {name}', { name: p.name })}
        onClick={e => {
          e.stopPropagation()
          openCode(doc.id, lang, p.key)
        }}
        dangerouslySetInnerHTML={{ __html: CODE_ICON }}
      />
    )),
    root.current
  )
}
