import { useEffect, useMemo, useRef, useState } from 'react'
import { t, useT } from './i18n'
import { ChevronRightIcon } from './Icons'
import type { OutlineItem, OutlineKind } from './paperIndex'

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

/** The paper's structure in the explorer, like an IDE's outline view: sections as a tree, then figures, tables and equations. */
export function OutlinePanel({
  items,
  activeBlock,
  onJump,
}: {
  items: OutlineItem[]
  activeBlock: number | null
  onJump: (blockIndex: number) => void
}) {
  useT()
  const [query, setQuery] = useState('')
  const [closed, setClosed] = useState<Set<string>>(() => new Set(['equation']))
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
              {!isClosed &&
                list.map(x => (
                  <div key={`${g.kind}${x.blockIndex}`} className="ol-item ol-thing">
                    <button type="button" className="ol-link" onClick={() => onJump(x.blockIndex)} title={x.sub}>
                      <span className="ol-label">{outlineLabel(x)}</span>
                      {x.sub && <span className={`ol-sub${g.kind === 'equation' ? ' mono' : ''}`}>{x.sub}</span>}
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
