import { useEffect, useMemo, useRef, useState } from 'react'
import type { Doc } from './api'
import { Blank } from './Blank'
import { stripFormatting } from './bookmarks'
import { around, titleOf, type Mentioned } from './context'
import { FoundPage } from './FirstPage'
import { t, useT } from './i18n'
import { outlineLabel } from './Outline'
import { hoverLink, viewLink } from './pdfLink'
import { buildReferenceIndex } from './references'
import { PrintedEquation, usePicture } from './Shown'
import { fitting } from './pictures'

function Thing({ doc, thing, lit, onJump }: { doc: Doc; thing: Mentioned; lit: boolean; onJump: (target: string) => void }) {
  const { box, url } = usePicture(doc, thing.label)
  const b = doc.blocks[thing.block]!
  const caption = (b.kind === 'figure' || b.kind === 'table') && b.caption ? stripFormatting(b.caption.sentences.join(' ')).replace(/^\s*(?:Figure|Fig\.?|Table|Tab\.?)\s*[A-Z]?\d+\s*[:.]?\s*/i, '') : ''
  useEffect(() => {
    if (lit) box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [lit, box])
  return (
    <button ref={box} type="button" className={`cx-thing${lit ? ' lit' : ''}`} onClick={() => onJump(`block:${thing.block}`)} title={t('Show it in the paper')}>
      {thing.kind === 'equation' ? <PrintedEquation doc={doc} at={`b:${thing.block}`} /> : url && <span className="cx-pic"><img src={fitting(url, 1400)} alt="" draggable={false} decoding="async" /></span>}
      <span className="cx-words"><b>{outlineLabel({ kind: thing.kind, label: thing.label, sub: '', blockIndex: thing.block, depth: 0, section: -1 })}</b>{caption && <span lang="en">{caption}</span>}</span>
    </button>
  )
}

const arxivOf = (text: string) => /arXiv[:\s]*(?:preprint\s*arXiv:)?\s*(\d{4}\.\d{4,5})/i.exec(text)?.[1] ?? null

/**
 * Context: what the page one reads speaks of and that stands elsewhere, beside it. It goes along as one reads; the figure or
 * equation named in the sentence under the pointer is marked.
 */
export function ContextPanel({ doc, activeBlock, onJump }: { doc: Doc; activeBlock: number | null; onJump: (target: string) => void }) {
  useT()
  const [at, setAt] = useState<string | null>(viewLink.last || null)
  const [hover, setHover] = useState('')
  const quiet = useRef(0)
  // It follows once one rests, not while pages rush by.
  useEffect(() => {
    const off = viewLink.on(key => {
      window.clearTimeout(quiet.current)
      quiet.current = window.setTimeout(() => setAt(key || null), 160)
    })
    return () => {
      off()
      window.clearTimeout(quiet.current)
    }
  }, [])
  useEffect(() => hoverLink.on(key => setHover(key)), [])
  const { things, cited } = useMemo(() => around(doc, buildReferenceIndex(doc), at, activeBlock), [doc, at, activeBlock])
  // Another page: from its first figure on.
  const box = useRef<HTMLDivElement>(null)
  const names = things.map(x => x.label).join('|')
  useEffect(() => void box.current?.scrollTo(0, 0), [names])
  if (!things.length && !cited.length) return <Blank icon="context" title={t('The figures, equations and papers this page speaks of show here')} />
  return (
    <div className="cx" ref={box}>
      {things.map(x => <Thing key={x.label} doc={doc} thing={x} lit={!!hover && x.from.includes(hover)} onJump={onJump} />)}
      {cited.length > 0 && (
        <section>
          <h3>{t('Cited here')} <small>{cited.length}</small></h3>
          <ul>
            {cited.map(({ entry, from }) => {
              const { title, rest } = titleOf(entry.body)
              const arxiv = arxivOf(entry.text)
              return (
                <li key={entry.num}>
                  <button type="button" className={`cx-ref${hover && from.includes(hover) ? ' lit' : ''}`} onClick={() => onJump(`ref:${entry.num}`)} title={entry.text}>
                    {arxiv ? <FoundPage arxivId={arxiv} /> : <i>{entry.num}</i>}
                    <span><b lang="en">{title}</b>{rest && <small>{rest}</small>}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </div>
  )
}
