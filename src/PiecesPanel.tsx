import { listen } from '@tauri-apps/api/event'
import { useCallback, useEffect, useRef, useState } from 'react'
import { type Lang, type ListedPiece, api, errorText } from './api'
import { inTauri } from './appWindow'
import { Glyph } from './Glyph'
import { t, useT } from './i18n'

/** What the list shows of a popup besides its name. */
type Look = { picture: string | null; caption: string; block?: number }
/** Drawn once for each figure or area: a popup shows the same as long as it is there. */
const looks = new Map<string, Look>()
const lookKey = (docId: string, { piece }: ListedPiece) => JSON.stringify([docId, piece.label, piece.block, piece.spot, piece.ref?.text])

async function look(docId: string, list: ListedPiece[], lang: Lang) {
  const cut = list.filter(x => x.piece.spot)
  const [pictures, { inline }] = await Promise.all([
    cut.length ? api.pieceThumbs(docId, cut.map(x => x.piece.spot!)).catch(() => []) : [],
    import('./render'),
  ])
  await Promise.all(
    list.map(async x => {
      const made: Look = { picture: pictures[cut.indexOf(x)] ?? null, caption: '' }
      const { block, label, ref } = x.piece
      if (ref) {
        const card = await api.referenceCard(ref.text).catch(() => null)
        made.caption = inline(card?.title ?? ref.text, [])
      }
      if (block !== undefined) {
        const found = await api.pieceContent(docId, label, block, null, lang).catch(() => null)
        const b = found?.block
        made.block = found?.index ?? block
        if (b?.kind === 'figure') made.picture ??= b.images[0] ?? null
        if (b?.kind === 'equation') made.picture ??= b.image ?? null
        if (b?.kind === 'figure' || b?.kind === 'table') {
          const math = Object.assign([] as string[], found!.math)
          // Its name is above it already.
          const words = (b.caption?.sentences.join(' ') ?? '').trim()
          const own = words.startsWith(label) ? words.slice(label.length).replace(/^[\s.:|]+/, '') : words
          made.caption = inline(own, math)
        }
      }
      looks.set(lookKey(docId, x), made)
    })
  )
}

const placeOf = ({ piece }: ListedPiece, seen: Look | undefined) =>
  piece.ref ? (piece.ref.num === null ? null : `ref:${piece.ref.num}`) : piece.block !== undefined ? `block:${seen?.block ?? piece.block}` : piece.spot ? `area:${piece.spot.pageIndex}:${piece.spot.rect.join(',')}` : null

