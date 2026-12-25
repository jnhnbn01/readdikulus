import { Glyph } from './Glyph'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from './api'
import { copyText } from './clipboard'
import { t, useT } from './i18n'
import { openReference, useRefCard, useSavedIds } from './refCards'
import type { ReferenceIndex } from './references'

export type Preview =
  | { kind: 'ref'; num: number; text: string; rect: DOMRect }
  | { kind: 'block'; html: string; label: string; rect: DOMRect }
  /** A picture of the place in the PDF; `src` is null while it is drawn. */
  | { kind: 'crop'; src: string | null; label: string; rect: DOMRect }

export const OPEN_DELAY = 280
export const CLOSE_DELAY = 180

/** A bibliography entry as one line, without the "Cited by" links arXiv's HTML adds to it. */
export const refText = (body: string) => body.replace(/\s+/g, ' ').replace(/ Cited by: .*$/, '').trim()

function arxivIn(text: string): string | null {
  return /(?:arXiv[:\s]*|arxiv\.org\/(?:abs|pdf)\/)(\d{4}\.\d{4,5})(v\d+)?/i.exec(text)?.[1] ?? null
}

/**
 * Hovering a numbered citation shows the reference it points to; hovering "Figure 3", "Table 2",
 * "Eq. 4" or a section link shows that figure, table, equation or heading, without leaving the spot.
 */
export function HoverPreview({ root, refIndex }: { root: React.RefObject<HTMLDivElement | null>; refIndex: ReferenceIndex }) {
  useT()
  const [shown, setShown] = useState<Preview | null>(null)
  const openTimer = useRef(0)
  const closeTimer = useRef(0)
  const refIndexRef = useRef(refIndex)
  refIndexRef.current = refIndex

  useEffect(() => {
    const el = root.current
    if (!el) return
    const over = (e: PointerEvent) => {
      const link = (e.target as HTMLElement).closest<HTMLElement>('.cite-link[data-ref], .int-link[data-block]')
      if (!link || !el.contains(link)) return
      window.clearTimeout(closeTimer.current)
      window.clearTimeout(openTimer.current)
      openTimer.current = window.setTimeout(() => {
        const rect = link.getBoundingClientRect()
        if (link.dataset.ref) {
          const num = Number(link.dataset.ref)
          const entry = refIndexRef.current.byNum.get(num)
          if (!entry) return
          setShown({ kind: 'ref', num, text: refText(entry.body), rect })
          return
        }
        const target = el.querySelector<HTMLElement>(`[data-block-index="${CSS.escape(link.dataset.block ?? '')}"]`)
        if (!target) return
        const clone = target.cloneNode(true) as HTMLElement
        // The preview is a picture of the target, not a second working copy of it.
        clone.querySelectorAll('button, .block-copy, input, textarea, [data-ann-id]').forEach(n => {
          if (n instanceof HTMLElement && n.matches('[data-ann-id]')) n.removeAttribute('data-ann-id')
          else n.remove()
        })
        clone.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'))
        clone.removeAttribute('data-block-index')
        setShown({ kind: 'block', html: clone.outerHTML, label: link.textContent ?? '', rect })
      }, OPEN_DELAY)
    }
    const out = (e: PointerEvent) => {
      const link = (e.target as HTMLElement).closest('.cite-link[data-ref], .int-link[data-block]')
      if (!link) return
      window.clearTimeout(openTimer.current)
      closeTimer.current = window.setTimeout(() => setShown(null), CLOSE_DELAY)
    }
    const hide = () => {
      window.clearTimeout(openTimer.current)
      setShown(null)
    }
    el.addEventListener('pointerover', over)
    el.addEventListener('pointerout', out)
    const main = el.closest('.split-scroll-pane, .main')
    main?.addEventListener('scroll', hide, { passive: true })
    window.addEventListener('blur', hide)
    return () => {
      window.clearTimeout(openTimer.current)
      window.clearTimeout(closeTimer.current)
      el.removeEventListener('pointerover', over)
      el.removeEventListener('pointerout', out)
      main?.removeEventListener('scroll', hide)
      window.removeEventListener('blur', hide)
    }
  }, [root])

  if (!shown) return null
  return (
    <PreviewCard
      shown={shown}
      onEnter={() => window.clearTimeout(closeTimer.current)}
      onLeave={() => {
        closeTimer.current = window.setTimeout(() => setShown(null), CLOSE_DELAY)
      }}
    />
  )
}

