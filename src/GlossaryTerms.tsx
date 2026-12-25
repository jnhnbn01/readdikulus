import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, type GlossaryEntry, type Lang } from './api'

/** Fired after a paper's glossary changes, or the glossary-term display is switched. */
export const GLOSSARY_EVENT = 'readdikulus-glossary'
export const GLOSSARY_TERMS_KEY = 'readdikulus.glossaryTerms'

export function glossaryTermsOn(): boolean {
  return localStorage.getItem(GLOSSARY_TERMS_KEY) !== '0'
}

export function toggleGlossaryTerms() {
  localStorage.setItem(GLOSSARY_TERMS_KEY, glossaryTermsOn() ? '0' : '1')
  window.dispatchEvent(new CustomEvent(GLOSSARY_EVENT))
}

type HighlightLike = { add(r: Range): void; delete(r: Range): boolean }
type Registry = { get(name: string): HighlightLike | undefined; set(name: string, h: HighlightLike): void }

function registry(): Registry | null {
  const css = (window as unknown as { CSS?: { highlights?: Registry } }).CSS
  const Ctor = (window as unknown as { Highlight?: new () => HighlightLike }).Highlight
  if (!css?.highlights || !Ctor) return null
  if (!css.highlights.get('rd-glossary')) css.highlights.set('rd-glossary', new Ctor())
  return css.highlights
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Underlines the paper's glossary terms in the original text and shows each one's agreed
 * translation on hover. Uses the CSS Custom Highlight API, so the paper's DOM (and the
 * offsets annotations rely on) is never touched.
 */
export function GlossaryTerms({
  root,
  docId,
  lang,
  layoutKey,
  scope = '.en',
}: {
  root: React.RefObject<HTMLDivElement | null>
  docId: string
  lang: Lang
  layoutKey: unknown
  /** What holds the original text inside `root`. */
  scope?: string
}) {
  const [entries, setEntries] = useState<GlossaryEntry[]>([])
  const [on, setOn] = useState(glossaryTermsOn)
  const [tip, setTip] = useState<{ term: string; translation: string; x: number; y: number } | null>(null)
  const ranges = useRef<{ range: Range; entry: GlossaryEntry }[]>([])

  useEffect(() => {
    let alive = true
    const load = () => {
      setOn(glossaryTermsOn())
      api
        .glossaryGet(docId, lang)
        .then(list => alive && setEntries(Array.isArray(list) ? list : []))
        .catch(() => alive && setEntries([]))
    }
    load()
    const onChange = (e: Event) => {
      const d = (e as CustomEvent<{ docId?: string } | undefined>).detail
      if (!d?.docId || d.docId === docId) load()
    }
    window.addEventListener(GLOSSARY_EVENT, onChange)
    return () => {
      alive = false
      window.removeEventListener(GLOSSARY_EVENT, onChange)
    }
  }, [docId, lang])

  // Find the terms in the original-language text and register them as highlight ranges.
  useEffect(() => {
    const reg = registry()
    const el = root.current
    const clear = () => {
      const h = reg?.get('rd-glossary')
      for (const r of ranges.current) h?.delete(r.range)
      ranges.current = []
    }
    if (!reg || !el || !on || entries.length === 0) {
      clear()
      return
    }
    const terms = entries.filter(e => e.term.trim().length >= 2).sort((a, b) => b.term.length - a.term.length)
    const byLower = new Map(terms.map(e => [e.term.toLowerCase(), e]))
    const re = new RegExp(`(?<![\\p{L}\\p{N}])(${terms.map(e => escapeRe(e.term.trim())).join('|')})(?![\\p{L}\\p{N}])`, 'giu')
    let timer = 0
    const scan = () => {
      timer = 0
      clear()
      const h = reg.get('rd-glossary')
      if (!h) return
      const found: { range: Range; entry: GlossaryEntry }[] = []
      for (const col of el.querySelectorAll<HTMLElement>(scope)) {
        const walker = document.createTreeWalker(col, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
          const text = node.data
          if (text.length < 2 || node.parentElement?.closest('.katex, code, .ref-num-tag')) continue
          re.lastIndex = 0
          for (let m = re.exec(text); m; m = re.exec(text)) {
            const entry = byLower.get(m[1]!.toLowerCase())
            if (!entry) continue
            const range = document.createRange()
            range.setStart(node, m.index)
            range.setEnd(node, m.index + m[1]!.length)
            found.push({ range, entry })
            if (found.length > 4000) break
          }
        }
      }
      for (const f of found) h.add(f.range)
      ranges.current = found
    }
    scan()
    // Rows render as the paper loads and translates; rescan shortly after the text changes.
    const mo = new MutationObserver(() => {
      if (!timer) timer = window.setTimeout(scan, 400)
    })
    mo.observe(el, { childList: true, subtree: true, characterData: true })
    return () => {
      mo.disconnect()
      if (timer) window.clearTimeout(timer)
      clear()
    }
  }, [root, entries, on, layoutKey, scope])

  // Hover: find the term under the pointer.
  useEffect(() => {
    const el = root.current
    if (!el || !on || entries.length === 0) return
    let raf = 0
    let last: PointerEvent | null = null
    const check = () => {
      raf = 0
      const e = last
      if (!e) return
      const caret = (document as unknown as { caretRangeFromPoint?: (x: number, y: number) => Range | null }).caretRangeFromPoint?.(e.clientX, e.clientY)
      if (!caret) return setTip(null)
      const hit = ranges.current.find(r => r.range.startContainer === caret.startContainer && r.range.isPointInRange(caret.startContainer, caret.startOffset))
      if (!hit) return setTip(t => (t ? null : t))
      const box = hit.range.getBoundingClientRect()
      setTip(t => (t && t.term === hit.entry.term && t.x === box.left ? t : { term: hit.entry.term, translation: hit.entry.translation, x: box.left, y: box.top }))
    }
    const move = (e: PointerEvent) => {
      last = e
      if (!raf) raf = requestAnimationFrame(check)
    }
    const leave = () => setTip(null)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerleave', leave)
    const main = el.closest('.pdf-scroll, .split-scroll-pane, .main')
    main?.addEventListener('scroll', leave, { passive: true })
    return () => {
      if (raf) cancelAnimationFrame(raf)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerleave', leave)
      main?.removeEventListener('scroll', leave)
    }
  }, [root, entries, on])

  if (!tip) return null
  return createPortal(
    <div className="gloss-tip" style={{ left: Math.max(8, Math.min(window.innerWidth - 260, tip.x)), bottom: window.innerHeight - tip.y + 6 }} role="tooltip">
      <span className="gloss-tip-term">{tip.term}</span>
      <span className="gloss-tip-tr">{tip.translation}</span>
    </div>,
    document.body
  )
}
