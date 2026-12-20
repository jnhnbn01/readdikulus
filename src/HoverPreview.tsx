import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { copyText } from './clipboard'
import { t, useT } from './i18n'
import type { ReferenceIndex } from './references'

type Shown =
  | { kind: 'ref'; num: number; text: string; rect: DOMRect }
  | { kind: 'block'; html: string; label: string; rect: DOMRect }

const OPEN_DELAY = 280
const CLOSE_DELAY = 180

function arxivIn(text: string): string | null {
  return /(?:arXiv[:\s]*|arxiv\.org\/(?:abs|pdf)\/)(\d{4}\.\d{4,5})(v\d+)?/i.exec(text)?.[1] ?? null
}

/**
 * Hovering a numbered citation shows the reference it points to; hovering "Figure 3", "Table 2",
 * "Eq. 4" or a section link shows that figure, table, equation or heading, without leaving the spot.
 */
export function HoverPreview({ root, refIndex }: { root: React.RefObject<HTMLDivElement | null>; refIndex: ReferenceIndex }) {
  useT()
  const [shown, setShown] = useState<Shown | null>(null)
  const [copied, setCopied] = useState(false)
  const openTimer = useRef(0)
  const closeTimer = useRef(0)
  const card = useRef<HTMLDivElement>(null)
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
          setCopied(false)
          setShown({ kind: 'ref', num, text: entry.body.replace(/\s+/g, ' ').trim(), rect })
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
  const W = shown.kind === 'ref' ? 380 : 460
  const left = Math.max(10, Math.min(window.innerWidth - W - 10, shown.rect.left + shown.rect.width / 2 - W / 2))
  const below = shown.rect.top < window.innerHeight * 0.45
  const style: React.CSSProperties = below
    ? { left, top: shown.rect.bottom + 8, width: W }
    : { left, bottom: window.innerHeight - shown.rect.top + 8, width: W }
  const arxiv = shown.kind === 'ref' ? arxivIn(shown.text) : null

  return createPortal(
    <div
      ref={card}
      className={`hover-preview ${shown.kind}`}
      style={style}
      role="tooltip"
      onPointerEnter={() => window.clearTimeout(closeTimer.current)}
      onPointerLeave={() => {
        closeTimer.current = window.setTimeout(() => setShown(null), CLOSE_DELAY)
      }}
    >
      {shown.kind === 'ref' ? (
        <>
          <div className="hp-head">
            <span className="hp-num">[{shown.num}]</span>
            <span className="hp-actions">
              {arxiv && (
                <a className="hp-btn" href={`https://arxiv.org/abs/${arxiv}`} target="_blank" rel="noreferrer">
                  arXiv {arxiv}
                </a>
              )}
              <button
                type="button"
                className="hp-btn"
                onClick={() =>
                  void copyText(shown.text).then(ok => {
                    if (ok) setCopied(true)
                  })
                }
              >
                {copied ? t('Copied') : t('Copy')}
              </button>
            </span>
          </div>
          <div className="hp-text">{shown.text}</div>
        </>
      ) : (
        <>
          <div className="hp-head">
            <span className="hp-num">{shown.label}</span>
            <span className="hp-hint">{t('Click to jump')}</span>
          </div>
          <div className="hp-block" dangerouslySetInnerHTML={{ __html: shown.html }} />
        </>
      )}
    </div>,
    document.body
  )
}