/** The paper's popups in the sidebar: those on screen, and those closed, to be shown again. */
export function PiecesPanel({ docId, lang, onGoTo }: { docId: string; lang: Lang; onGoTo: (docId: string, from: string) => void }) {
  useT()
  const [list, setList] = useState<ListedPiece[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [, drawn] = useState(0)
  const asked = useRef(0)
  const load = useCallback(async () => {
    const seq = ++asked.current
    try {
      const now = await api.piecesList(docId)
      if (seq !== asked.current) return
      setList(now)
      const fresh = now.filter(x => !looks.has(lookKey(docId, x)))
      if (!fresh.length) return
      await look(docId, fresh, lang)
      drawn(n => n + 1)
    } catch (e) {
      if (seq === asked.current) setError(errorText(e))
    }
  }, [docId, lang])
  useEffect(() => {
    void load()
    if (!inTauri) return
    const off = listen<string>('pieces-changed', () => void load())
    return () => {
      asked.current++
      void off.then(un => un()).catch(() => {})
    }
  }, [load])

  const change = (ids: number[], to: 'show' | 'fold' | 'forget') => {
    setError(null)
    void api.piecesChange(docId, ids, to).catch(e => setError(errorText(e)))
  }
  /** Moves the popup at `from` before the one at `to`, or to the end. */
  const move = (from: number, to: number) => {
    if (!list || to === from || to === from + 1) return
    const next = list.filter((_, i) => i !== from)
    next.splice(to > from ? to - 1 : to, 0, list[from]!)
    setList(next)
    void api.piecesSort(docId, next.map(x => x.id)).catch(e => setError(errorText(e)))
  }
  const rows = useRef<HTMLDivElement>(null)
  /** The row that is dragged, and the one it would come before. */
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null)
  const dragged = useRef(false)
  const startDrag = (from: number, e: React.PointerEvent) => {
    dragged.current = false
    if (e.button !== 0) return
    const startY = e.clientY
    let to = from
    const onMove = (ev: PointerEvent) => {
      if (!dragged.current && Math.abs(ev.clientY - startY) < 5) return
      dragged.current = true
      const all = [...(rows.current?.querySelectorAll('.piece-row') ?? [])].map(el => el.getBoundingClientRect())
      const under = all.findIndex(r => ev.clientY < r.top + r.height / 2)
      to = under < 0 ? all.length : under
      setDrag({ from, to })
    }
    const stop = (ev: Event) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      setDrag(null)
      if (dragged.current && ev.type === 'pointerup') move(from, to)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
  }
  if (!list) return error ? <div className="ol-empty">{error}</div> : null
  const up = list.filter(x => !x.folded)
  return (
    <div className="outline-panel">
      {list.length > 1 && (
        <div className="pieces-head">
          <span>{t('{n} on screen', { n: up.length })}</span>
          {up.length > 0 ? (
            <button type="button" className="link" onClick={() => change(up.map(x => x.id), 'fold')}>{t('Fold all')}</button>
          ) : (
            <button type="button" className="link" onClick={() => change(list.map(x => x.id), 'show')}>{t('Show all')}</button>
          )}
        </div>
      )}
      {error && <div className="ol-empty">{error}</div>}
      <div className={`ol-list${drag ? ' dragging' : ''}`} ref={rows}>
        {list.length === 0 && <div className="ol-empty">{t('Figures, tables, equations, page areas and cited papers you hold over this paper are listed here. A closed one stays in the list.')}</div>}
        {list.map((x, i) => {
          const seen = looks.get(lookKey(docId, x))
          const from = placeOf(x, seen)
          const act = x.folded ? t('Show it over the paper') : t('Fold it away')
          return (
            <div key={x.id} className={`piece-row${x.folded ? ' folded' : ''}${drag?.from === i ? ' moving' : ''}${drag?.to === i ? ' before' : ''}${drag && drag.to === list.length && i === list.length - 1 ? ' after' : ''}`}>
              <button
                type="button"
                className="piece-open"
                onPointerDown={e => startDrag(i, e)}
                onClick={() => !dragged.current && change([x.id], 'show')}
                onKeyDown={e => {
                  if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
                  e.preventDefault()
                  if (e.key === 'ArrowUp' ? i > 0 : i < list.length - 1) move(i, e.key === 'ArrowUp' ? i - 1 : i + 2)
                }}
                title={x.folded ? t('Show it over the paper') : t('Bring it to the front')}
              >
                <span className={`piece-thumb${seen?.picture ? ' drawn' : ''}`}>
                  {seen?.picture ? <img src={seen.picture} alt="" draggable={false} /> : <Glyph name={x.piece.ref ? 'file' : x.piece.block === undefined ? 'cutOut' : 'table'} size={16} />}
                </span>
                <span className="piece-words">
                  <span className="ol-label">{x.piece.label}</span>
                  {seen?.caption && <span className="piece-caption" dangerouslySetInnerHTML={{ __html: seen.caption }} />}
                </span>
              </button>
              <span className="piece-acts">
                <button type="button" className={`ico${x.folded ? '' : ' on'}`} aria-pressed={!x.folded} onClick={() => change([x.id], x.folded ? 'show' : 'fold')} title={act} aria-label={act}>
                  <Glyph name="eye" size={14} />
                </button>
                {from && (
                  <button type="button" className="ico" onClick={() => onGoTo(docId, from)} title={t('Go to its place in the paper')} aria-label={t('Go to its place in the paper')}>
                    <Glyph name="target" size={14} />
                  </button>
                )}
                <button type="button" className="ico" onClick={() => change([x.id], 'forget')} title={t('Remove from the list')} aria-label={t('Remove from the list')}>
                  <Glyph name="trash" size={14} />
                </button>
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
