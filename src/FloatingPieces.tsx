import { useEffect, useRef } from 'react'
import { floatPieces, useFloatPieces, within, type FloatPiece } from './floatPieces'
import { Glyph } from './Glyph'
import { t, useT } from './i18n'

/** The pieces of the papers on screen, over everything else in the window. `open`: the papers that have a tab. */
export function FloatingPieces({ shown, open, main, onGoTo }: { shown: string[]; open: string[]; /** The paper whose places can be gone to. */ main: string | null; onGoTo: (from: string) => void }) {
  useT()
  const all = useFloatPieces()
  const tabs = open.join('\n')
  useEffect(() => floatPieces.keep(new Set(tabs.split('\n'))), [tabs])
  return (
    <>
      {all
        .filter(p => shown.includes(p.docId))
        .map(p => (
          <Piece key={p.id} piece={p} onGoTo={p.docId === main ? onGoTo : undefined} />
        ))}
    </>
  )
}

function Piece({ piece, onGoTo }: { piece: FloatPiece; onGoTo?: (from: string) => void }) {
  const box = useRef<HTMLDivElement>(null)
  /** Follows the pointer: `move` gets how far it has gone. */
  const drag = (e: React.PointerEvent, move: (dx: number, dy: number) => void) => {
    if (e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    const onMove = (m: PointerEvent) => move(m.clientX - e.clientX, m.clientY - e.clientY)
    const onUp = () => {
      el.removeEventListener('pointermove', onMove)
      el.removeEventListener('pointerup', onUp)
      el.removeEventListener('pointercancel', onUp)
    }
    el.addEventListener('pointermove', onMove)
    el.addEventListener('pointerup', onUp)
    el.addEventListener('pointercancel', onUp)
  }
  // A smaller window must not leave it out of reach.
  useEffect(() => {
    const onResize = () => floatPieces.change(piece.id, within(piece.x, piece.y, piece.width))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [piece])
  const { from } = piece
  return (
    <div
      ref={box}
      className="float-piece"
      style={{ left: piece.x, top: piece.y, width: piece.width }}
      role="dialog"
      aria-label={piece.label}
      tabIndex={-1}
      onPointerDown={() => floatPieces.raise(piece.id)}
      onKeyDown={e => {
        if (e.key !== 'Escape') return
        e.stopPropagation()
        floatPieces.close(piece.id)
      }}
    >
      <div
        className="float-head"
        onPointerDown={e => {
          if ((e.target as Element).closest('button')) return
          drag(e, (dx, dy) => floatPieces.change(piece.id, within(piece.x + dx, piece.y + dy, piece.width)))
        }}
      >
        <span className="float-name">{piece.label}</span>
        {from && onGoTo && (
          <button type="button" className="ico" onClick={() => onGoTo(from)} title={t('Go to its place in the paper')} aria-label={t('Go to its place in the paper')}>
            <Glyph name="target" size={14} />
          </button>
        )}
        <button type="button" className="ico" onClick={() => floatPieces.close(piece.id)} title={t('Close')} aria-label={t('Close')}>
          <Glyph name="close" size={13} />
        </button>
      </div>
      <div className={`float-body${piece.paper ? ' paper' : ''}`}>
        {piece.html !== undefined ? (
          <div className="float-html" dangerouslySetInnerHTML={{ __html: piece.html }} />
        ) : (
          piece.pictures.map((src, i) => <img key={i} src={src} alt={piece.label} draggable={false} />)
        )}
      </div>
      <span
        className="float-grip"
        aria-hidden="true"
        onPointerDown={e => {
          const width = box.current?.offsetWidth ?? piece.width
          drag(e, dx => floatPieces.change(piece.id, { width: Math.round(Math.min(Math.max(width + dx, 180), window.innerWidth - 24)) }))
        }}
      />
    </div>
  )
}
