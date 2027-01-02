import { useEffect, useMemo, useRef, useState } from 'react'
import { t, useT } from './i18n'
import { ChevronRightIcon } from './Icons'
import type { Doc } from './api'
import type { OutlineItem, OutlineKind } from './paperIndex'
import { PrintedEquation, usePicture } from './Shown'
import { fitting } from './pictures'

const GROUPS: { kind: Exclude<OutlineKind, 'section'>; title: string }[] = [
  { kind: 'figure', title: 'Figures' },
  { kind: 'table', title: 'Tables' },
  { kind: 'equation', title: 'Equations' },
]

/** Localized "Figure 3" / "Table 2" / "Equation 4" from an outline label. */
export function outlineLabel(item: OutlineItem): string {
  const m = /^(Figure|Table|Equation) (.+)$/.exec(item.label)
  if (!m) return item.label
  return t(`${m[1]} {n}`, { n: m[2]! })
}

/** Where the appendix begins: its own heading, or the first lettered section after the references. */
function appendixFrom(sections: OutlineItem[]): number {
  const refs = sections.findIndex(s => s.depth === 1 && /^(references|bibliography)\b/i.test(s.label))
  const at = sections.findIndex((s, i) => s.depth === 1 && (/^(appendi|supplement)/i.test(s.label) || (refs >= 0 && i > refs && /^[A-Z](\.|\s)/.test(s.label))))
  // A few lines are no burden.
  return at >= 0 && sections.length - at > 3 ? at : sections.length
}

/** A figure or table as it looks, which is how one remembers it. Its name only, when the PDF is not on this Mac. */
function Thing({ doc, item, onJump }: { doc: Doc; item: OutlineItem; onJump: (blockIndex: number) => void }) {
  const { box, url } = usePicture(doc, item.label)
  return (
    <button ref={box} type="button" className={`ol-pic${url ? ' drawn' : ''}`} onClick={() => onJump(item.blockIndex)} title={item.sub}>
      {url ? <img src={fitting(url, 700)} alt="" draggable={false} decoding="async" /> : <span className="ol-sub">{item.sub}</span>}
      <small>{outlineLabel(item)}</small>
    </button>
  )
}

/** The paper's structure: its sections as a tree with the appendix folded away, then its figures and tables as pictures, and its equations. */
export function OutlinePanel({
  doc,
  items,
  activeBlock,
  onJump,
}: {
  doc: Doc
  items: OutlineItem[]
  activeBlock: number | null
  onJump: (blockIndex: number) => void
}) {
  useT()
  const [query, setQuery] = useState('')
  const [closed, setClosed] = useState<Set<string>>(() => new Set(['equation', 'appendix']))
  const listRef = useRef<HTMLDivElement>(null)
  const q = query.trim().toLowerCase()
  const shown = useMemo(
    () => (q ? items.filter(x => `${x.label} ${outlineLabel(x)} ${x.sub}`.toLowerCase().includes(q)) : items),
    [items, q]
  )
  const sections = shown.filter(x => x.kind === 'section')

  // Keep the current section visible in the list as the paper scrolls.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('.ol-item.active')
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeBlock])

  const toggle = (key: string) =>
    setClosed(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  // A section whose parent is collapsed is hidden.
  const visibleSections: OutlineItem[] = []
  let hideBelow = Infinity
  for (const s of sections) {
    if (s.depth > hideBelow) continue
    hideBelow = Infinity
    visibleSections.push(s)
    if (!q && closed.has(`s${s.blockIndex}`)) hideBelow = s.depth
  }
  const from = q ? Infinity : appendixFrom(sections)
  const appendix = new Set(sections.slice(from))
  const inAppendix = sections.findIndex(s => s.blockIndex === activeBlock) >= from
  const appendixShut = closed.has('appendix') && !inAppendix
  const hasChildren = (s: OutlineItem) => {
    const i = sections.indexOf(s)
    return i >= 0 && i < sections.length - 1 && sections[i + 1]!.depth > s.depth
  }

  return (
    <div className="outline-panel">
      <div className="ol-search">
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder={t('Filter outline')} aria-label={t('Filter outline')} />
      </div>
      <div className="ol-list" ref={listRef}>
        {items.length === 0 && <div className="ol-empty">{t('No sections in this paper yet')}</div>}
        {visibleSections.length > 0 && (
          <div className="ol-group">
            <div className="ol-group-title">{t('Sections')}</div>
            {visibleSections.map(s => {
              const last = appendix.has(s)
              if (last && appendixShut && s !== sections[from]) return null
              if (last && s === sections[from] && appendixShut)
                return (
                  <button key="appendix" type="button" className="ol-item depth-1 ol-appendix" aria-expanded={false} onClick={() => toggle('appendix')}>
                    <ChevronRightIcon size={11} />
                    <span className="ol-label">{t('Appendix')}</span>
                    <span className="ol-count">{appendix.size}</span>
                  </button>
                )
              const key = `s${s.blockIndex}`
              const kids = hasChildren(s)
              return (
                <div
                  key={key}
                  className={`ol-item depth-${s.depth}${activeBlock === s.blockIndex ? ' active' : ''}`}
                  style={{ paddingLeft: 6 + (s.depth - 1) * 12 }}
                >
                  {kids && !q ? (
                    <button
                      type="button"
                      className={`ol-twist${closed.has(key) ? '' : ' open'}`}
                      onClick={() => toggle(key)}
                      aria-label={closed.has(key) ? t('Expand') : t('Collapse')}
                    >
                      <ChevronRightIcon size={11} />
                    </button>
                  ) : (
                    <span className="ol-twist-space" />
                  )}
                  <button type="button" className="ol-link" onClick={() => onJump(s.blockIndex)} title={s.sub || s.label}>
                    <span className="ol-label">{s.label}</span>
                    {s.sub && <span className="ol-sub">{s.sub}</span>}
                  </button>
                </div>
              )
            })}
          </div>
        )}
        {GROUPS.map(g => {
          const list = shown.filter(x => x.kind === g.kind)
          if (!list.length) return null
          const isClosed = !q && closed.has(g.kind)
          return (
            <div key={g.kind} className="ol-group">
              <button type="button" className="ol-group-title ol-group-toggle" onClick={() => toggle(g.kind)} aria-expanded={!isClosed}>
                <ChevronRightIcon size={11} className={isClosed ? '' : 'open'} />
                {t(g.title)}
                <span className="ol-count">{list.length}</span>
              </button>
              {!isClosed && g.kind !== 'equation' && !q && <div className="ol-pics">{list.map(x => <Thing key={x.blockIndex} doc={doc} item={x} onJump={onJump} />)}</div>}
              {!isClosed &&
                (g.kind === 'equation' || q) &&
                list.map(x => (
                  <div key={`${g.kind}${x.blockIndex}`} className="ol-item ol-thing">
                    <button type="button" className="ol-link" onClick={() => onJump(x.blockIndex)} title={x.sub}>
                      <span className="ol-label">{outlineLabel(x)}</span>
                      {g.kind === 'equation' ? <PrintedEquation doc={doc} at={`b:${x.blockIndex}`} /> : x.sub && <span className="ol-sub">{x.sub}</span>}
                    </button>
                  </div>
                ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}
