// The marking tools: highlight and underline, and in the PDF view text box and area box too. A click takes a tool up with
// the colour it had last; pointing at it shows its colours, and choosing one takes it up in that colour.

import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useBesidePop } from './besidePop'
import { t, useT } from './i18n'
import { Glyph } from './Glyph'
import { BLACK, colorsFor, keepColor, keepPenRole, useLastColor, useLastRole, type MarkTool } from './markColors'
import { RolePicker } from './RolePicker'
import type { PdfTool } from './pdfBoxes'
import type { Role } from './roles'

const TOOLS: MarkTool[] = ['highlight', 'underline', 'text', 'image']
const DRAWN: Record<MarkTool, ReactNode> = {
  highlight: <path d="M9.9 1.6 13 4.7 7.6 10.100H4.500V7z" />,
  underline: <path d="M4.6 1.600v4.400a3.4 3.4 0 0 0 6.8 0V1.6" />,
  text: <><rect x="2.4" y="1.5" width="11.2" height="8.8" rx="1.6" /><path d="M5.7 4.700V4h4.600v.700M8 4v3.9" /></>,
  image: <path d="M2.6 3.800v-.900a1.4 1.4 0 0 1 1.4-1.400h1M11 1.500h1a1.4 1.4 0 0 1 1.4 1.400v.900M13.4 8v.900a1.4 1.4 0 0 1-1.4 1.400h-1M5 10.300H4a1.4 1.4 0 0 1-1.4-1.400V8M7.2 1.500h1.600M7.2 10.300h1.6" />,
}

export function MarkTools(p: { tools: MarkTool[]; tool: MarkTool | null; setTool: (kind: MarkTool | null) => void } | { tools?: undefined; tool: PdfTool | null; setTool: (kind: PdfTool | null) => void; /** Where cutting out goes, when not beside the marks. */ cutSlot?: HTMLElement | null }) {
  const { tools = TOOLS, tool } = p
  const setTool = p.setTool as (kind: MarkTool | null) => void
  /** On the pages of a PDF, where a part of them can be cut out too. */
  const cut = p.tools ? null : p.setTool
  const cutSlot = p.tools ? null : p.cutSlot
  useT()
  const { shown, hide, enter, leave, stay } = useBesidePop<MarkTool>(120)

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
      {tools.map(kind => (
        <ToolButton
          key={kind}
          kind={kind}
          on={tool === kind}
          name={names[kind]}
          onEnter={el => enter(kind, el)}
          onLeave={leave}
          onClick={() => {
            hide()
            setTool(tool === kind ? null : kind)
          }}
        />
      ))}
      {cutButton && (cutSlot ? createPortal(cutButton, cutSlot) : cutButton)}
      {shown &&
        createPortal(
          <div
            className={`mark-colors${shown.below ? ' below' : ''}`}
            style={{ left: shown.x, top: shown.y }}
            role="group"
            aria-label={names[shown.kind]}
            onPointerEnter={stay}
            onPointerLeave={leave}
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
              {(shown.kind === 'highlight' || shown.kind === 'underline') && (
                <PenRole
                  kind={shown.kind}
                  onPick={role => {
                    keepPenRole(shown.kind, role)
                    hide()
                    setTool(shown.kind)
                  }}
                />
              )}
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

const PenRole = ({ kind, onPick }: { kind: MarkTool; onPick: (role: Role | null) => void }) => <RolePicker role={useLastRole(kind)} onPick={onPick} />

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
