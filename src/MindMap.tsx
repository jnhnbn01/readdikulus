import { MapDock, MapSwitch } from './MapSwitch'
import type { MapKind } from './useTabs'
import { FirstPage } from './FirstPage'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api, errorText, type Lang, type MapChange, type MapLink, type MapNode, type MapTaken, type ZoteroItem } from './api'
import { withoutPictures } from './notePictures'
import { Glyph } from './Glyph'
import { Note } from './GuidePanel'
import { t, useT } from './i18n'
import { across, branch, bridge, islands, layTree, type Placed } from './mapTree'
import { RichMarkdown } from './RichMarkdown'

/** Sent when a roadmap has joined the map behind it. */
const MAP_GREW_EVENT = 'readdikulus-mindmap'
/** After a roadmap was made: its papers join the map, and the AI links them to what is there. */
export async function growMap(docId: string, lang: Lang) {
  await api.mindmapConnect(docId, lang, `map-${Date.now().toString(36)}`).catch(() => null)
  window.dispatchEvent(new CustomEvent(MAP_GREW_EVENT))
}

const plain = (md: string) => md.replace(/^#+\s*|^\s*[-*>]\s+/gm, '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim()
const letters = (title: string) => title.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const bare = (arxiv: string) => arxiv.toLowerCase().replace(/v\d+$/, '')
type View = { x: number; y: number; k: number }
type Data = { nodes: MapNode[]; links: MapLink[] }

const MIDDLE_KEY = 'readdikulus.mapMiddle'

/** The whole map, small, with the part that is in the window. A click or a drag goes there. */
function Overview({ placed, bounds, view, stage, onGo }: { placed: Placed[]; bounds: { x: number; y: number; w: number; h: number }; view: { k: number; x: number; y: number }; stage: HTMLElement | null; onGo: (x: number, y: number) => void }) {
  const go = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    onGo(bounds.x + ((e.clientX - r.left) / r.width) * bounds.w, bounds.y + ((e.clientY - r.top) / r.height) * bounds.h)
  }
  const k = Math.min(190 / bounds.w, 150 / bounds.h)
  return (
    <svg
      className="mm-over"
      width={bounds.w * k}
      height={bounds.h * k}
      viewBox={`${bounds.x} ${bounds.y} ${bounds.w} ${bounds.h}`}
      aria-hidden="true"
      onPointerDown={e => {
        e.currentTarget.setPointerCapture(e.pointerId)
        go(e)
      }}
      onPointerMove={e => e.buttons === 1 && go(e)}
    >
      {placed.map(p => <rect key={p.node.id} x={p.x - p.w / 2} y={p.y - p.h / 2} width={p.w} height={p.h} rx={14} className={p.depth === 0 ? 'mid' : p.node.distill ? 'distilled' : ''} />)}
      {stage && <rect className="window" x={-view.x / view.k} y={-view.y / view.k} width={stage.clientWidth / view.k} height={stage.clientHeight / view.k} rx={20} />}
    </svg>
  )
}

