import { Glyph } from './Glyph'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { type Doc, api } from './api'
import { copyText } from './clipboard'
import { openPiece, stillOf } from './floatPieces'
import { t, useT } from './i18n'
import type { Piece } from './appWindow'
import { SplitPaneIcon } from './AppIcons'
import { holdBlock } from './BlockCopy'
import { pdfPictures } from './pdfLink'
import { openReference, plainTitle, useLibraryPapers, useRefCard } from './refCards'
import { RefCardBody } from './RefCardBody'
import type { ReferenceIndex } from './references'
import { fitting } from './pictures'

/** `piece`: what Float View would hold. `jump`: the place, for showing it beside the one that is read. */
export type Preview = { rect: DOMRect; piece?: Piece; jump?: string } & (
  | { kind: 'ref'; /** Null when the text's bibliography doesn't have it. */ num: number | null; text: string }
  | { kind: 'block'; html: string; label: string }
  /** A picture of the place in the PDF; `src` is null while it is drawn. */
  | { kind: 'crop'; src: string | null; label: string }
)

/** A cited paper, for Float View. */
export const refPiece = (docId: string, num: number | null, text: string): Piece => ({ docId, label: num === null ? t('Reference') : `[${num}]`, ref: { num, text } })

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
const LINKS = '.cite-link[data-ref], .int-link[data-block], .int-link[data-anchor]'

/** What a link in the text leads to: an entry of the bibliography, or a block. The web version's links name an anchor. */
export function linkedTo(link: HTMLElement, doc: Doc): { ref?: number; block?: number } {
  const { ref, block, anchor } = link.dataset
  if (ref) return { ref: Number(ref) }
  if (block) return { block: Number(block) }
  if (!anchor) return {}
  if (anchor.startsWith('ref-')) return { ref: Number(anchor.slice(4)) }
  return { block: doc.anchors?.[anchor] }
}

