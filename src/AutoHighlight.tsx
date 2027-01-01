// Auto Highlight where marks are made and kept: a button beside the pens, a card over it with what was marked, and its
// sentences among the reader's own marks in the sidebar. One switch turns it on everywhere.

import { namedIn, Shown } from './Shown'
import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { GUIDE_KINDS, guides, setGuideMarks, useGuideMarks } from './aids'
import type { Doc, Guide, Lang } from './api'
import { useBesidePop } from './besidePop'
import { useCardHeight } from './cardHeight'
import { GuidePanel, Note } from './GuidePanel'
import { Glyph } from './Glyph'
import { t, useT } from './i18n'
import { inline } from './render'

/** Whether the paper's key sentences are marked, and the one way to change that: the first time, the AI picks them. */
export function useAutoHighlight(doc: Doc, lang: Lang) {
  const { data, loaded, making, error } = guides.use(doc.id, lang)
  const marks = useGuideMarks()
  useEffect(() => {
    if (!loaded) void guides.load(doc.id, lang)
  }, [doc.id, lang, loaded])
  return {
    guide: data,
    making: !!making,
    error,
    on: marks && !!data,
    toggle: () => {
      if (data) return setGuideMarks(!marks)
      if (making) return
      setGuideMarks(true)
      void guides.make(doc.id, lang)
    },
  }
}

export function AutoHighlightButton({ doc, lang, onJump, onSide }: { doc: Doc; lang: Lang; onJump: (target: string) => void; onSide: () => void }) {
  useT()
  const { guide, making, on, toggle } = useAutoHighlight(doc, lang)
  // A card this big opens only when the pointer really stays.
  const { shown, hide, open, enter, leave, stay } = useBesidePop<'auto'>(212, 260)
  const { style, grip } = useCardHeight('readdikulus.autoHeight', guide ? 380 : null)
  const button = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button
        ref={button}
        type="button"
        className={`dock-btn dock-icon-btn auto-hl${on ? ' active' : ''}${making ? ' making' : ''}`}
        aria-pressed={on}
        aria-label="Auto Highlight"
        onPointerEnter={e => e.pointerType !== 'touch' && enter('auto', e.currentTarget)}
        onPointerLeave={leave}
        onClick={e => {
          // While the AI reads, a click shows how far it is.
          if (making || !guide) open('auto', e.currentTarget)
          toggle()
        }}
      >
        <Glyph name="autoMarker" size={19} />
      </button>
      {shown &&
        createPortal(
          <div className={`mark-colors auto-pop${shown.below ? ' below' : ''}`} style={{ left: shown.x, top: shown.y }} onPointerEnter={stay} onPointerLeave={leave}>
            <div className="auto-card" role="dialog" aria-label="Auto Highlight" style={style}>
              {guide && !shown.below && grip}
              <header className="asst-head">
                <span className="asst-title"><Glyph name="autoMarker" size={17} /> Auto Highlight</span>
                <span className="asst-gap" />
                <button
                  type="button"
                  className="asst-new ico"
                  onClick={() => {
                    hide()
                    onSide()
                  }}
                  title={t('Open among the annotations')}
                  aria-label={t('Open among the annotations')}
                >
                  <Glyph name="sidebarLeft" />
                </button>
              </header>
              <GuidePanel doc={doc} lang={lang} onJump={onJump} />
            </div>
          </div>,
          document.body
        )}
    </>
  )
}

export type AutoPoint = Guide['points'][number]

/** A key sentence among the reader's marks. It is the AI's, so it can be gone to or made one's own, and nothing else. */
export function AutoEntry({ doc, point, onJump, onKeep }: { doc: Doc; point: AutoPoint; onJump: (target: string) => void; onKeep: (point: AutoPoint) => void }) {
  return (
    <article className={`ann-card auto k-${point.kind}`} onClick={() => onJump(`sentence:${point.at.key}`)}>
      <div className="ann-card-head">
        <span className="ann-kind"><Glyph name="autoMarker" size={15} />{t(GUIDE_KINDS.find(k => k.id === point.kind)?.label ?? '')}</span>
        {point.evidence && (
          <button
            type="button"
            className="gd-evidence"
            onClick={e => {
              e.stopPropagation()
              onJump(`ref:${point.evidence}`)
            }}
            title={t('Go to {place}', { place: point.evidence })}
          >
            {point.evidence}
          </button>
        )}
        <div className="ann-card-tools">
          <button
            type="button"
            className="ann-card-icon-btn"
            onClick={e => {
              e.stopPropagation()
              onKeep(point)
            }}
            title={t('Keep as my highlight')}
            aria-label={t('Keep as my highlight')}
          >
            <Glyph name="plus" size={13} />
          </button>
        </div>
      </div>
      <blockquote className="ann-quote" dangerouslySetInnerHTML={{ __html: inline(point.at.text, doc.math) }} />
      <p className="ann-comment"><Note text={point.note} /></p>
      {point.evidence && <Shown doc={doc} labels={namedIn(point.evidence, 1)} onJump={onJump} />}
    </article>
  )
}