/** One map of the reader's papers that grows with every roadmap, seen from the paper in its middle. */
export function MindMapView({
  onMap, lang, zoteroItems, onOpen, onOpenZotero, onFind, onDistill, onRoadmap }: {
  /** Goes to the citation graph, which has the same tab. */
  onMap: (map: MapKind) => void
  lang: Lang
  zoteroItems: ZoteroItem[]
  onOpen: (docId: string, title: string) => void
  onOpenZotero: (item: ZoteroItem) => void
  /** A paper the reader has not seen yet. */
  onFind: (node: MapNode) => void
  onDistill: (docId: string, title: string) => void
  onRoadmap: (docId: string, title: string) => void
}) {
  useT()
  const [map, setMap] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 })
  const [middle, setMiddle] = useState(() => localStorage.getItem(MIDDLE_KEY))
  const [card, setCard] = useState(false)
  /** The paper a link is being drawn from, and then to. */
  const [linking, setLinking] = useState<{ from: string; to: string | null; why: string } | null>(null)
  const [query, setQuery] = useState('')
  /** The list of papers under the search field. */
  const [listed, setListed] = useState(false)
  const [asking, setAsking] = useState<string | null>(null)
  const [told, setTold] = useState<string | null>(null)
  const [removed, setRemoved] = useState<MapTaken | null>(null)
  const stage = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    try {
      setMap(await api.mindmapGet(lang))
    } catch (e) {
      setError(errorText(e))
    }
  }, [lang])
  /** What changed is shown as it was saved, also when it could not be. */
  const change = async (c: MapChange) => {
    try {
      await api.mindmapChange(c)
    } catch (e) {
      setError(errorText(e))
    }
    await load()
  }
  useEffect(() => {
    void load()
    const again = () => void load()
    window.addEventListener(MAP_GREW_EVENT, again)
    return () => window.removeEventListener(MAP_GREW_EVENT, again)
  }, [load])

  const byId = useMemo(() => new Map(map?.nodes.map(n => [n.id, n]) ?? []), [map])
  // Papers the reader has: opened here once, or in Zotero.
  const mine = useMemo(() => {
    const [titles, ids] = [new Map<string, ZoteroItem>(), new Map<string, ZoteroItem>()]
    for (const it of zoteroItems) {
      if (letters(it.title)) titles.set(letters(it.title), it)
      if (it.arxivId) ids.set(bare(it.arxivId), it)
    }
    return new Map(map?.nodes.flatMap(n => {
      const item = (n.arxiv ? ids.get(bare(n.arxiv)) : undefined) ?? titles.get(letters(n.title))
      return n.docId || item ? [[n.id, item ?? null] as const] : []
    }))
  }, [map, zoteroItems])
  const known = useCallback((n: MapNode) => mine.has(n.id), [mine])
  const degree = useMemo(() => {
    const n = new Map<string, number>()
    for (const l of map?.links ?? []) for (const id of [l.a, l.b]) n.set(id, (n.get(id) ?? 0) + 1)
    return n
  }, [map])
  // To choose from: what was distilled, then what a roadmap was made of; with words, every paper that has them.
  const q = query.trim().toLowerCase()
  const ranked = useMemo(
    () => [...(map?.nodes ?? [])].sort((a, b) => Number(!!b.distill) - Number(!!a.distill) || Number(b.seed) - Number(a.seed) || (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0)),
    [map, degree]
  )
  const choice = useMemo(
    () => ranked.filter(n => (q ? `${n.title} ${n.distill ?? ''}`.toLowerCase().includes(q) : n.distill || n.seed || !degree.has(n.id))).slice(0, 60),
    [ranked, q, degree]
  )
  const at = (middle && byId.get(middle)) || ranked[0]
  const placed = useMemo(() => (map && at ? layTree(map.nodes, map.links, at.id, known) : []), [map, at, known])
  const crossing = useMemo(() => across(placed, map?.links ?? []), [placed, map])
  const spot = useMemo(() => new Map(placed.map(p => [p.node.id, p])), [placed])
  const bounds = useMemo(() => {
    const edge = (f: (p: Placed) => number, of: 'min' | 'max') => Math[of](0, ...placed.map(f))
    const [x, y] = [edge(p => p.x - p.w / 2, 'min'), edge(p => p.y - p.h / 2, 'min')]
    return { x, y, w: Math.max(1, edge(p => p.x + p.w / 2, 'max') - x), h: Math.max(1, edge(p => p.y + p.h / 2, 'max') - y) }
  }, [placed])
  /** All of it, however small. */
  const overview = () => {
    const el = stage.current
    if (!el) return
    const k = Math.min(1, (el.clientWidth - 48) / bounds.w, (el.clientHeight - 84) / bounds.h)
    setView({ k, x: el.clientWidth / 2 - (bounds.x + bounds.w / 2) * k, y: el.clientHeight / 2 + 18 - (bounds.y + bounds.h / 2) * k })
  }

  /** The paper in the middle of the window, and as much around it as fits while it can still be read. */
  const fit = useCallback((all: Placed[]) => {
    const el = stage.current
    if (!el || !all.length) return
    const x = Math.max(...all.map(p => Math.abs(p.x) + p.w / 2)) + 36
    const y = Math.max(...all.map(p => Math.abs(p.y) + p.h / 2)) + 30
    const k = Math.max(0.8, Math.min(1.1, el.clientWidth / 2 / x, (el.clientHeight - 56) / 2 / y))
    setView({ k, x: el.clientWidth / 2, y: el.clientHeight / 2 + 20 })
  }, [])
  const ready = !!map
  const shown = useRef(placed)
  shown.current = placed
  useLayoutEffect(() => {
    if (!stage.current) return
    fit(shown.current)
    // Also when its card opens, or a sidebar beside it folds away.
    const watch = new ResizeObserver(() => fit(shown.current))
    watch.observe(stage.current)
    return () => watch.disconnect()
  }, [ready, at?.id, fit])

  // Two fingers move the map, a pinch or ⌘ with the wheel zooms at the pointer.
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const [px, py] = [e.clientX - r.left, e.clientY - r.top]
      setView(v => {
        if (!e.ctrlKey && !e.metaKey) return { ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }
        const k = Math.max(0.08, Math.min(2, v.k * Math.exp(-e.deltaY * 0.01)))
        return { k, x: px - ((px - v.x) / v.k) * k, y: py - ((py - v.y) / v.k) * k }
      })
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [ready])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      if (linking) setLinking(null)
      else if (listed) setListed(false)
      else setCard(false)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [linking, listed])

  /** The map is seen from this paper now, and its card tells about it. */
  const goTo = (id: string) => {
    setMiddle(id)
    setCard(true)
    setListed(false)
    setQuery('')
    localStorage.setItem(MIDDLE_KEY, id)
  }
  const pick = (id: string) => {
    if (linking && !linking.to && id !== linking.from) {
      setListed(false)
      setQuery('')
      return setLinking({ ...linking, to: id })
    }
    setLinking(null)
    setListed(false)
    if (id === at?.id) setCard(c => !c)
    else goTo(id)
  }
  const pan = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest('button, input')) return
    setListed(false)
    const start = { x: e.clientX, y: e.clientY }
    const from = view
    let dragged = false
    const move = (ev: PointerEvent) => {
      const [dx, dy] = [ev.clientX - start.x, ev.clientY - start.y]
      if (!dragged && Math.hypot(dx, dy) < 4) return
      dragged = true
      setView(v => ({ ...v, x: from.x + dx, y: from.y + dy }))
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      if (!dragged) setCard(false)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const addLink = () => {
    if (!linking?.to) return
    const link = { a: linking.from, b: linking.to, why: linking.why.trim() }
    void change({ do: 'link', a: link.a, b: link.b, why: link.why })
    setLinking(null)
  }
  const unlink = (link: MapLink) => {
    void change({ do: 'unlink', a: link.a, b: link.b })
  }
  const remove = async (node: MapNode) => {
    setCard(false)
    try {
      setRemoved(await api.mindmapChange({ do: 'remove', id: node.id }))
      await load()
    } catch (e) {
      setError(errorText(e))
    }
  }
  const restore = async () => {
    if (!removed) return
    setRemoved(null)
    try {
      await api.mindmapChange({ do: 'restore', ...removed })
      await load()
    } catch (e) {
      setError(errorText(e))
    }
  }
  const connect = async () => {
    const request = `map-${Date.now().toString(36)}`
    setAsking(request)
    setError(null)
    setTold(null)
    try {
      const n = await api.mindmapConnect(null, lang, request)
      if (n) await load()
      setTold(n ? t('{n} links added', { n }) : t('No new links found'))
    } catch (e) {
      setError(errorText(e))
    }
    setAsking(null)
  }
  useEffect(() => {
    if (!told && !removed) return
    const id = window.setTimeout(() => (setTold(null), setRemoved(null)), 8000)
    return () => window.clearTimeout(id)
  }, [told, removed])

  if (!map) return <div className="mm">{error && <p className="ann-error" role="alert">{error}</p>}<MapDock map="mindmap" onMap={onMap} /></div>
  const node = card ? at : undefined
  const open = (n: MapNode) => {
    const item = mine.get(n.id)
    if (n.docId) onOpen(n.docId, n.title)
    else if (item) onOpenZotero(item)
    else onFind(n)
  }
  return (
    <div className={`mm${linking && !linking.to ? ' linking' : ''}${view.k < 0.45 ? ' far' : ''}`}>
      <div className="mm-stage" ref={stage} onPointerDown={pan}>
        {map.nodes.length ? (
          <div className="mm-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
            {islands(placed).map(b => <div key={b.id} className={`mm-island${b.middle ? ' mid' : ''}`} style={{ transform: `translate(${b.x}px, ${b.y}px)`, width: b.w, height: b.h }} />)}
            <svg key={at?.id} className="mm-lines" aria-hidden="true">
              {crossing.map(x => <path key={x.key} className="across" d={bridge(x.a, x.b)} />)}
              {placed.map(p => {
                const on = p.from && spot.get(p.from.id)
                return on && <path key={p.node.id} d={p.from!.bridge ? bridge(on, p) : branch(on, p)} className={`${p.from!.solid ? 'solid' : ''}${p.from!.bridge ? ' bridge' : ''}`} />
              })}
            </svg>
            {placed.map(({ node: n, ...p }) => (
              <button
                key={n.id}
                type="button"
                className={`mm-node d${Math.min(2, p.depth)}${p.hub && p.depth > 0 ? ' hub' : ''} ${p.side > 0 ? 'right' : 'left'}${n.distill ? ' distilled' : ''}${known(n) ? '' : ' unseen'}${n.id === linking?.from || n.id === linking?.to ? ' on' : ''}`}
                style={{ transform: `translate(${p.x - p.w / 2}px, ${p.y - p.h / 2}px)`, width: p.w, height: p.h }}
                title={n.title}
                onClick={() => pick(n.id)}
              >
                {(p.depth === 0 || known(n)) && n.docId && <FirstPage docId={n.docId} />}
                <div>
                  <b><Note text={n.title} /></b>
                  {n.distill && <p>{plain(withoutPictures(n.distill)).slice(0, 200)}</p>}
                </div>
              </button>
            ))}
          </div>
        ) : (
          <p className="mm-empty">{t('Papers gather here as you make a Roadmap or write a Distill.')}</p>
        )}
      </div>

      <div className="ws-dock-wrap mm-dock">
        <div className="reader-dock" role="toolbar" aria-label="Mind Map">
        <MapSwitch map="mindmap" onMap={onMap} />
        <label className="dock-search-box mm-search">
          <Glyph name="search" size={13} />
          <input
            value={query}
            onFocus={() => setListed(true)}
            onChange={e => {
              setQuery(e.target.value)
              setListed(true)
            }}
            placeholder={t('Find in the mind map')}
            aria-label={t('Find in the mind map')}
            onKeyDown={e => e.key === 'Enter' && !e.nativeEvent.isComposing && choice[0] && pick(choice[0].id)}
          />
        </label>
        <button type="button" className="dock-btn dock-icon-btn" onClick={() => fit(placed)} title={t('Back to the middle')} aria-label={t('Back to the middle')}><Glyph name="target" /></button>
        <button type="button" className="dock-btn dock-icon-btn" onClick={overview} title={t('The whole map')} aria-label={t('The whole map')}><Glyph name="fit" /></button>
        <span className="mm-count">{map.nodes.length}</span>
        <span className="dock-sep" aria-hidden="true" />
        {asking ? (
          <button type="button" className="dock-btn on" onClick={() => void api.askStop(asking).catch(() => {})}><Glyph name="stop" busy size={13} /> {t('Stop')}</button>
        ) : (
          <button type="button" className="dock-btn" disabled={map.nodes.length < 2} onClick={() => void connect()} title={t('The AI looks for links between groups that stand apart')}><Glyph name="spark" size={13} /> {t('Find links')}</button>
        )}
        </div>
      </div>

      {placed.length > 12 && <Overview placed={placed} bounds={bounds} view={view} stage={stage.current} onGo={(x, y) => setView(v => ({ ...v, x: (stage.current?.clientWidth ?? 0) / 2 - x * v.k, y: (stage.current?.clientHeight ?? 0) / 2 - y * v.k }))} />}

      {listed && choice.length > 0 && (
        <ul className="mm-choice">
          {choice.map(n => (
            <li key={n.id}>
              <button type="button" className={`${n.distill ? 'distilled' : ''}${known(n) ? '' : ' unseen'}${n.id === at?.id ? ' on' : ''}`} onClick={() => pick(n.id)}><span><Note text={n.title} /></span></button>
            </li>
          ))}
        </ul>
      )}

      {linking && (
        <form
          className="mm-link"
          onSubmit={e => {
            e.preventDefault()
            addLink()
          }}
        >
          {linking.to ? (
            <>
              <span>{byId.get(linking.from)?.title} <Glyph name="link" size={12} /> {byId.get(linking.to)?.title}</span>
              <input autoFocus value={linking.why} onChange={e => setLinking({ ...linking, why: e.target.value })} placeholder={t('What links them, in one line')} aria-label={t('What links them, in one line')} />
              <button type="submit" className="ui-btn primary">{t('Link')}</button>
            </>
          ) : (
            <span>{t('Click the paper to link to')}</span>
          )}
          <button type="button" className="ico" onClick={() => setLinking(null)} title={t('Cancel')} aria-label={t('Cancel')}><Glyph name="close" /></button>
        </form>
      )}

      {node && (
        <aside className="mm-card" aria-label={node.title}>
          {node.docId && <FirstPage key={node.docId} docId={node.docId} large />}
          <header>
            <h2><Note text={node.title} /></h2>
            <button type="button" className="ann-card-icon-btn" onClick={() => setCard(false)} title={t('Close')} aria-label={t('Close')}><Glyph name="close" size={13} /></button>
          </header>
          <div className="mm-acts">
            <button type="button" className="ico" onClick={() => open(node)} title={t('Open the paper')} aria-label={t('Open the paper')}><Glyph name="open" /></button>
            {node.docId && <button type="button" className="ico" onClick={() => onRoadmap(node.docId!, node.title)} title="Roadmap" aria-label="Roadmap"><Glyph name="roadmap" /></button>}
            <button type="button" className="ico" onClick={() => setLinking({ from: node.id, to: null, why: '' })} title={t('Link to another paper')} aria-label={t('Link to another paper')}><Glyph name="link" /></button>
            <button type="button" className="ico" onClick={() => void remove(node)} title={t('Take off the map')} aria-label={t('Take off the map')}><Glyph name="trash" /></button>
          </div>
          <div className="mm-body">
            <p className={`mm-known${known(node) ? '' : ' unseen'}`}>{mine.get(node.id) ? t('In Zotero') : node.docId ? t('Opened before') : t('New to you')}{node.year ? ` · ${node.year}` : ''}</p>
            {node.distill ? (
              <div className="mm-text">
                <RichMarkdown text={node.distill} />
                {node.docId && <button type="button" className="tr-easy" onClick={() => onDistill(node.docId!, node.title)}><Glyph name="pencil" size={13} /> {t('Edit')}</button>}
              </div>
            ) : (
              node.docId && <button type="button" className="ui-btn" onClick={() => onDistill(node.docId!, node.title)}><Glyph name="distill" size={14} /> {t('Write a Distill')}</button>
            )}
            <ul className="mm-list">
              {map.links
                .filter(l => l.a === node.id || l.b === node.id)
                .map(l => {
                  const other = byId.get(l.a === node.id ? l.b : l.a)
                  return (
                    other && (
                      <li key={other.id}>
                        <button type="button" className="mm-other" onClick={() => goTo(other.id)}>
                          <div>
                            <b><Note text={other.title} /></b>
                            {l.why && <span>{l.why}</span>}
                          </div>
                        </button>
                        <button type="button" className="ann-card-icon-btn" onClick={() => unlink(l)} title={t('Remove the link')} aria-label={t('Remove the link')}><Glyph name="close" size={12} /></button>
                      </li>
                    )
                  )
                })}
            </ul>
          </div>
        </aside>
      )}

      {(error || told || removed) && (
        <div className={`mm-toast${error ? ' bad' : ''}`} role="status">
          <span>{error ?? (removed ? t('Taken off the map') : told)}</span>
          {!error && removed && <button type="button" onClick={() => void restore()}>{t('Undo')}</button>}
          {error && <button type="button" onClick={() => setError(null)}>{t('Close')}</button>}
        </div>
      )}
    </div>
  )
}
