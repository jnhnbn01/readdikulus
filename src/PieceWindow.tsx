import { getCurrentWindow } from '@tauri-apps/api/window'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api, errorText, type Lang } from './api'
import type { PIECE_WINDOW } from './appWindow'
import { BAR } from './floatPieces'
import { Glyph } from './Glyph'
import { t, useT } from './i18n'
import { SplitPaneIcon } from './AppIcons'
import { useOwnWindow } from './ownWindow'
import { useRefCard } from './refCards'
import { RefCardBody } from './RefCardBody'
import { fitting } from './pictures'

const close = () => void getCurrentWindow().close().catch(() => {})
type Opened = NonNullable<typeof PIECE_WINDOW>
type Content = Awaited<ReturnType<typeof api.pieceContent>>
type Render = typeof import('./render')

// What draws PDFs and what writes formulas: a window needs one or the other.
const LiveArea = lazy(() => import('./LiveArea').then(m => ({ default: m.LiveArea })))

/** A table's row, with the pictures its cells may have. */
function Row({ cells, math, inline }: { cells: string[]; math: string[]; inline: Render['inline'] }) {
  return (
    <tr>
      {cells.map((cell, i) => (
        <td key={i}>
          {[...cell.matchAll(/⟦(IMG|ICON):([^⟧]*)⟧/g)].map((m, j) => (
            <img key={j} className={m[1] === 'ICON' ? 'table-cell-icon' : undefined} src={m[2]!.trim()} alt="" />
          ))}
          <span dangerouslySetInnerHTML={{ __html: inline(cell.replace(/⟦(IMG|ICON):[^⟧]*⟧/g, '').trim(), math) }} />
        </td>
      ))}
    </tr>
  )
}

/** The figure, table or equation, as the paper has it now. */
function Shown({ content: { block, picture }, label, math, render }: { content: Content; label: string; math: string[]; render: Render }) {
  const pictures = picture ? [picture] : block?.kind === 'figure' ? block.images : block?.kind === 'equation' && block.image ? [block.image] : []
  if (pictures.length) return pictures.map((src, i) => <img key={i} src={fitting(src)} alt={label} draggable={false} />)
  if (block?.kind === 'equation') return <div className="float-block" dangerouslySetInnerHTML={{ __html: block.tex.map(x => render.tex(x, true)).join('') }} />
  if (block?.kind === 'table')
    return (
      <div className="float-block table-wrap">
        <table>
          <tbody>
            {block.rows.map((cells, i) => (
              <Row key={i} cells={cells} math={math} inline={render.inline} />
            ))}
          </tbody>
        </table>
      </div>
    )
  return <p className="float-block">{t('That picture could not be read')}</p>
}

