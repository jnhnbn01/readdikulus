import { getCurrentWindow } from '@tauri-apps/api/window'
import { useState } from 'react'
import { api } from './api'
import type { Piece } from './appWindow'
import { Glyph } from './Glyph'
import { t, useT } from './i18n'
import { useOwnWindow } from './ownWindow'

const close = () => void getCurrentWindow().close().catch(() => {})

/** A piece of a paper in a window of its own, over the paper until it is let go. */
export function PieceWindow({ piece }: { piece: Piece }) {
  useT()
  const [onTop, setOnTop] = useState(true)
  const { from } = piece
  useOwnWindow(close)
  const pin = () => {
    const next = !onTop
    void getCurrentWindow().setAlwaysOnTop(next).then(() => setOnTop(next)).catch(() => {})
  }
  return (
    <div className="piece-window">
      <div className="float-head" data-tauri-drag-region>
        <span className="float-name" data-tauri-drag-region>{piece.label}</span>
        {from && (
          <button type="button" className="ico" onClick={() => void api.pieceGoTo(from).catch(() => {})} title={t('Go to its place in the paper')} aria-label={t('Go to its place in the paper')}>
            <Glyph name="target" size={14} />
          </button>
        )}
        <button type="button" className={`ico${onTop ? ' on' : ''}`} aria-pressed={onTop} onClick={pin} title={t('Keep on top')} aria-label={t('Keep on top')}>
          <Glyph name="pin" size={14} />
        </button>
      </div>
      <div className={`float-body${piece.paper ? ' paper' : ''}`}>
        {piece.html !== undefined ? (
          <div className="float-html" dangerouslySetInnerHTML={{ __html: piece.html }} />
        ) : (
          piece.pictures.map((src, i) => <img key={i} src={src} alt={piece.label} draggable={false} />)
        )}
      </div>
    </div>
  )
}
