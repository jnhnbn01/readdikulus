import { Glyph } from './Glyph'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from './api'
import { copyText } from './clipboard'
import { t, useT } from './i18n'
import { openReference, useRefCard, useZoteroIds } from './refCards'
import type { ReferenceIndex } from './references'

export type Preview =
  | { kind: 'ref'; num: number; text: string; rect: DOMRect }
  | { kind: 'block'; html: string; label: string; rect: DOMRect }
  /** A picture of the place in the PDF; `src` is null while it is drawn. */
  | { kind: 'crop'; src: string | null; label: string; rect: DOMRect }

const OPEN_DELAY = 280
/** Long enough to cross from the link to the card without hurrying. */
const CLOSE_DELAY = 320

/**
 * When the preview of a link opens and closes. While its card is held (the pointer is in it, or text is selected
 * in it) leaving the link doesn't close it, and passing other links doesn't replace it. `K` tells links apart.
 */
export function usePreviewTimers<K>(hide: () => void) {
  const hideRef = useRef(hide)
  hideRef.current = hide
  const [timers] = useState(() => {
    let pending: K | null = null
    let shown: K | null = null
    let opening = 0
    let closing = 0
    let held = false
    const stay = () => {
      window.clearTimeout(closing)
      closing = 0
    }
    const forget = () => {
      window.clearTimeout(opening)
      pending = null
    }
    const close = () => {
      forget()
      stay()
      shown = null
      hideRef.current()
    }
    /** The pointer is on `link`: `show` runs unless it moves on at once. */
    const open = (link: K, show: () => void) => {
      if (held || pending === link) return
      stay()
      forget()
      if (shown === link) return
      pending = link
      opening = window.setTimeout(() => {
        pending = null
        shown = link
        show()
      }, OPEN_DELAY)
    }
    /** The pointer is on no link. */
    const leave = () => {
      if (held) return
      forget()
      if (shown !== null && !closing) closing = window.setTimeout(close, CLOSE_DELAY)
    }
    const hold = (on: boolean) => {
      held = on
      if (!on) return leave()
      forget()
      stay()
    }
    const stop = () => {
      forget()
      stay()
    }
    return { open, leave, close, hold, stop, isShown: (link: K) => shown === link }
  })
  useEffect(() => timers.stop, [timers])
  return timers
}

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
  const { open, leave, close, hold } = usePreviewTimers<HTMLElement>(() => setShown(null))
  const refIndexRef = useRef(refIndex)
  refIndexRef.current = refIndex

  useEffect(() => {
    const el = root.current
    if (!el) return
    const over = (e: PointerEvent) => {
      const link = (e.target as HTMLElement).closest<HTMLElement>('.cite-link[data-ref], .int-link[data-block]')
      if (!link || !el.contains(link)) return
      open(link, () => {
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
      })
    }
    const out = (e: PointerEvent) => {
      if ((e.target as HTMLElement).closest('.cite-link[data-ref], .int-link[data-block]')) leave()
    }
    el.addEventListener('pointerover', over)
    el.addEventListener('pointerout', out)
    const main = el.closest('.split-scroll-pane, .main')
    main?.addEventListener('scroll', close, { passive: true })
    window.addEventListener('blur', close)
    return () => {
      el.removeEventListener('pointerover', over)
      el.removeEventListener('pointerout', out)
      main?.removeEventListener('scroll', close)
      window.removeEventListener('blur', close)
    }
  }, [root, open, leave, close])

  if (!shown) return null
  return <PreviewCard shown={shown} onHold={hold} onClose={close} />
}

/**
 * Tells `onHold` whether the pointer is in the card, or text is being or has been selected there.
 * A press outside the card, or Escape, closes it whatever is selected.
 */
function useHeld(card: React.RefObject<HTMLDivElement | null>, onHold: (on: boolean) => void, onClose: () => void) {
  useEffect(() => {
    let inside = false
    let dragging = false
    let held = false
    const tell = () => {
      const s = window.getSelection()
      const selected = !!s && !s.isCollapsed && !!card.current?.contains(s.anchorNode)
      const on = inside || dragging || selected
      if (on !== held) onHold((held = on))
    }
    const el = card.current
    const enter = () => {
      inside = true
      tell()
    }
    const leave = () => {
      inside = false
      tell()
    }
    const down = (e: PointerEvent) => {
      dragging = !!el?.contains(e.target as Node)
      if (!dragging) onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    const up = () => {
      dragging = false
      tell()
    }
    el?.addEventListener('pointerenter', enter)
    el?.addEventListener('pointerleave', leave)
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', up, true)
    document.addEventListener('selectionchange', tell)
    window.addEventListener('keydown', key, true)
    return () => {
      el?.removeEventListener('pointerenter', enter)
      el?.removeEventListener('pointerleave', leave)
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', up, true)
      document.removeEventListener('selectionchange', tell)
      window.removeEventListener('keydown', key, true)
      // Closed while held, such as by scrolling the paper.
      if (held) onHold(false)
    }
  }, [card, onHold, onClose])
}

/** The card itself, above or below what is hovered. */
export function PreviewCard({ shown, onHold, onClose }: { shown: Preview; onHold: (on: boolean) => void; onClose: () => void }) {
  useT()
  const box = useRef<HTMLDivElement>(null)
  useHeld(box, onHold, onClose)
  const [copiedText, setCopiedText] = useState<string | null>(null)
  const copied = shown.kind === 'ref' && copiedText === shown.text
  const W = shown.kind === 'ref' ? 380 : 460
  const left = Math.max(10, Math.min(window.innerWidth - W - 10, shown.rect.left + shown.rect.width / 2 - W / 2))
  const below = shown.rect.top < window.innerHeight * 0.45
  // Never past the window's edge, where its buttons would be out of reach.
  const room = (below ? window.innerHeight - shown.rect.bottom : shown.rect.top) - 16
  const style: React.CSSProperties = {
    left,
    width: W,
    maxHeight: `min(420px, 55vh, ${Math.max(120, room)}px)`,
    ...(below ? { top: shown.rect.bottom + 8 } : { bottom: window.innerHeight - shown.rect.top + 8 }),
  }
  const card = useRefCard(shown.kind === 'ref' ? shown.text : null)
  const inZotero = useZoteroIds()
  const arxiv = card?.arxivId ?? (shown.kind === 'ref' ? arxivIn(shown.text) : null)
  const where = [card?.venue, card?.year, card && card.citedBy > 0 ? t('Cited by {n}', { n: card.citedBy.toLocaleString() }) : ''].filter(Boolean).join(' · ')

  return createPortal(
    <div ref={box} className={`hover-preview ${shown.kind}`} style={style} role="tooltip">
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
                {card.arxivId && inZotero.has(card.arxivId) && <span className="hp-saved">{t('In Zotero')}</span>}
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
