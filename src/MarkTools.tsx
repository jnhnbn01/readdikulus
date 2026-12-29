// The marking tools: highlight and underline, and in the PDF view text box and area box too. A click takes a tool up with
// the colour it had last; pointing at it shows its colours, and choosing one takes it up in that colour.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { t, useT } from './i18n'
import { Glyph } from './Glyph'
import { BLACK, colorsFor, keepColor, useLastColor, type MarkTool } from './markColors'
import type { PdfTool } from './pdfBoxes'

const TOOLS: MarkTool[] = ['highlight', 'underline', 'text', 'image']
const DRAWN: Record<MarkTool, ReactNode> = {
  highlight: <path d="M9.9 1.6 13 4.7 7.6 10.100H4.500V7z" />,
  underline: <path d="M4.6 1.600v4.400a3.4 3.4 0 0 0 6.8 0V1.6" />,
  text: <><rect x="2.4" y="1.5" width="11.2" height="8.8" rx="1.6" /><path d="M5.7 4.700V4h4.600v.700M8 4v3.9" /></>,
  image: <path d="M2.6 3.800v-.900a1.4 1.4 0 0 1 1.4-1.400h1M11 1.500h1a1.4 1.4 0 0 1 1.4 1.400v.900M13.4 8v.900a1.4 1.4 0 0 1-1.4 1.400h-1M5 10.300H4a1.4 1.4 0 0 1-1.4-1.400V8M7.2 1.500h1.600M7.2 10.300h1.6" />,
}
/** Resting on a tool this long shows its colours, so that passing over one on the way to them changes nothing. */
const OPEN = 110
const CLOSE = 180

type Shown = { kind: MarkTool; el: HTMLElement; x: number; y: number; below: boolean }

function beside(kind: MarkTool, el: HTMLElement): Shown {
  const r = el.getBoundingClientRect()
  // In split view the tools are at the top, with no room above.
  const below = r.top < 100
  return { kind, el, x: Math.min(Math.max(r.left + r.width / 2, 120), window.innerWidth - 120), y: below ? r.bottom : r.top, below }
}

export function MarkTools(p: { tools: MarkTool[]; tool: MarkTool | null; setTool: (kind: MarkTool | null) => void } | { tools?: undefined; tool: PdfTool | null; setTool: (kind: PdfTool | null) => void }) {
  const { tools = TOOLS, tool } = p
  const setTool = p.setTool as (kind: MarkTool | null) => void
  /** On the pages of a PDF, where a part of them can be cut out too. */
  const cut = p.tools ? null : p.setTool
  useT()
  const [shown, setShown] = useState<Shown | null>(null)
  const timer = useRef(0)
  const after = useCallback((ms: number, next: () => void) => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(next, ms)
  }, [])
  const hide = useCallback(() => {
    window.clearTimeout(timer.current)
    setShown(null)
  }, [])
  useEffect(() => {
    // A bar with too little room scrolls under the pointer.
    const follow = (e: Event) => setShown(s => (s && e.target instanceof Node && e.target.contains(s.el) ? beside(s.kind, s.el) : s))
    document.addEventListener('scroll', follow, true)
    window.addEventListener('blur', hide)
    window.addEventListener('resize', hide)
    return () => {
      window.clearTimeout(timer.current)
      document.removeEventListener('scroll', follow, true)
      window.removeEventListener('blur', hide)
      window.removeEventListener('resize', hide)
    }
  }, [hide])

  const names: Record<MarkTool, string> = {
    highlight: t('Highlight'),
    underline: t('Underline'),
    text: t('Add a text box'),
    image: t('Add an area box'),
  }
  const show = (kind: MarkTool, el: HTMLElement) =>
    after(OPEN, () => {
      if (el.isConnected) setShown(beside(kind, el))
    })

  return (
    <span className="pdf-boxes" role="group" aria-label={t('Marks on the page')}>
      {tools.map(kind => (
        <ToolButton
          key={kind}
          kind={kind}
          on={tool === kind}
          name={names[kind]}
          onEnter={el => show(kind, el)}
          onLeave={() => after(CLOSE, () => setShown(null))}
          onClick={() => {
            hide()
            setTool(tool === kind ? null : kind)
          }}
        />
      ))}
      {cut && (
        <button
          type="button"
          data-tool="cut"
          className={`dock-btn dock-icon-btn${tool === 'cut' ? ' active' : ''}`}
          aria-pressed={tool === 'cut'}
          title={t('Hold a part of the page over the paper')}
          aria-label={t('Hold a part of the page over the paper')}
          onClick={() => {
            hide()
            cut(tool === 'cut' ? null : 'cut')
          }}
        >
          <Glyph name="cutOut" size={16} />
        </button>
      )}
      {shown &&
        createPortal(
          <div
            className={`mark-colors${shown.below ? ' below' : ''}`}
            style={{ left: shown.x, top: shown.y }}
            role="group"
            aria-label={names[shown.kind]}
            onPointerEnter={() => window.clearTimeout(timer.current)}
            onPointerLeave={() => after(CLOSE, () => setShown(null))}
          >
            <div className="mark-colors-card">
              <Swatches
                kind={shown.kind}
                onPick={hex => {
                  keepColor(shown.kind, hex)
                  hide()
                  setTool(shown.kind)
                }}
              />
            </div>
          </div>,
          document.body
        )}
    </span>
  )
}

function ToolButton({ kind, on, name, onEnter, onLeave, onClick }: { kind: MarkTool; on: boolean; name: string; onEnter: (el: HTMLElement) => void; onLeave: () => void; onClick: () => void }) {
  const color = useLastColor(kind)
  return (
    <button
      type="button"
      data-tool={kind}
      className={`dock-btn dock-icon-btn${on ? ' active' : ''}`}
      aria-pressed={on}
      aria-label={name}
      onPointerEnter={e => e.pointerType !== 'touch' && onEnter(e.currentTarget)}
      onPointerLeave={onLeave}
      onClick={onClick}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {DRAWN[kind]}
        <rect x="2.4" y="12.6" width="11.2" height="2.6" rx="1.3" stroke="none" fill={color === BLACK ? 'currentColor' : color} />
      </svg>
    </button>
  )
}

function Swatches({ kind, onPick }: { kind: MarkTool; onPick: (hex: string) => void }) {
  const color = useLastColor(kind)
  return (
    <div className="mark-colors-row">
      {colorsFor(kind).map(c => (
        <button key={c.hex} type="button" className={`ann-swatch${color === c.hex ? ' on' : ''}`} style={{ background: c.hex }} aria-label={t(c.name)} aria-pressed={color === c.hex} onClick={() => onPick(c.hex)} />
      ))}
    </div>
  )
}