/** A piece of a paper in a window of its own, over the paper until it is let go. */
export function PieceWindow({ opened: { piece, onTop: wasOnTop, again } }: { opened: Opened }) {
  useT()
  const [onTop, setOnTop] = useState(wasOnTop)
  const [content, setContent] = useState<(Content & { render: Render }) | null>(null)
  const [error, setError] = useState<string | null>(null)
  const body = useRef<HTMLDivElement>(null)
  const caption = useRef<HTMLDivElement>(null)
  const { docId, label, block, spot, ref } = piece
  const live = block === undefined && !ref
  const card = useRefCard(ref?.text ?? null)
  useOwnWindow(close)

  const ready = useCallback((height: number) => void api.pieceReady(again ? null : Math.ceil(height) + BAR).catch(() => {}), [again])
  useEffect(() => {
    if (block === undefined) return
    void (async () => {
      const lang = (localStorage.getItem('openpaper.lang') ?? 'ko') as Lang
      const [found, render] = await Promise.all([api.pieceContent(docId, label, block, spot ?? null, lang), import('./render')])
      if (spot && !found.picture) {
        // A page that is shown turned: pdf.js draws it.
        const [{ acquirePdf }, { cropPage }] = await Promise.all([import('./pdfOpen'), import('./pdfCrop')])
        const file = acquirePdf(docId, false)
        try {
          found.picture = (await cropPage((await file.opened).pdf, spot.pageIndex, spot.rect, 3)).toDataURL('image/png')
        } finally {
          file.release()
        }
      }
      setContent({ ...found, render })
    })().catch(e => setError(errorText(e)))
  }, [docId, label, block, spot])

  // The window takes the height of what it shows, once.
  const told = useRef(false)
  useLayoutEffect(() => {
    const el = body.current
    if (live || told.current || !el || (ref ? card === undefined : !content && !error)) return
    told.current = true
    void Promise.all([...el.querySelectorAll('img')].map(i => i.decode().catch(() => {}))).then(() => {
      const last = el.lastElementChild
      const tall = last ? last.getBoundingClientRect().bottom - el.getBoundingClientRect().top + el.scrollTop : 90
      ready(tall + (caption.current?.scrollHeight ?? 0) + 1)
    })
  }, [live, content, error, ready, ref, card])

  const pin = () => {
    const next = !onTop
    void api.pieceOnTop(next).then(() => setOnTop(next)).catch(() => {})
  }
  const from = ref ? (ref.num === null ? null : `ref:${ref.num}`) : live ? (spot ? `area:${spot.pageIndex}:${spot.rect.join(',')}` : null) : `block:${content?.index ?? block}`
  /** Beside the place that is read: in Split View for another paper, in Anchor View for this one. */
  const beside = ref ? `cite:beside:${ref.text}` : from && `beside:${from}`
  const besideName = ref ? t('Split View: read it beside this paper') : t('Anchor View: read there, beside this place')
  const math = useMemo(() => Object.assign([] as string[], content?.math), [content])
  const shown = content?.block
  const words = shown?.kind === 'figure' || shown?.kind === 'table' ? [shown.caption?.sentences.join(' ') ?? '', content!.translated.join(' ')].filter(s => s.trim()) : []
  return (
    <div className="piece-window">
      <div className="float-head" data-tauri-drag-region>
        <span className="float-name" data-tauri-drag-region>{label}</span>
        {beside && (
          <button type="button" className="ico" onClick={() => void api.pieceGoTo(beside).catch(() => {})} title={besideName} aria-label={besideName}>
            {ref ? <SplitPaneIcon /> : <Glyph name="anchorView" size={14} />}
          </button>
        )}
        {ref && card && (
          <button type="button" className="ico" onClick={() => void api.pieceGoTo(`cite:tab:${ref.text}`).catch(() => {})} title={t('Open in a new tab')} aria-label={t('Open in a new tab')}>
            <Glyph name="open" size={14} />
          </button>
        )}
        {from && (
          <button type="button" className="ico" onClick={() => void api.pieceGoTo(from).catch(() => {})} title={t('Go to its place in the paper')} aria-label={t('Go to its place in the paper')}>
            <Glyph name="target" size={14} />
          </button>
        )}
        <button type="button" className={`ico${onTop ? ' on' : ''}`} aria-pressed={onTop} onClick={pin} title={t('Keep on top')} aria-label={t('Keep on top')}>
          <Glyph name="pin" size={14} />
        </button>
      </div>
      <div ref={body} className={`float-body${spot || shown?.kind === 'figure' ? ' paper' : ''}`}>
        {ref ? (
          <RefCardBody card={card} text={ref.text} />
        ) : live ? (
          <Suspense>{spot && <LiveArea docId={docId} spot={spot} onSize={ready} />}</Suspense>
        ) : error ? <p className="float-block">{error}</p> : content && <Shown content={content} label={label} math={math} render={content.render} />}
      </div>
      {words.length > 0 && (
        <div ref={caption} className="float-caption">
          {words.map((s, i) => (
            <p key={i} dangerouslySetInnerHTML={{ __html: content!.render.inline(s, math) }} />
          ))}
        </div>
      )}
    </div>
  )
}
