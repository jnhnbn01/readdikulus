// The marking tools: one button for highlighting and underlining, and in the PDF view a text box and an area box too. A click
// takes a tool up with the colour it had last; pointing at it shows its colours, and for words which of the two it is.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useBesidePop } from './besidePop'
import { ColorPicker } from './ColorPicker'
import { t, useT } from './i18n'
import { Glyph } from './Glyph'
import { BLACK, colorsFor, isPen, keepColor, keepPen, lastPen, useLastColor, useLastPen, type MarkTool, type Pen } from './markColors'
import type { PdfTool } from './pdfBoxes'

const PENS: Pen[] = ['highlight', 'underline']
/** What the buttons stand for: `pen` is either of the two that go over words. */
type Slot = 'pen' | 'text' | 'image'
const DRAWN: Record<MarkTool, ReactNode> = {
  highlight: <path d="M9.9 1.6 13 4.7 7.6 10.100H4.500V7z" />,
  underline: <path d="M4.6 1.600v4.400a3.4 3.4 0 0 0 6.8 0V1.6" />,
  text: <><rect x="2.4" y="1.5" width="11.2" height="8.8" rx="1.6" /><path d="M5.7 4.700V4h4.600v.700M8 4v3.9" /></>,
  image: <path d="M2.6 3.800v-.900a1.4 1.4 0 0 1 1.4-1.400h1M11 1.500h1a1.4 1.4 0 0 1 1.4 1.400v.900M13.4 8v.900a1.4 1.4 0 0 1-1.4 1.400h-1M5 10.300H4a1.4 1.4 0 0 1-1.4-1.400V8M7.2 1.500h1.600M7.2 10.300h1.6" />,
}

export function MarkTools(p: ({ tools: MarkTool[]; tool: MarkTool | null; setTool: (kind: MarkTool | null) => void } | { tools?: undefined; tool: PdfTool | null; setTool: (kind: PdfTool | null) => void; /** Where cutting out goes, when not beside the marks. */ cutSlot?: HTMLElement | null }) & { /** What stands next to the pen. */ beside?: ReactNode }) {
  const { tool } = p
  const slots: Slot[] = p.tools ? ['pen'] : ['pen', 'text', 'image']
  const setTool = p.setTool as (kind: MarkTool | null) => void
  /** On the pages of a PDF, where a part of them can be cut out too. */
  const cut = p.tools ? null : p.setTool
  const cutSlot = p.tools ? null : p.cutSlot
  useT()
  const { shown, hide, enter, leave, stay } = useBesidePop<Slot>(214)
  const pen = useLastPen()
  const kindOf = (slot: Slot): MarkTool => (slot === 'pen' ? pen : slot)
  /** Names are being written in the card, so it stays until they are done or something else is clicked. */
  const [naming, setNaming] = useState(false)
  const card = useRef<HTMLDivElement>(null)
  const opened = shown?.kind
  useEffect(() => setNaming(false), [opened])
  useEffect(() => {
    if (!naming) return
    const away = (e: PointerEvent) => e.target instanceof Node && !card.current?.contains(e.target) && hide()
    window.addEventListener('pointerdown', away, true)
    return () => window.removeEventListener('pointerdown', away, true)
  }, [naming, hide])

  const names: Record<MarkTool, string> = {
    highlight: t('Highlight'),
    underline: t('Underline'),
    text: t('Add a text box'),
    image: t('Add an area box'),
  }

  const cutButton = cut && (
    <button
      type="button"
      data-tool="cut"
      className={`dock-btn dock-icon-btn${tool === 'cut' ? ' active' : ''}`}
      aria-pressed={tool === 'cut'}
      title="Float View"
      aria-label={t('Hold a part of the page over the paper')}
      onClick={() => {
        hide()
        cut(tool === 'cut' ? null : 'cut')
      }}
    >
      <Glyph name="cutOut" size={16} />
    </button>
  )

  return (
    <span className="pdf-boxes" role="group" aria-label={t('Marks on the page')}>
      {slots.map(slot => {
        const kind = kindOf(slot)
        const on = slot === 'pen' ? isPen(tool) : tool === kind
        return [
          <ToolButton
            key={slot}
            kind={kind}
            on={on}
            name={names[kind]}
            onEnter={el => !naming && enter(slot, el)}
            onLeave={() => !naming && leave()}
            onClick={() => {
              hide()
              setTool(on ? null : slot === 'pen' ? lastPen() : kind)
            }}
          />,
          slot === 'pen' && p.beside,
        ]
      })}
      {cutButton && (cutSlot ? createPortal(cutButton, cutSlot) : cutButton)}
      {shown &&
        createPortal(
          <div
            ref={card}
            className={`mark-colors${shown.below ? ' below' : ''}`}
            style={{ left: shown.x, top: shown.y }}
            role="group"
            aria-label={names[kindOf(shown.kind)]}
            onPointerEnter={stay}
            onPointerLeave={() => !naming && leave()}
          >
            <div className={`mark-colors-card pen-card${naming ? ' editing' : ''}`}>
              {shown.kind === 'pen' && (
                <div className="pen-kinds" role="group" aria-label={t('Annotation style')}>
                  {PENS.map(k => (
                    <button
                      key={k}
                      type="button"
                      className={pen === k ? 'on' : ''}
                      aria-pressed={pen === k}
                      title={names[k]}
                      aria-label={names[k]}
                      onClick={() => {
                        keepPen(k)
                        // The one in hand changes with it.
                        if (isPen(tool)) setTool(k)
                      }}
                    >
                      <Glyph name={k === 'highlight' ? 'marker' : 'underline'} size={15} />
                    </button>
                  ))}
                </div>
              )}
              <Colors
                kind={kindOf(shown.kind)}
                onEditing={setNaming}
                onPick={hex => {
                  const kind = kindOf(shown.kind)
                  keepColor(kind, hex)
                  hide()
                  setTool(kind)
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

function Colors({ kind, onPick, onEditing }: { kind: MarkTool; onPick: (hex: string) => void; onEditing: (on: boolean) => void }) {
  const color = useLastColor(kind)
  return <ColorPicker colors={colorsFor(kind)} value={color} line={kind === 'underline'} onPick={onPick} onEditing={onEditing} />
}