export function HoverPreview({ root, refIndex, doc }: { root: React.RefObject<HTMLDivElement | null>; refIndex: ReferenceIndex; doc: Doc }) {
  useT()
  const [shown, setShown] = useState<Preview | null>(null)
  const { open, leave, close, hold } = usePreviewTimers<HTMLElement>(() => setShown(null))
  const now = useRef({ refIndex, doc })
  now.current = { refIndex, doc }

  useEffect(() => {
    const el = root.current
    if (!el) return
    const over = (e: PointerEvent) => {
      const link = (e.target as HTMLElement).closest<HTMLElement>(LINKS)
      if (!link || !el.contains(link)) return
      open(link, () => {
        const rect = link.getBoundingClientRect()
        const { doc, refIndex } = now.current
        const to = linkedTo(link, doc)
        if (to.ref !== undefined) {
          const entry = refIndex.byNum.get(to.ref)
          if (!entry) return
          const text = refText(entry.body)
          setShown({ kind: 'ref', num: to.ref, text, rect, piece: refPiece(doc.id, to.ref, text) })
          return
        }
        const block = to.block === undefined ? undefined : doc.blocks[to.block]
        if (!block) return
        const whole = block.kind === 'figure' || block.kind === 'table' || block.kind === 'equation'
        const held = whole ? holdBlock(doc.id, to.block!, block) : undefined
        const piece: Piece | undefined = held && { docId: held.docId, label: held.label, block: held.index }
        const label = link.textContent ?? ''
        const at = (i: number) => el.querySelector<HTMLElement>(`[data-block-index="${i}"]`)
        const target = at(to.block!)
        if (!target) {
          // Beside the PDF only the part that is read is drawn; the PDF has it.
          const picture = pdfPictures.get()
          const draw = picture?.docId === doc.id ? picture.of(to.block!) : null
          if (draw) void draw(2).then(c => link.matches(':hover') && setShown({ kind: 'crop', src: c.toDataURL('image/png'), label, rect, piece })).catch(() => {})
          return
        }
        let html = stillOf(target)
        // A heading alone tells little: how its section starts.
        if (block.kind === 'heading')
          for (let i = to.block! + 1; i <= to.block! + 2; i++) {
            const next = doc.blocks[i]?.kind === 'heading' ? null : at(i)
            if (!next) break
            html += stillOf(next)
          }
        setShown({ kind: 'block', html, label, rect, piece })
      })
    }
    const out = (e: PointerEvent) => {
      if ((e.target as HTMLElement).closest(LINKS)) leave()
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
/** `onBeside`: shows a place of this paper in Anchor View; without it there is no room for one here. */
export function PreviewCard({ shown, onHold, onClose, onBeside }: { shown: Preview; onHold: (on: boolean) => void; onClose: () => void; onBeside?: (jump: string) => void }) {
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
  const library = useLibraryPapers()
  const saved = !!card && ((!!card.arxivId && library.ids.has(card.arxivId)) || library.titles.has(plainTitle(card.title)))
  /** It can be read here, not only on its website. */
  const here = !!card && (saved || !!card.arxivId)
  const arxiv = card?.arxivId ?? (shown.kind === 'ref' ? arxivIn(shown.text) : null)
  const openName = here ? t('Open in a new tab') : t('Open the website')
  const { piece, jump } = shown
  const float = piece && (
    <button
      type="button"
      className="hp-btn ico"
      onClick={() => {
        const at = box.current!.getBoundingClientRect()
        void openPiece(piece, at).then(onClose).catch(() => {})
      }}
      title={t('Float View: keep it in sight while you read on')}
      aria-label="Float View"
    >
      <Glyph name="float" size={15} />
    </button>
  )

  return createPortal(
    <div ref={box} className={`hover-preview ${shown.kind}`} style={style} role="tooltip">
      {shown.kind === 'ref' ? (
        <>
          <div className="hp-head">
            <span className="hp-num">{shown.num === null ? t('Reference') : `[${shown.num}]`}</span>
            {arxiv && (
              <button type="button" className="hp-arxiv" onClick={() => void api.openExternalUrl(`https://arxiv.org/abs/${arxiv}`).catch(() => {})}>
                arXiv {arxiv}
              </button>
            )}
            <span className="hp-actions">
              {float}
              {here && (
                <button
                  type="button"
                  className="hp-btn ico"
                  onClick={() => {
                    openReference(card, 'beside')
                    onClose()
                  }}
                  title={t('Split View: read it beside this paper')}
                  aria-label="Split View"
                >
                  <SplitPaneIcon />
                </button>
              )}
              {card && (here || card.url) && (
                <button type="button" className="hp-btn ico" onClick={() => (here ? (openReference(card, 'tab'), onClose()) : void api.openExternalUrl(card.url!).catch(() => {}))} title={openName} aria-label={openName}>
                  <Glyph name="open" size={15} />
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
          <RefCardBody card={card} text={shown.text} saved={saved} />
          {card === undefined && <span className="hp-loading" aria-hidden="true" />}
        </>
      ) : (
        <>
          <div className="hp-head">
            <span className="hp-num">{shown.label}</span>
            {(float || (jump && onBeside)) && (
              <span className="hp-actions">
                {float}
                {jump && onBeside && (
                  <button
                    type="button"
                    className="hp-btn ico"
                    onClick={() => {
                      onClose()
                      onBeside(jump)
                    }}
                    title={t('Anchor View: read there, beside this place')}
                    aria-label="Anchor View"
                  >
                    <Glyph name="anchorView" size={15} />
                  </button>
                )}
              </span>
            )}
          </div>
          {shown.kind === 'block' ? (
            <div className="hp-block" dangerouslySetInnerHTML={{ __html: shown.html }} />
          ) : (
            <div className="hp-crop">{shown.src ? <img src={fitting(shown.src)} alt="" decoding="async" /> : <span className="working-spin" aria-hidden="true" />}</div>
          )}
        </>
      )}
    </div>,
    document.body
  )
}
