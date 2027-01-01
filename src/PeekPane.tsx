import { useEffect, useRef, useState } from 'react'
import { withoutPictures } from './notePictures'
import { api, type Annotation, type Distill, type Lang, type MapLink, type MapNode } from './api'
import { FirstPage } from './FirstPage'
import { Glyph } from './Glyph'
import { t, tx, useT } from './i18n'
import { ExternalIcon } from './Icons'
import { peek, usePeek, type Peeked } from './peek'
import { useReading } from './readingState'

type Mine = { marks: Annotation[]; distill: Distill | null }

/** What the reader has of a paper already: their marks and their Distill. */
function useMine(docId: string | null | undefined): Mine | null {
  const [got, setGot] = useState<{ id: string; mine: Mine } | null>(null)
  useEffect(() => {
    if (!docId) return
    let live = true
    void Promise.all([api.annotationsList(docId).catch(() => []), api.distillGet(docId).catch(() => null)]).then(
      ([marks, distill]) => live && setGot({ id: docId, mine: { marks: marks.filter(m => m.text.trim() || m.comment.trim()), distill: distill?.text.trim() ? distill : null } })
    )
    return () => void (live = false)
  }, [docId])
  return got && got.id === docId ? got.mine : null
}

/** The papers it is linked to on the Mind Map. */
function useLinked(p: Peeked | null, lang: Lang): { node: MapNode; why: string }[] {
  const [map, setMap] = useState<{ nodes: MapNode[]; links: MapLink[] } | null>(null)
  const on = !!p
  useEffect(() => {
    if (!on) return
    let live = true
    void api.mindmapGet(lang).then(m => live && setMap(m)).catch(() => {})
    return () => void (live = false)
  }, [on, lang])
  if (!p || !map) return []
  const bare = p.arxivId?.replace(/v\d+$/, '')
  const me = map.nodes.find(n => (p.docId && n.docId === p.docId) || (bare && n.arxiv.replace(/v\d+$/, '') === bare))
  if (!me) return []
  const byId = new Map(map.nodes.map(n => [n.id, n]))
  return map.links
    .filter(l => l.a === me.id || l.b === me.id)
    .map(l => ({ node: byId.get(l.a === me.id ? l.b : l.a), why: l.why }))
    .filter((x): x is { node: MapNode; why: string } => !!x.node)
}

/** The row above or below the one looked at. */
function step(key: string, by: 1 | -1) {
  const rows = [...document.querySelectorAll<HTMLElement>('[data-peek]')]
  const at = rows.findIndex(r => r.dataset.peek === key)
  const next = rows[at < 0 ? 0 : at + by]
  next?.click()
  next?.scrollIntoView({ block: 'nearest' })
}

const SHOWN = 4

/**
 * Peek: a paper beside the list it stands in. Its first page large enough to read, what one has written about it, and what it is
 * linked to, so that it need not be opened to know whether to. Arrow keys go through the list, Return opens, Escape closes.
 */
export function PeekPane({ lang, place, onOpenPaper }: { lang: Lang; /** The tab and view; another one starts without it. */ place: string; onOpenPaper: (node: MapNode) => void }) {
  useT()
  const p = usePeek()
  const mine = useMine(p?.docId)
  const linked = useLinked(p, lang)
  const reading = useReading()
  const box = useRef<HTMLElement>(null)
  useEffect(() => () => peek(null), [place])
  useEffect(() => void box.current?.querySelector('.peek-scroll')?.scrollTo(0, 0), [p?.key])
  useEffect(() => {
    if (!p) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
      if (document.querySelector('.modal-back') || (e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable]')) return
      if (e.key === 'Escape') peek(null)
      else if (e.key === 'ArrowDown') step(p.key, 1)
      else if (e.key === 'ArrowUp') step(p.key, -1)
      else if (e.key === 'Enter' && !(e.target as HTMLElement).closest?.('button, a')) p.open()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [p])
  if (!p) return null
  const progress = p.docId ? Math.round((reading[p.docId]?.progress ?? 0) * 100) : 0
  const facts = [p.authors?.length ? p.authors.slice(0, 4).join(', ') + (p.authors.length > 4 ? ` +${p.authors.length - 4}` : '') : '', ...(p.where ?? [])].filter(Boolean)
  return (
    <aside className="peek" ref={box} aria-label={p.title}>
      <header className="peek-head">
        <button type="button" className="ui-btn primary" onClick={p.open}>{t('Open')}</button>
        {p.add && <button type="button" className="ui-btn" onClick={p.add}>{t('Add to Zotero')}</button>}
        {p.web && <button type="button" className="ui-btn" onClick={p.web}>arXiv <ExternalIcon /></button>}
        <span className="peek-gap" />
        <button type="button" className="ann-card-icon-btn" onClick={() => peek(null)} title={`${t('Close')} (esc)`} aria-label={t('Close')}><Glyph name="close" size={14} /></button>
      </header>
      <div className="peek-scroll">
        <button type="button" className="peek-page" tabIndex={-1} aria-hidden="true" onClick={p.open}>
          <FirstPage key={p.key} docId={p.docId ?? ''} attachment={p.attachment} arxivId={p.arxivId ?? undefined} large mark="PDF" />
        </button>
        <h2 lang="en">{p.title}</h2>
        {facts.length > 0 && <p className="peek-facts">{facts.join(' · ')}</p>}
        {progress > 0 && (
          <p className="peek-progress"><span className="continue-bar" aria-hidden="true"><span style={{ width: `${progress}%` }} /></span>{progress}%</p>
        )}
        {mine?.distill && (
          <section>
            <h3>Distill</h3>
            <p className="peek-distill">{withoutPictures(mine.distill.text).trim()}</p>
          </section>
        )}
        {!!mine?.marks.length && (
          <section>
            <h3>Annotation <small>{mine.marks.length}</small></h3>
            <ul className="peek-marks">
              {mine.marks.slice(0, SHOWN).map(m => (
                <li key={m.id} style={{ '--ann-color': m.color } as React.CSSProperties}>
                  {m.text.trim() && <q lang="en">{m.text.replace(/⟦M\d+⟧/g, '…')}</q>}
                  {m.comment.trim() && <p>{m.comment}</p>}
                </li>
              ))}
            </ul>
          </section>
        )}
        {p.summary && (
          <section>
            <h3>{t('Abstract')}</h3>
            <p className="peek-summary" lang="en">{p.summary}</p>
          </section>
        )}
        {linked.length > 0 && (
          <section>
            <h3>{t('Linked on the Mind Map')}</h3>
            <ul className="peek-linked">
              {linked.slice(0, 6).map(({ node, why }) => (
                <li key={node.id}>
                  <button type="button" onClick={() => onOpenPaper(node)} title={why || node.title}>
                    <FirstPage docId={node.docId ?? ''} arxivId={node.arxiv || undefined} />
                    <span><b lang="en">{node.title}</b>{why && <small>{why}</small>}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <p className="peek-keys">{tx('{arrows} next paper · {enter} open', { arrows: <kbd>↑↓</kbd>, enter: <kbd>↩</kbd> })}</p>
      </div>
    </aside>
  )
}