/** The card itself, above or below what is hovered. */
export function PreviewCard({ shown, onEnter, onLeave }: { shown: Preview; onEnter: () => void; onLeave: () => void }) {
  useT()
  const [copiedText, setCopiedText] = useState<string | null>(null)
  const copied = shown.kind === 'ref' && copiedText === shown.text
  const W = shown.kind === 'ref' ? 380 : 460
  const left = Math.max(10, Math.min(window.innerWidth - W - 10, shown.rect.left + shown.rect.width / 2 - W / 2))
  const below = shown.rect.top < window.innerHeight * 0.45
  const style: React.CSSProperties = below
    ? { left, top: shown.rect.bottom + 8, width: W }
    : { left, bottom: window.innerHeight - shown.rect.top + 8, width: W }
  const card = useRefCard(shown.kind === 'ref' ? shown.text : null)
  const saved = useSavedIds()
  const arxiv = card?.arxivId ?? (shown.kind === 'ref' ? arxivIn(shown.text) : null)
  const where = [card?.venue, card?.year, card && card.citedBy > 0 ? t('Cited by {n}', { n: card.citedBy.toLocaleString() }) : ''].filter(Boolean).join(' · ')

  return createPortal(
    <div
      className={`hover-preview ${shown.kind}`}
      style={style}
      role="tooltip"
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
    >
      {shown.kind === 'ref' ? (
        <>
          <div className="hp-head">
            <span className="hp-num">[{shown.num}]</span>
            <span className="hp-actions">
              {card && (card.arxivId || card.url) && (
                <button
                  type="button"
                  className="hp-btn primary"
                  onClick={() => (card.arxivId ? openReference(card) : void api.openExternalUrl(card.url!).catch(() => {}))}
                >
                  {card.arxivId ? t('Open in a new tab') : t('Open the website')}
                </button>
              )}
              {arxiv && (
                <button type="button" className="hp-btn" onClick={() => void api.openExternalUrl(`https://arxiv.org/abs/${arxiv}`).catch(() => {})}>
                  arXiv {arxiv}
                </button>
              )}
              <button
                type="button"
                className="hp-btn ico"
                onClick={() =>
                  void copyText(shown.text).then(ok => {
                    if (ok) setCopiedText(shown.text)
                  })
                } title={copied ? t('Copied') : t('Copy')} aria-label={copied ? t('Copied') : t('Copy')}><Glyph name={copied ? 'check' : 'copy'} /></button>
            </span>
          </div>
          {card ? (
            <div className="hp-card">
              <h4>{card.title}</h4>
              {card.authors.length > 0 && <p>{card.authors.length > 4 ? t('{names} and {n} more', { names: card.authors.slice(0, 3).join(', '), n: card.authors.length - 3 }) : card.authors.join(', ')}</p>}
              <p className="hp-where">
                {where}
                {card.arxivId && saved.has(card.arxivId) && <span className="hp-saved">{t('In library')}</span>}
              </p>
              {card.summary && <div className="hp-abstract">{card.summary}</div>}
            </div>
          ) : (
            <div className="hp-text">{shown.text}</div>
          )}
          {card === undefined && <span className="hp-loading" aria-hidden="true" />}
        </>
      ) : (
        <>
          <div className="hp-head">
            <span className="hp-num">{shown.label}</span>
            <span className="hp-hint">{t('Click to jump')}</span>
          </div>
          {shown.kind === 'block' ? (
            <div className="hp-block" dangerouslySetInnerHTML={{ __html: shown.html }} />
          ) : (
            <div className="hp-crop">{shown.src ? <img src={shown.src} alt="" /> : <span className="working-spin" aria-hidden="true" />}</div>
          )}
        </>
      )}
    </div>,
    document.body
  )
}
