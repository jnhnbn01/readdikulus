import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api, type Annotation, type Block, type Doc, type Lang, type PaperResource, type Unit, type UpdateAnnotationInput } from './api'
import { annotationTypeLabel, matchAnnotationsToDoc, renderAnnotatedSentence, ZOTERO_COLORS, type DocAnnotationMap } from './Annotations'
import { latestBookmark, loadBookmarks, saveBookmarks, stripFormatting, type Bookmark } from './bookmarks'
import { FindBar } from './Find'
import { modKey, shortcut } from './platform'
import { applyPos, loadPos, posKey, readPos } from './position'
import { inline, tex } from './render'
import { buildReferenceIndex, linkCitationsInHtml, resolveGroundedCitation, type ReferenceIndex } from './references'
import { dragSplit, stored } from './resize'
import { t, useT } from './i18n'
import { matches as matchesKey } from './keymap'
import { BlockCopy, tableToCsv, tableToMarkdown } from './BlockCopy'
import { HoverPreview } from './HoverPreview'
import { GlossaryTerms } from './GlossaryTerms'

/** Translated sentences by unit id. */
type Tr = Record<string, string[]>

function BookmarkIcon({ filled = false, size = 13 }: { filled?: boolean; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 2.25h8a.75.75 0 0 1 .75.75v10.75L8 10.6l-4.75 3.15V3a.75.75 0 0 1 .75-.75Z" />
    </svg>
  )
}

function Sentences({
  unit,
  side,
  math,
  tr,
  heading,
  annMap,
  refIndex,
  bookmarkedKeys,
  showBookmarkPins,
  onToggleBookmark,
}: {
  unit: Unit
  side: 'en' | 'tr'
  math: string[]
  tr: Tr
  heading?: boolean
  annMap: DocAnnotationMap
  refIndex: ReferenceIndex
  bookmarkedKeys: Set<string>
  showBookmarkPins: boolean
  onToggleBookmark: (key: string) => void
}) {
  useT()
  const translated = tr[String(unit.id)]
  if (side === 'tr' && !translated && heading) {
    // Until a heading is translated, repeat the original so both columns always show it.
    return <span className="untranslated" dangerouslySetInnerHTML={{ __html: inline(unit.sentences.join(' '), math) }} />
  }
  if (side === 'tr' && !translated) {
    return (
      <span
        className="pending"
        data-retry-unit={unit.id}
        title={t('Click to retry translating this paragraph')}
        aria-label={t('Not translated yet')}
      >
        {unit.sentences.map((_, i) => <i key={i} />)}
      </span>
    )
  }
  const list = side === 'en' ? unit.sentences : translated!
  return (
    <>
      {list.map((s, i) => {
        if (!s) return null
        const key = `${unit.id}:${i}`
        const hls = annMap.bySentence.get(key)
        const baseHtml = side === 'en' ? renderAnnotatedSentence(s, math, hls) : inline(s, math)
        const html = heading ? baseHtml : linkCitationsInHtml(baseHtml, refIndex)
        const firstColor = hls?.[0]?.annotation.color
        const isBookmarked = bookmarkedKeys.has(key)
        return (
          <Fragment key={i}>
            {showBookmarkPins && isBookmarked && (
              <button
                type="button"
                className="bm-pin-inline"
                title={t('Remove bookmark')}
                aria-label={t('Remove bookmark')}
                onClick={e => {
                  e.stopPropagation()
                  onToggleBookmark(key)
                }}
              >
                <BookmarkIcon filled size={12} />
              </button>
            )}
            <span
              className={`s${side === 'tr' && firstColor ? ' s-annotated' : ''}${isBookmarked ? ' s-bookmarked' : ''}`}
              data-s={key}
              style={side === 'tr' && firstColor ? ({ '--ann-color': firstColor } as React.CSSProperties) : undefined}
              dangerouslySetInnerHTML={{ __html: html }}
            />{' '}
          </Fragment>
        )
      })}
    </>
  )
}

function UnitBadges({
  unitId,
  annMap,
  onClickAnnotation,
  onDoubleClickAnnotation,
}: {
  unitId: number
  annMap: DocAnnotationMap
  onClickAnnotation?: (id: string, anchor: HTMLElement) => void
  onDoubleClickAnnotation?: (id: string) => void
}) {
  const badges = annMap.byUnit.get(unitId)
  if (!badges || !badges.length) return null
  return (
    <span className="ann-unit-badges">
      {badges.map(a => (
        <button
          key={a.id}
          type="button"
          className="ann-unit-pill"
          data-ann-badge={a.id}
          style={{ '--ann-color': a.color } as React.CSSProperties}
          title={a.comment || a.text || a.annotationType}
          onClick={e => {
            e.stopPropagation()
            onClickAnnotation?.(a.id, e.currentTarget)
          }}
          onDoubleClick={e => {
            e.preventDefault()
            e.stopPropagation()
            onDoubleClickAnnotation?.(a.id)
          }}
        >
          {a.annotationType === 'ink' ? '✎' : a.annotationType === 'image' ? '▣' : '▤'}
          {a.comment ? ` ${a.comment.slice(0, 28)}${a.comment.length > 28 ? '…' : ''}` : ''}
        </button>
      ))}
    </span>
  )
}

function Pair({
  unit,
  math,
  tr,
  lang,
  as: Tag,
  className,
  blockIndex,
  annMap,
  refIndex,
  bookmarkedKeys,
  cols,
  onToggleBookmark,
  onClickAnnotation,
  onDoubleClickAnnotation,
}: {
  unit: Unit
  math: string[]
  tr: Tr
  lang: Lang
  as: 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'figcaption'
  className?: string
  blockIndex?: number
  annMap: DocAnnotationMap
  refIndex: ReferenceIndex
  bookmarkedKeys: Set<string>
  cols: Cols
  onToggleBookmark: (key: string) => void
  onClickAnnotation?: (id: string, anchor: HTMLElement) => void
  onDoubleClickAnnotation?: (id: string) => void
}) {
  const rowKey = `${unit.id}:0`
  const rowHasBm = unit.sentences.some((_, i) => bookmarkedKeys.has(`${unit.id}:${i}`))
  return (
    <div
      className={`row ${className ?? ''}${rowHasBm ? ' has-bm' : ''}`}
      data-unit-id={unit.id}
      data-block-index={blockIndex}
    >
      <button
        type="button"
        className={`row-bm-btn${rowHasBm ? ' pinned' : ''}`}
        title={rowHasBm ? t('Remove bookmark') : t('Bookmark this paragraph (or ⌥+click / ⌘D on any sentence)')}
        aria-label={rowHasBm ? t('Remove bookmark') : t('Bookmark this sentence')}
        onClick={e => {
          e.stopPropagation()
          const existing = unit.sentences
            .map((_, i) => `${unit.id}:${i}`)
            .find(k => bookmarkedKeys.has(k))
          onToggleBookmark(existing ?? rowKey)
        }}
      >
        <BookmarkIcon filled={rowHasBm} size={13} />
      </button>
      <Tag className="en" lang="en">
        <Sentences
          unit={unit}
          side="en"
          math={math}
          tr={tr}
          annMap={annMap}
          refIndex={refIndex}
          bookmarkedKeys={bookmarkedKeys}
          showBookmarkPins={cols !== 'tr'}
          onToggleBookmark={onToggleBookmark}
        />
        <UnitBadges
          unitId={unit.id}
          annMap={annMap}
          onClickAnnotation={onClickAnnotation}
          onDoubleClickAnnotation={onDoubleClickAnnotation}
        />
      </Tag>
      <Tag className="tr" lang={lang}>
        <Sentences
          unit={unit}
          side="tr"
          math={math}
          tr={tr}
          heading={Tag.startsWith('h')}
          annMap={annMap}
          refIndex={refIndex}
          bookmarkedKeys={bookmarkedKeys}
          showBookmarkPins={cols === 'tr'}
          onToggleBookmark={onToggleBookmark}
        />
      </Tag>
    </div>
  )
}

const FIGURE_PREVIEW_LIMIT = 8

function FigureImages({
  images,
  onZoom,
}: {
  images: string[]
  onZoom: (images: string[], index: number) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const visible = expanded || images.length <= FIGURE_PREVIEW_LIMIT ? images : images.slice(0, FIGURE_PREVIEW_LIMIT)
  const hidden = images.length - visible.length
  const layout =
    images.length === 1
      ? 'single'
      : images.length === 2
        ? 'cols-2'
        : images.length === 3
          ? 'cols-3'
          : images.length === 4
            ? 'cols-4'
            : 'gallery'

  return (
    <div className="figure-media">
      <div className={`images images-${layout}`}>
        {visible.map((src, i) => (
          <button
            key={i}
            type="button"
            className="figure-thumb"
            onClick={() => onZoom(images, i)}
          >
            <img src={src} alt="" loading="lazy" />
          </button>
        ))}
      </div>
      {images.length > FIGURE_PREVIEW_LIMIT && (
        <div className="figure-more">
          <button type="button" className="link" onClick={() => setExpanded(e => !e)}>
            {expanded ? t('Show less') : t('+{n} more', { n: hidden })}
          </button>
        </div>
      )}
    </div>
  )
}

function FigureLightbox({
  images,
  index,
  onChange,
  onClose,
}: {
  images: string[]
  index: number
  onChange: (index: number) => void
  onClose: () => void
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (e.key === 'ArrowLeft' && index > 0) {
        e.preventDefault()
        onChange(index - 1)
      } else if (e.key === 'ArrowRight' && index + 1 < images.length) {
        e.preventDefault()
        onChange(index + 1)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [images.length, index, onChange, onClose])

  return (
    <div className="lightbox-back" onClick={e => e.target === e.currentTarget && onClose()} role="dialog" aria-modal="true">
      <button type="button" className="lightbox-close" onClick={onClose} aria-label={t('Close')}>
        ✕
      </button>
      {images.length > 1 && (
        <button
          type="button"
          className="lightbox-nav prev"
          disabled={index <= 0}
          onClick={() => onChange(index - 1)}
          aria-label={t('Previous')}
        >
          ‹
        </button>
      )}
      <div className="lightbox-stage" onClick={e => e.target === e.currentTarget && onClose()}>
        <img src={images[index]} alt="" />
        {images.length > 1 && (
          <div className="lightbox-count">
            {index + 1} / {images.length}
          </div>
        )}
      </div>
      {images.length > 1 && (
        <button
          type="button"
          className="lightbox-nav next"
          disabled={index + 1 >= images.length}
          onClick={() => onChange(index + 1)}
          aria-label={t('Next')}
        >
          ›
        </button>
      )}
    </div>
  )
}

const BlockView = memo(function BlockView({
  block,
  blockIndex,
  math,
  tr,
  lang,
  annMap,
  refIndex,
  bookmarkedKeys,
  cols,
  onToggleBookmark,
  onClickAnnotation,
  onDoubleClickAnnotation,
  onZoomImage,
}: {
  block: Block
  blockIndex: number
  math: string[]
  tr: Tr
  lang: Lang
  annMap: DocAnnotationMap
  refIndex: ReferenceIndex
  bookmarkedKeys: Set<string>
  cols: Cols
  onToggleBookmark: (key: string) => void
  onClickAnnotation?: (id: string, anchor: HTMLElement) => void
  onDoubleClickAnnotation?: (id: string) => void
  onZoomImage: (images: string[], index: number) => void
}) {
  switch (block.kind) {
    case 'heading': {
      const refBlock = refIndex.byBlockIndex.get(blockIndex)
      if (refBlock) {
        return (
          <div className="wide static ref-block" data-block-index={blockIndex}>
            {refBlock.entries.map(entry => (
              <span key={entry.num} className="ref-entry" id={`ref-${entry.num}`} data-ref-entry={entry.num}>
                <span className="ref-num-tag">[{entry.num}]</span>
                <span dangerouslySetInnerHTML={{ __html: inline(entry.body, math) }} />
              </span>
            ))}
          </div>
        )
      }
      const Tag = (['h1', 'h2', 'h3', 'h4'] as const)[Math.min(block.level, 4) - 1] ?? 'h4'
      if (block.level === 1) {
        // The paper title stays in English, once across both columns.
        return (
          <div className="row heading h1 wide-heading" data-unit-id={block.unit.id} data-block-index={blockIndex}>
            <h1 lang="en" dangerouslySetInnerHTML={{ __html: inline(block.unit.sentences.join(' '), math) }} />
          </div>
        )
      }
      return <Pair unit={block.unit} math={math} tr={tr} lang={lang} as={Tag} className={`heading ${Tag}`} blockIndex={blockIndex} annMap={annMap} refIndex={refIndex} bookmarkedKeys={bookmarkedKeys} cols={cols} onToggleBookmark={onToggleBookmark} onClickAnnotation={onClickAnnotation} onDoubleClickAnnotation={onDoubleClickAnnotation} />
    }
    case 'para': {
      const refBlock = refIndex.byBlockIndex.get(blockIndex)
      if (refBlock) {
        return (
          <div className="wide static ref-block" data-block-index={blockIndex}>
            {refBlock.entries.map(entry => (
              <span key={entry.num} className="ref-entry" id={`ref-${entry.num}`} data-ref-entry={entry.num}>
                <span className="ref-num-tag">[{entry.num}]</span>
                <span dangerouslySetInnerHTML={{ __html: inline(entry.body, math) }} />
              </span>
            ))}
          </div>
        )
      }
      return <Pair unit={block.unit} math={math} tr={tr} lang={lang} as="p" blockIndex={blockIndex} annMap={annMap} refIndex={refIndex} bookmarkedKeys={bookmarkedKeys} cols={cols} onToggleBookmark={onToggleBookmark} onClickAnnotation={onClickAnnotation} onDoubleClickAnnotation={onDoubleClickAnnotation} />
    }
    case 'static': {
      if (block.code) return <pre className="wide code" data-block-index={blockIndex}>{block.text}</pre>
      const refBlock = refIndex.byBlockIndex.get(blockIndex)
      if (refBlock) {
        return (
          <div className="wide static ref-block" data-block-index={blockIndex}>
            {refBlock.entries.map(entry => (
              <span key={entry.num} className="ref-entry" id={`ref-${entry.num}`} data-ref-entry={entry.num}>
                <span className="ref-num-tag">[{entry.num}]</span>
                <span dangerouslySetInnerHTML={{ __html: inline(entry.body, math) }} />
              </span>
            ))}
          </div>
        )
      }
      return <p className="wide static" data-block-index={blockIndex} dangerouslySetInnerHTML={{ __html: linkCitationsInHtml(inline(block.text, math), refIndex) }} />
    }
    case 'equation':
      return (
        <div className="wide equation-block block-copyable" data-block-index={blockIndex}>
          <div className="equation" dangerouslySetInnerHTML={{ __html: block.tex.map(t => tex(t, true)).join('') }} />
          <BlockCopy
            title={t('Copy equation')}
            options={[
              { label: 'LaTeX', text: () => block.tex.join('\n') },
              { label: '$$', text: () => block.tex.map(x => `$$\n${x}\n$$`).join('\n\n') },
            ]}
          />
        </div>
      )
    case 'figure':
      return (
        <figure className="wide-figure" data-block-index={blockIndex}>
          {block.images.length > 0 && <FigureImages images={block.images} onZoom={onZoomImage} />}
          {block.caption && <Pair unit={block.caption} math={math} tr={tr} lang={lang} as="figcaption" className="caption" annMap={annMap} refIndex={refIndex} bookmarkedKeys={bookmarkedKeys} cols={cols} onToggleBookmark={onToggleBookmark} onClickAnnotation={onClickAnnotation} onDoubleClickAnnotation={onDoubleClickAnnotation} />}
        </figure>
      )
    case 'table': {
      // Collect `⟦IMG:...⟧` and `⟦ICON:...⟧` tokens embedded inside table cells.
      // Automatically detects decorative link-badge tables (e.g. Qwen/DeepSeek/LLaVA header
      // tables pairing a GitHub/HuggingFace/ModelScope icon with a URL) so icons stay ~20px
      // instead of blowing up like full figures.
      const tableImages: string[] = []
      const URL_HINT = /https?:\/\/|github\.com|huggingface\.co|modelscope\.cn|arxiv\.org/i
      const parsedRows = block.rows.map(row =>
        row.map(cell => {
          if (!cell.includes('⟦IMG:') && !cell.includes('⟦ICON:')) {
            return { imgs: [] as { src: string; idx: number; icon: boolean }[], text: cell }
          }
          const imgs: { src: string; idx: number; icon: boolean }[] = []
          const text = cell
            .replace(/⟦(IMG|ICON):([^⟧]*)⟧/g, (_m, kind: string, src: string) => {
              const clean = src.trim()
              if (clean) {
                const isIcon = kind === 'ICON'
                const idx = isIcon ? -1 : tableImages.length
                if (!isIcon) tableImages.push(clean)
                imgs.push({ src: clean, idx, icon: isIcon })
              }
              return ''
            })
            .trim()
          return { imgs, text }
        })
      )
      const rowHasUrl = parsedRows.map(row => row.some(c => URL_HINT.test(c.text)))
      const anyImages = parsedRows.some(row => row.some(c => c.imgs.length > 0))
      const allMarkedIcons = anyImages && parsedRows.every(row => row.every(c => c.imgs.every(im => im.icon)))
      const hasUrlIconRows = !block.caption && anyImages && parsedRows.some((row, r) => rowHasUrl[r] && row.some(c => c.imgs.length > 0))
      const isLinkIconTable = allMarkedIcons || hasUrlIconRows
      const hasImages = anyImages && !isLinkIconTable
      const captionNode = block.caption ? (
        <Pair
          unit={block.caption}
          math={math}
          tr={tr}
          lang={lang}
          as="figcaption"
          className="caption"
          annMap={annMap}
          refIndex={refIndex}
          bookmarkedKeys={bookmarkedKeys}
          cols={cols}
          onToggleBookmark={onToggleBookmark}
          onClickAnnotation={onClickAnnotation}
          onDoubleClickAnnotation={onDoubleClickAnnotation}
        />
      ) : null
      return (
        <figure className={`wide-figure${isLinkIconTable ? ' link-icon-figure' : ' block-copyable'}`} data-block-index={blockIndex}>
          {!isLinkIconTable && !hasImages && (
            <BlockCopy
              title={t('Copy table')}
              options={[
                { label: 'Markdown', text: () => tableToMarkdown(block.rows) },
                { label: 'CSV', text: () => tableToCsv(block.rows) },
              ]}
            />
          )}
          {!hasImages && captionNode}
          <div className={`table-wrap${hasImages ? ' has-images' : ''}${isLinkIconTable ? ' link-icon-wrap' : ''}`}>
            <table className={isLinkIconTable ? 'link-icon-table' : hasImages ? 'img-grid-table' : undefined}>
              <tbody>
                {parsedRows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => {
                      const renderAsIcon = isLinkIconTable || rowHasUrl[r]
                      return (
                        <td
                          key={c}
                          className={
                            cell.imgs.length
                              ? renderAsIcon || cell.imgs.every(im => im.icon)
                                ? 'has-icon'
                                : 'has-img'
                              : undefined
                          }
                        >
                          {cell.imgs.map((im, j) =>
                            im.icon || renderAsIcon ? (
                              <img key={j} className="table-cell-icon" src={im.src} alt="" loading="lazy" />
                            ) : (
                              <button
                                key={im.idx}
                                type="button"
                                className="table-img-btn"
                                onClick={() => onZoomImage(tableImages, im.idx)}
                                title={t('Click to enlarge')}
                              >
                                <img src={im.src} alt="" loading="lazy" />
                              </button>
                            )
                          )}
                          {cell.text && (
                            <span dangerouslySetInnerHTML={{ __html: linkCitationsInHtml(inline(cell.text, math), refIndex) }} />
                          )}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {hasImages && captionNode}
        </figure>
      )
    }
  }
})

function unitIds(block: Block): number[] {
  switch (block.kind) {
    case 'heading':
    case 'para':
      return [block.unit.id]
    case 'figure':
    case 'table':
      return block.caption ? [block.caption.id] : []
    default:
      return []
  }
}

function blockUnits(block: Block): Unit[] {
  switch (block.kind) {
    case 'heading':
    case 'para':
      return [block.unit]
    case 'figure':
    case 'table':
      return block.caption ? [block.caption] : []
    default:
      return []
  }
}

function sameBlockAnnotations(block: Block, a: DocAnnotationMap, b: DocAnnotationMap): boolean {
  if (a === b) return true
  const units = blockUnits(block)
  if (units.length === 0) return true
  for (const u of units) {
    const ba = a.byUnit.get(u.id)
    const bb = b.byUnit.get(u.id)
    if (ba !== bb) {
      if (!ba || !bb || ba.length !== bb.length || ba.some((x, i) => x !== bb[i])) return false
    }
    for (let i = 0; i < u.sentences.length; i++) {
      const k = `${u.id}:${i}`
      const sa = a.bySentence.get(k)
      const sb = b.bySentence.get(k)
      if (sa !== sb) {
        if (!sa || !sb || sa.length !== sb.length || sa.some((x, j) => x.annotation !== sb[j]?.annotation || x.start !== sb[j]?.start || x.end !== sb[j]?.end)) {
          return false
        }
      }
    }
  }
  return true
}

function sameBlockBookmarks(block: Block, a: Set<string>, b: Set<string>): boolean {
  if (a === b) return true
  const units = blockUnits(block)
  if (units.length === 0) return true
  for (const u of units) {
    for (let i = 0; i < u.sentences.length; i++) {
      const k = `${u.id}:${i}`
      if (a.has(k) !== b.has(k)) return false
    }
  }
  return true
}

const TrSlice = memo(
  function TrSlice({
    block,
    blockIndex,
    math,
    tr,
    lang,
    annMap,
    refIndex,
    bookmarkedKeys,
    cols,
    onToggleBookmark,
    onClickAnnotation,
    onDoubleClickAnnotation,
    onZoomImage,
  }: {
    block: Block
    blockIndex: number
    math: string[]
    tr: Tr
    lang: Lang
    annMap: DocAnnotationMap
    refIndex: ReferenceIndex
    bookmarkedKeys: Set<string>
    cols: Cols
    onToggleBookmark: (key: string) => void
    onClickAnnotation?: (id: string, anchor: HTMLElement) => void
    onDoubleClickAnnotation?: (id: string) => void
    onZoomImage: (images: string[], index: number) => void
  }) {
    return (
      <BlockView
        block={block}
        blockIndex={blockIndex}
        math={math}
        tr={tr}
        lang={lang}
        annMap={annMap}
        refIndex={refIndex}
        bookmarkedKeys={bookmarkedKeys}
        cols={cols}
        onToggleBookmark={onToggleBookmark}
        onClickAnnotation={onClickAnnotation}
        onDoubleClickAnnotation={onDoubleClickAnnotation}
        onZoomImage={onZoomImage}
      />
    )
  },
  (a, b) =>
    a.block === b.block &&
    a.blockIndex === b.blockIndex &&
    a.lang === b.lang &&
    a.cols === b.cols &&
    a.refIndex === b.refIndex &&
    sameBlockAnnotations(a.block, a.annMap, b.annMap) &&
    sameBlockBookmarks(a.block, a.bookmarkedKeys, b.bookmarkedKeys) &&
    unitIds(a.block).every(id => a.tr[String(id)] === b.tr[String(id)])
)

type TocItem = { unitId: number; level: number; depth: 1 | 2 | 3; label: string }

/**
 * Isolated Notion-style floating Edge TOC minimap + bookmark quick-jump.
 * Owns its own hover wave, fade, and throttled binary-search active-heading state so
 * scrolling or hovering the TOC never re-renders the main paper blocks.
 */
const EdgeToc = memo(function EdgeToc({
  rootRef,
  docId,
  tocItems,
  bookmarks,
  annOpen,
  onJumpHeading,
  onJumpSentence,
  onRemoveBookmark,
}: {
  rootRef: React.RefObject<HTMLDivElement | null>
  docId: string
  tocItems: TocItem[]
  bookmarks: Bookmark[]
  annOpen: boolean
  onJumpHeading: (unitId: number) => void
  onJumpSentence: (key: string) => void
  onRemoveBookmark: (key: string) => void
}) {
  useT()
  const [activeHeadingId, setActiveHeadingId] = useState<number | null>(null)
  const [tocWavePos, setTocWavePos] = useState<number | null>(null)
  const [tocHoverIdx, setTocHoverIdx] = useState<number | null>(null)
  const [tocFade, setTocFade] = useState<{ top: boolean; bottom: boolean }>({ top: false, bottom: false })
  const tocRailRef = useRef<HTMLDivElement>(null)
  const tocPopRef = useRef<HTMLDivElement>(null)
  const tocScrollRafRef = useRef(0)
  const tocScrollVelRef = useRef(0)

  // Track active heading via cached DOM node list + binary search, throttled to ~100ms.
  useEffect(() => {
    const el = rootRef.current
    const main = el?.closest<HTMLElement>('.split-scroll-pane, .main')
    if (!el || !main || tocItems.length === 0) return

    let headings = Array.from(el.querySelectorAll<HTMLElement>('.row.heading[data-unit-id]'))
    let timer = 0

    const computeActive = () => {
      timer = 0
      if (!headings.length) {
        headings = Array.from(el.querySelectorAll<HTMLElement>('.row.heading[data-unit-id]'))
      }
      if (!headings.length) return
      const threshold = main.getBoundingClientRect().top + 140
      let lo = 0
      let hi = headings.length - 1
      let ans = -1
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        if (headings[mid]!.getBoundingClientRect().top <= threshold) {
          ans = mid
          lo = mid + 1
        } else {
          hi = mid - 1
        }
      }
      const chosen = headings[ans >= 0 ? ans : 0]
      const uid = chosen ? Number(chosen.dataset.unitId) : NaN
      if (Number.isFinite(uid)) {
        setActiveHeadingId(prev => (prev === uid ? prev : uid))
      }
    }

    computeActive()
    const onScroll = () => {
      if (timer) return
      timer = window.setTimeout(computeActive, 100)
    }
    main.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      if (timer) window.clearTimeout(timer)
      main.removeEventListener('scroll', onScroll)
    }
  }, [rootRef, docId, tocItems.length])

  const updateTocFade = useCallback(() => {
    const el = tocRailRef.current
    if (!el) return
    const overflow = el.scrollHeight > el.clientHeight + 2
    const top = overflow && el.scrollTop > 2
    const bottom = overflow && el.scrollTop + el.clientHeight < el.scrollHeight - 2
    setTocFade(prev => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }))
  }, [])

  useEffect(() => {
    updateTocFade()
    const el = tocRailRef.current
    if (!el) return
    const ro = new ResizeObserver(() => updateTocFade())
    ro.observe(el)
    window.addEventListener('resize', updateTocFade)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', updateTocFade)
    }
  }, [tocItems.length, updateTocFade])

  const stopTocAutoScroll = useCallback(() => {
    tocScrollVelRef.current = 0
    if (tocScrollRafRef.current) {
      cancelAnimationFrame(tocScrollRafRef.current)
      tocScrollRafRef.current = 0
    }
  }, [])

  useEffect(() => () => stopTocAutoScroll(), [stopTocAutoScroll])

  const pumpTocScroll = useCallback(() => {
    const el = tocRailRef.current
    const vel = tocScrollVelRef.current
    if (!el || Math.abs(vel) < 0.1) {
      tocScrollRafRef.current = 0
      return
    }
    el.scrollTop += vel
    updateTocFade()
    tocScrollRafRef.current = requestAnimationFrame(pumpTocScroll)
  }, [updateTocFade])

  useEffect(() => {
    if (tocHoverIdx === null || !tocPopRef.current) return
    const item = tocPopRef.current.querySelector<HTMLElement>(`[data-toc-idx="${tocHoverIdx}"]`)
    item?.scrollIntoView({ block: 'nearest' })
  }, [tocHoverIdx])

  const onTocRailMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!tocItems.length) return
      const rail = tocRailRef.current
      if (!rail) return
      const rRect = rail.getBoundingClientRect()
      const overflow = rail.scrollHeight > rail.clientHeight + 2
      if (overflow && rRect.height > 40) {
        const relY = (e.clientY - rRect.top) / rRect.height
        const edgeZone = 0.22
        if (relY < edgeZone) {
          tocScrollVelRef.current = -((edgeZone - relY) / edgeZone) * 4.5
        } else if (relY > 1 - edgeZone) {
          tocScrollVelRef.current = ((relY - (1 - edgeZone)) / edgeZone) * 4.5
        } else {
          tocScrollVelRef.current = 0
        }
        if (Math.abs(tocScrollVelRef.current) >= 0.1 && !tocScrollRafRef.current) {
          tocScrollRafRef.current = requestAnimationFrame(pumpTocScroll)
        }
      } else {
        stopTocAutoScroll()
      }

      const bars = rail.querySelectorAll<HTMLElement>('.edge-toc-bar-btn')
      if (!bars.length) return
      const first = bars[0]!.getBoundingClientRect()
      const last = bars[bars.length - 1]!.getBoundingClientRect()
      const topY = first.top + first.height / 2
      const botY = last.top + last.height / 2
      if (bars.length === 1 || botY <= topY) {
        setTocWavePos(0)
        setTocHoverIdx(0)
        return
      }
      const frac = Math.max(0, Math.min(1, (e.clientY - topY) / (botY - topY)))
      const pos = frac * (bars.length - 1)
      setTocWavePos(pos)
      setTocHoverIdx(Math.round(pos))
    },
    [tocItems.length, pumpTocScroll, stopTocAutoScroll]
  )

  if (tocItems.length === 0 && bookmarks.length === 0) return null

  return (
    <nav
      className={`edge-toc${annOpen ? ' shifted' : ''}`}
      aria-label={t('Table of contents')}
      onClick={e => e.stopPropagation()}
      onMouseLeave={() => {
        stopTocAutoScroll()
        setTocWavePos(null)
        setTocHoverIdx(null)
      }}
    >
      <div
        ref={tocRailRef}
        className={`edge-toc-rail${tocFade.top ? ' fade-top' : ''}${tocFade.bottom ? ' fade-bottom' : ''}`}
        onMouseMove={onTocRailMove}
        onMouseLeave={stopTocAutoScroll}
        onScroll={updateTocFade}
      >
        {bookmarks.length > 0 && (
          <button
            type="button"
            className="edge-toc-bm-dot"
            title={t('Bookmarks')}
            aria-label={t('Bookmarks')}
            onMouseEnter={() => {
              setTocWavePos(null)
              setTocHoverIdx(null)
            }}
            onClick={() => {
              const latest = latestBookmark(bookmarks)
              if (latest) onJumpSentence(latest.key)
            }}
          >
            <BookmarkIcon filled size={11} />
          </button>
        )}
        {tocItems.map((item, idx) => {
          const dist = tocWavePos !== null ? Math.abs(idx - tocWavePos) : Infinity
          const wave = dist < 3.4 ? Math.exp(-(dist * dist) / 2.2) : 0
          const baseW = item.depth === 1 ? 16 : item.depth === 2 ? 10 : 5
          const barW = Math.round((baseW + wave * 18) * 10) / 10
          const barH = Math.round((2 + wave * 2.2) * 10) / 10
          const isCrest = tocHoverIdx === idx
          const isActive = activeHeadingId === item.unitId
          return (
            <button
              key={item.unitId}
              type="button"
              className={`edge-toc-bar-btn${isCrest ? ' crest' : ''}${isActive ? ' active' : ''}`}
              aria-label={item.label}
              onClick={() => {
                setActiveHeadingId(item.unitId)
                onJumpHeading(item.unitId)
              }}
            >
              <span
                className="edge-toc-bar"
                style={{
                  width: `${barW}px`,
                  height: `${barH}px`,
                  opacity: isCrest || isActive ? 1 : 0.42 + wave * 0.52,
                }}
              />
            </button>
          )
        })}
      </div>
      <div ref={tocPopRef} className="edge-toc-pop">
        {bookmarks.length > 0 && (
          <div className="edge-toc-section">
            <div className="edge-toc-title">
              <BookmarkIcon filled size={11} /> {t('Bookmarks')} <span>{bookmarks.length}</span>
            </div>
            <div className="edge-toc-list">
              {bookmarks.map(bm => (
                <div key={bm.key} className="edge-toc-bm-row">
                  <button
                    type="button"
                    className="edge-toc-item bm"
                    onClick={() => onJumpSentence(bm.key)}
                    title={bm.snippet}
                  >
                    {bm.snippet || bm.key}
                  </button>
                  <button
                    type="button"
                    className="edge-toc-bm-x"
                    onClick={() => onRemoveBookmark(bm.key)}
                    title={t('Remove bookmark')}
                    aria-label={t('Remove bookmark')}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
        {tocItems.length > 0 && (
          <div className="edge-toc-section">
            <div className="edge-toc-title">{t('Contents')}</div>
            <div className="edge-toc-list">
              {tocItems.map((item, idx) => (
                <button
                  key={item.unitId}
                  type="button"
                  data-toc-idx={idx}
                  className={`edge-toc-item lv-${Math.min(item.level, 4)}${activeHeadingId === item.unitId ? ' active' : ''}${tocHoverIdx === idx ? ' hovered' : ''}`}
                  onMouseEnter={() => {
                    setTocWavePos(idx)
                    setTocHoverIdx(idx)
                  }}
                  onClick={() => {
                    setActiveHeadingId(item.unitId)
                    onJumpHeading(item.unitId)
                  }}
                  title={item.label}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </nav>
  )
})

const GAP = 48
const SPLIT_MIN = 0.25
const SPLIT_MAX = 0.75

/** Which columns the reader shows: both, only the original (`en`), or only the translation (`tr`). */
export type Cols = 'both' | 'en' | 'tr'

export function Reader({
  doc,
  tr,
  lang,
  swapped,
  cols,
  zoom,
  trLabel,
  annotations = [],
  annOpen = false,
  tocDepth = 3,
  jumpTo,
  resources = [],
  pane = 'single',
  onSwap,
  onOpenAnnotationSidebar,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onRetryUnit,
  onProgress,
  onActiveBlock,
}: {
  doc: Doc
  tr: Tr
  lang: Lang
  swapped: boolean
  cols: Cols
  zoom: number
  trLabel: string
  annotations?: Annotation[]
  annOpen?: boolean
  tocDepth?: number
  jumpTo?: { id: string; seq: number } | null
  resources?: PaperResource[]
  pane?: 'single' | 'left' | 'right'
  onSwap?: () => void
  onOpenAnnotationSidebar?: (id: string) => void
  onUpdateAnnotation?: (id: string, patch: UpdateAnnotationInput) => Promise<void> | void
  onDeleteAnnotation?: (id: string) => Promise<void> | void
  onRetryUnit?: (unitId: number) => Promise<void> | void
  /** How far down the paper the view is, 0–1, as it scrolls. */
  onProgress?: (ratio: number) => void
  /** Block index of the section heading the view is in, as it scrolls. */
  onActiveBlock?: (blockIndex: number) => void
}) {
  useT()
  const root = useRef<HTMLDivElement>(null)
  const onProgressRef = useRef(onProgress)
  onProgressRef.current = onProgress
  const onActiveBlockRef = useRef(onActiveBlock)
  onActiveBlockRef.current = onActiveBlock
  const annMap = useMemo(() => matchAnnotationsToDoc(doc, annotations), [doc, annotations])
  const refIndex = useMemo(() => buildReferenceIndex(doc), [doc])
  const refFlashTimer = useRef<number | null>(null)
  const hoveredKeyRef = useRef<string>('')
  // Saved scroll offset before jumping via an in-paper link (citation / figure / table / section).
  // Non-null activates the floating Back button; returning clears the flag and saved position.
  const [jumpBackY, setJumpBackY] = useState<number | null>(null)
  useEffect(() => {
    setJumpBackY(null)
  }, [doc.id])

  // Local multi-bookmark pins per paper (stored independently of Zotero).
  const [bookmarks, setBookmarks] = useState<Bookmark[]>(() => loadBookmarks(doc.id))
  useEffect(() => {
    setBookmarks(loadBookmarks(doc.id))
  }, [doc.id])
  const bookmarkedKeys = useMemo(() => new Set(bookmarks.map(b => b.key)), [bookmarks])

  const sentenceSnippet = useCallback(
    (key: string): string => {
      const [uStr, sStr] = key.split(':')
      const uid = Number(uStr)
      const sidx = Number(sStr)
      const trSents = tr[String(uid)]
      if (cols !== 'en' && trSents?.[sidx]) {
        const txt = stripFormatting(trSents[sidx]!)
        if (txt) return txt.slice(0, 72)
      }
      for (const b of doc.blocks) {
        const unit =
          b.kind === 'heading' || b.kind === 'para'
            ? b.unit
            : b.kind === 'figure' || b.kind === 'table'
              ? b.caption
              : null
        if (unit && unit.id === uid) {
          const txt = stripFormatting(unit.sentences[sidx] ?? unit.sentences.join(' '))
          return txt.slice(0, 72)
        }
      }
      return ''
    },
    [doc.blocks, tr, cols]
  )

  const toggleBookmark = useCallback(
    (key: string) => {
      setBookmarks(prev => {
        const exists = prev.some(b => b.key === key)
        const next = exists
          ? prev.filter(b => b.key !== key)
          : [{ key, snippet: sentenceSnippet(key), createdAt: Date.now() }, ...prev]
        saveBookmarks(doc.id, next)
        return next
      })
    },
    [doc.id, sentenceSnippet]
  )

  const removeBookmark = useCallback(
    (key: string) => {
      setBookmarks(prev => {
        const next = prev.filter(b => b.key !== key)
        saveBookmarks(doc.id, next)
        return next
      })
    },
    [doc.id]
  )

  const jumpToSentence = useCallback((key: string) => {
    const target = root.current?.querySelector<HTMLElement>(`.s[data-s="${CSS.escape(key)}"]`)
    if (!target) return
    target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    target.classList.remove('bm-flash')
    void target.offsetWidth
    target.classList.add('bm-flash')
    window.setTimeout(() => target.classList.remove('bm-flash'), 1100)
  }, [])

  // Section headings for the Notion-style floating Edge TOC minimap.
  // Normalizes heading hierarchy using both semantic level and numbering (e.g. `3.1` -> depth 2,
  // `3.1.1` / `A.1.2` -> depth 3) so subsubsections always nest cleanly under subsections.
  const tocItems = useMemo(() => {
    const maxD = Math.max(1, Math.min(3, tocDepth))
    const items: TocItem[] = []
    for (const b of doc.blocks) {
      if (b.kind === 'heading' && b.level > 1) {
        const origRaw = b.unit.sentences.join(' ')
        const trTitle = tr[String(b.unit.id)]?.join(' ')
        const raw = cols !== 'en' && trTitle ? trTitle : origRaw
        const label = stripFormatting(raw)
        if (!label) continue
        const cleanOrig = stripFormatting(origRaw)
        let depth: 1 | 2 | 3 =
          b.level <= 2 ? 1 : b.level === 3 ? 2 : 3
        if (/^(?:\d+|[A-Z])\.\d+\.\d+(?:\.\d+)*\.?(?:\s|$)/.test(cleanOrig)) {
          depth = 3
        } else if (/^(?:\d+|[A-Z])\.\d+\.?(?:\s|$)/.test(cleanOrig)) {
          depth = 2
        } else if (/^(?:\d+|[A-Z])\.?\s+/.test(cleanOrig) && b.level <= 2) {
          depth = 1
        }
        if (depth <= maxD) {
          items.push({ unitId: b.unit.id, level: depth + 1, depth, label })
        }
      }
    }
    return items
  }, [doc.blocks, tr, cols, tocDepth])

  const jumpToHeading = useCallback((unitId: number) => {
    const target = root.current?.querySelector<HTMLElement>(`[data-unit-id="${unitId}"]`)
    if (!target) return
    target.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [])
  // Share of the width taken by the left column; drag the gap between the columns to change it.
  const [split, setSplit] = useState(() => stored('openpaper.split', 0.5, SPLIT_MIN, SPLIT_MAX))
  const resize = (e: React.PointerEvent) => {
    const el = root.current
    if (!el) return
    let r = split
    dragSplit(
      e,
      x => {
        const box = el.getBoundingClientRect()
        const pad = parseFloat(getComputedStyle(el).paddingLeft)
        const inner = box.width - pad * 2 - GAP
        r = Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, (x - box.left - pad - GAP / 2) / inner))
        el.style.setProperty('--split', String(r))
      },
      () => {
        el.style.setProperty('--split', String(r))
        localStorage.setItem('openpaper.split', r.toFixed(3))
        setSplit(r)
      }
    )
  }

  // Hover highlight toggles `.s-hover` directly on the 1–2 matching `[data-s]` elements (O(1)
  // DOM update instead of mutating a `<style>` tag and triggering full-document CSSOM recalc).
  // Stays sticky across line-height gaps so highlighting never flickers or shifts text.
  useEffect(() => {
    const el = root.current
    if (!el) return
    let current = ''
    let activeEls: HTMLElement[] = []
    const set = (key: string, rowHint?: HTMLElement | null) => {
      if (key === current) return
      for (const prev of activeEls) prev.classList.remove('s-hover')
      activeEls = []
      current = key
      hoveredKeyRef.current = key
      if (!key) return
      const scope = rowHint ?? el
      const found = Array.from(scope.querySelectorAll<HTMLElement>(`[data-s="${key}"]`))
      for (const node of found) node.classList.add('s-hover')
      activeEls = found
    }
    const nearestSentence = (col: HTMLElement, x: number, y: number): string => {
      let bestKey = ''
      let bestDist = Infinity
      for (const node of col.querySelectorAll<HTMLElement>('.s[data-s]')) {
        for (const r of Array.from(node.getClientRects())) {
          const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0
          const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0
          const d = dx * dx + dy * dy
          if (d < bestDist) {
            bestDist = d
            bestKey = node.dataset.s ?? ''
          }
        }
      }
      return bestKey
    }
    const over = (e: MouseEvent) => {
      // Keep the active highlight frozen while the user is dragging to select text.
      if (e.buttons & 1) return
      const target = e.target as HTMLElement | null
      const s = target?.closest<HTMLElement>('.s')
      if (s?.dataset.s) {
        set(s.dataset.s, s.closest<HTMLElement>('.row'))
        return
      }
      const col = target?.closest<HTMLElement>('.en, .tr')
      if (col) {
        if (current && activeEls.some(n => col.contains(n))) return
        const near = nearestSentence(col, e.clientX, e.clientY)
        if (near) {
          set(near, col.closest<HTMLElement>('.row'))
          return
        }
      }
      set('')
    }
    const leave = () => set('')
    el.addEventListener('mouseover', over)
    el.addEventListener('mouseleave', leave)
    return () => {
      set('')
      el.removeEventListener('mouseover', over)
      el.removeEventListener('mouseleave', leave)
    }
  }, [doc.id])

  // Reading position: reopening a paper returns to the sentence last at the top of the view.
  // Debounces `readPos` (`elementsFromPoint` hit-testing) and `localStorage` writes to 250ms
  // after scrolling pauses so 60–120fps scrolling never triggers forced layout thrashing.
  const pinned = useRef<ReturnType<typeof loadPos>>(null)
  const anchor = useRef<ReturnType<typeof loadPos>>(null)
  const progressBarRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = root.current
    const main = el?.closest<HTMLElement>('.split-scroll-pane, .main')
    if (!el || !main) return
    const id = doc.id
    const latestBm = latestBookmark(loadBookmarks(id))
    const bmPos = latestBm ? { s: latestBm.key, dy: 120 } : null
    const pos = bmPos ?? loadPos(id)
    pinned.current = pos
    if (!pos || !applyPos(main, el, pos)) {
      pinned.current = null
      main.scrollTop = 0
    } else if (latestBm) {
      const bmEl = el.querySelector<HTMLElement>(`.s[data-s="${CSS.escape(latestBm.key)}"]`)
      if (bmEl) {
        bmEl.classList.add('bm-flash')
        window.setTimeout(() => bmEl.classList.remove('bm-flash'), 1100)
      }
    }
    anchor.current = pinned.current
    let saveTimer = 0
    let progRaf = 0
    const paintProgress = () => {
      progRaf = 0
      const bar = progressBarRef.current
      if (!bar) return
      const maxScroll = main.scrollHeight - main.clientHeight
      const ratio = maxScroll > 40 ? Math.min(1, Math.max(0, main.scrollTop / maxScroll)) : 0
      bar.style.transform = `scaleX(${ratio.toFixed(4)})`
      bar.style.opacity = ratio > 0.005 ? '1' : '0'
      if (maxScroll > 40) onProgressRef.current?.(ratio)
    }
    paintProgress()
    const savePos = () => {
      saveTimer = 0
      if (pinned.current) return
      const p = readPos(main, el)
      anchor.current = p ?? null
      if (p) localStorage.setItem(posKey(id), JSON.stringify(p))
      else if (p === null) localStorage.removeItem(posKey(id))
    }
    const scroll = () => {
      if (!progRaf) progRaf = requestAnimationFrame(paintProgress)
      if (pinned.current) return
      if (saveTimer) window.clearTimeout(saveTimer)
      saveTimer = window.setTimeout(savePos, 250)
    }
    // Images have no reserved height, so loading one above the pinned sentence would push it down.
    const resized = new ResizeObserver(() => {
      if (pinned.current) applyPos(main, el, pinned.current)
      if (!progRaf) progRaf = requestAnimationFrame(paintProgress)
    })
    resized.observe(el)
    const release = () => {
      pinned.current = null
      resized.disconnect()
    }
    main.addEventListener('scroll', scroll, { passive: true })
    main.addEventListener('wheel', release, { passive: true })
    main.addEventListener('pointerdown', release)
    window.addEventListener('keydown', release, true)
    return () => {
      if (saveTimer) window.clearTimeout(saveTimer)
      if (progRaf) cancelAnimationFrame(progRaf)
      resized.disconnect()
      main.removeEventListener('scroll', scroll)
      main.removeEventListener('wheel', release)
      main.removeEventListener('pointerdown', release)
      window.removeEventListener('keydown', release, true)
    }
  }, [doc])
  useLayoutEffect(() => {
    const el = root.current
    const main = el?.closest<HTMLElement>('.split-scroll-pane, .main')
    const pos = pinned.current ?? anchor.current
    if (el && main && pos) applyPos(main, el, pos)
    // Only a translation update, swap, column or text size change re-anchors; doc changes are handled above.
  }, [tr, swapped, cols, zoom])

  const [finding, setFinding] = useState(false)
  const [findFocus, setFindFocus] = useState(0)
  const [lightbox, setLightbox] = useState<{ images: string[]; index: number } | null>(null)
  const [annPop, setAnnPop] = useState<{ ids: string[]; activeId: string; x: number; y: number; above: boolean } | null>(null)
  const [deletingAnn, setDeletingAnn] = useState(false)
  const annPopRef = useRef<HTMLDivElement>(null)
  const onZoomImage = useCallback((images: string[], index: number) => {
    setLightbox({ images, index })
  }, [])
  const popAnnotations = useMemo(() => {
    if (!annPop) return []
    const byId = new Map(annotations.map(a => [a.id, a]))
    return annPop.ids.map(id => byId.get(id)).filter((a): a is Annotation => !!a)
  }, [annPop, annotations])
  const activeAnn = useMemo(
    () => (annPop ? popAnnotations.find(a => a.id === annPop.activeId) ?? popAnnotations[0] ?? null : null),
    [annPop, popAnnotations]
  )
  useEffect(() => {
    if (annPop && !activeAnn) setAnnPop(null)
  }, [annPop, activeAnn])
  useEffect(() => {
    setAnnPop(null)
  }, [doc.id])

  const openAnnPopup = useCallback((ids: string[], anchor: HTMLElement) => {
    const uniq = Array.from(new Set(ids.filter(Boolean)))
    if (!uniq.length) return
    const r = anchor.getBoundingClientRect()
    const vw = document.documentElement.clientWidth
    const half = 170
    const x = Math.round(Math.min(Math.max(r.left + r.width / 2, half + 12), Math.max(half + 12, vw - half - 12)))
    const above = r.top > 250
    const y = Math.round(above ? r.top - 10 : r.bottom + 10)
    setAnnPop({ ids: uniq, activeId: uniq[0]!, x, y, above })
  }, [])

  const onClickAnnotation = useCallback(
    (id: string, anchor: HTMLElement) => openAnnPopup([id], anchor),
    [openAnnPopup]
  )

  const returnFromJump = useCallback(() => {
    if (jumpBackY === null) return
    const main = root.current?.closest<HTMLElement>('.split-scroll-pane, .main')
    if (main) {
      pinned.current = null
      main.scrollTo({ top: jumpBackY, behavior: 'smooth' })
    }
    setJumpBackY(null)
  }, [jumpBackY])

  const openAnnInSidebar = useCallback(
    (id: string) => {
      window.getSelection()?.removeAllRanges()
      setAnnPop(null)
      onOpenAnnotationSidebar?.(id)
    },
    [onOpenAnnotationSidebar]
  )

  const removeActiveAnn = useCallback(async () => {
    if (!activeAnn || deletingAnn) return
    setDeletingAnn(true)
    try {
      const removedId = activeAnn.id
      await onDeleteAnnotation?.(removedId)
      setAnnPop(prev => {
        if (!prev) return null
        const remaining = prev.ids.filter(id => id !== removedId)
        return remaining.length ? { ...prev, ids: remaining, activeId: remaining[0]! } : null
      })
    } finally {
      setDeletingAnn(false)
    }
  }, [activeAnn, deletingAnn, onDeleteAnnotation])

  useEffect(() => {
    if (!annPop) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (annPopRef.current?.contains(target)) return
      if (target?.closest('[data-ann-id], [data-ann-badge]')) return
      setAnnPop(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAnnPop(null)
        return
      }
      if ((e.key === 'Backspace' || e.key === 'Delete') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = (document.activeElement as HTMLElement | null)?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || (document.activeElement as HTMLElement | null)?.isContentEditable) {
          return
        }
        e.preventDefault()
        void removeActiveAnn()
      }
    }
    const main = root.current?.closest<HTMLElement>('.split-scroll-pane, .main')
    const onScroll = () => setAnnPop(null)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    main?.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
      main?.removeEventListener('scroll', onScroll)
    }
  }, [annPop, removeActiveAnn])
  const findContent = useMemo(() => ({}), [doc, tr, swapped, cols])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (pane !== 'right' && matchesKey(e, 'findInPaper')) {
        e.preventDefault()
        setFinding(true)
        setFindFocus(n => n + 1)
      } else if (pane !== 'right' && modKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'd') {
        const tag = (document.activeElement as HTMLElement | null)?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA') return
        const targetKey = hoveredKeyRef.current || anchor.current?.s
        if (targetKey) {
          e.preventDefault()
          toggleBookmark(targetKey)
        }
      } else if (
        jumpBackY !== null &&
        ((modKey(e) && !e.shiftKey && !e.altKey && e.key === '[') ||
          (e.altKey && !e.metaKey && !e.ctrlKey && e.key === 'ArrowLeft'))
      ) {
        const tag = (document.activeElement as HTMLElement | null)?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA') return
        e.preventDefault()
        returnFromJump()
      }
    }
    const onBookmarkEvent = (ev: Event) => {
      if (pane === 'right') return
      const k = (ev as CustomEvent<string>).detail
      if (k) toggleBookmark(k)
    }
    window.addEventListener('keydown', key)
    window.addEventListener('readdikulus:toggle-bookmark', onBookmarkEvent)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('readdikulus:toggle-bookmark', onBookmarkEvent)
    }
  }, [pane, toggleBookmark, jumpBackY, returnFromJump])

  // Report the section the view is in (breadcrumb, outline highlight): the last heading above
  // a line near the top, found by binary search over the cached heading rows.
  useEffect(() => {
    const el = root.current
    const main = el?.closest<HTMLElement>('.split-scroll-pane, .main')
    if (!el || !main || pane === 'right') return
    let heads: HTMLElement[] = []
    let timer = 0
    const compute = () => {
      timer = 0
      if (!heads.length || !heads[0]!.isConnected) heads = Array.from(el.querySelectorAll<HTMLElement>('.row.heading[data-block-index]'))
      if (!heads.length) return
      const line = main.getBoundingClientRect().top + 120
      let lo = 0
      let hi = heads.length - 1
      let ans = 0
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        if (heads[mid]!.getBoundingClientRect().top <= line) {
          ans = mid
          lo = mid + 1
        } else hi = mid - 1
      }
      const idx = Number(heads[ans]!.dataset.blockIndex)
      if (Number.isFinite(idx)) onActiveBlockRef.current?.(idx)
    }
    compute()
    const onScroll = () => {
      if (!timer) timer = window.setTimeout(compute, 120)
    }
    main.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      if (timer) window.clearTimeout(timer)
      main.removeEventListener('scroll', onScroll)
    }
  }, [doc, tr, pane])

  // Jump to an annotation, `sentence:<unitId>:<idx>` (⌘K search), `ref:<label>` (AI grounded citation chip),
  // or `block:<index>` (outline, breadcrumb, go to symbol).
  useEffect(() => {
    if (!jumpTo || !root.current) return
    if (jumpTo.id.startsWith('block:')) {
      // A deliberate jump wins over restoring the saved reading spot as images load.
      pinned.current = null
      const target = root.current.querySelector<HTMLElement>(`[data-block-index="${CSS.escape(jumpTo.id.slice('block:'.length))}"]`)
      if (!target) return
      const main = root.current.closest<HTMLElement>('.split-scroll-pane, .main')
      if (main) {
        const originY = main.scrollTop
        setJumpBackY(prev => (prev === null ? originY : prev))
        const top = target.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop - 24
        main.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
      }
      target.classList.remove('ref-flash')
      void target.offsetWidth
      target.classList.add('ref-flash')
      const timer = window.setTimeout(() => target.classList.remove('ref-flash'), 1200)
      return () => window.clearTimeout(timer)
    }
    if (jumpTo.id.startsWith('sentence:')) {
      jumpToSentence(jumpTo.id.slice('sentence:'.length))
      return
    }
    if (jumpTo.id.startsWith('ref:')) {
      const label = jumpTo.id.slice('ref:'.length)
      const hit = resolveGroundedCitation(label, refIndex)
      let target: HTMLElement | null = null
      if (hit?.blockIndex !== undefined) {
        target = root.current.querySelector<HTMLElement>(`[data-block-index="${hit.blockIndex}"]`)
      } else if (hit?.refNum !== undefined) {
        target = root.current.querySelector<HTMLElement>(`[data-ref-entry="${hit.refNum}"]`)
      }
      if (!target) return
      const main = root.current.closest<HTMLElement>('.split-scroll-pane, .main')
      if (main) {
        const originY = main.scrollTop
        setJumpBackY(prev => (prev === null ? originY : prev))
      }
      target.scrollIntoView({ behavior: 'smooth', block: 'center' })
      target.classList.remove('ref-flash')
      void target.offsetWidth
      target.classList.add('ref-flash')
      const timer = window.setTimeout(() => target?.classList.remove('ref-flash'), 1200)
      return () => window.clearTimeout(timer)
    }
    const mark = root.current.querySelector<HTMLElement>(`[data-ann-id="${CSS.escape(jumpTo.id)}"]`)
    const sentenceKey = annMap.targetKey.get(jumpTo.id)
    const target = mark ?? (sentenceKey ? root.current.querySelector<HTMLElement>(`.en [data-s="${CSS.escape(sentenceKey)}"]`) : null)
    if (!target) return
    target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    target.classList.add('ann-flash')
    const timer = window.setTimeout(() => target.classList.remove('ann-flash'), 1200)
    return () => window.clearTimeout(timer)
  }, [jumpTo, annMap, jumpToSentence, refIndex])

  const handleClick = (e: React.MouseEvent) => {
    if (e.altKey) {
      const s = (e.target as HTMLElement).closest<HTMLElement>('.s[data-s]')
      if (s?.dataset.s) {
        e.preventDefault()
        e.stopPropagation()
        toggleBookmark(s.dataset.s)
        return
      }
    }
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) return
    const extLink = (e.target as HTMLElement).closest<HTMLElement>('a.ext-link[data-href]')
    if (extLink?.dataset.href) {
      e.preventDefault()
      e.stopPropagation()
      void api.openExternalUrl(extLink.dataset.href).catch(() => {})
      return
    }
    const pendingEl = (e.target as HTMLElement).closest<HTMLElement>('.pending[data-retry-unit]')
    if (pendingEl?.dataset.retryUnit && onRetryUnit) {
      e.preventDefault()
      e.stopPropagation()
      const uid = Number(pendingEl.dataset.retryUnit)
      if (!Number.isNaN(uid) && !pendingEl.classList.contains('retrying')) {
        pendingEl.classList.add('retrying')
        void Promise.resolve(onRetryUnit(uid)).finally(() => pendingEl.classList.remove('retrying'))
      }
      return
    }
    const flashJumpTarget = (target: HTMLElement | null) => {
      if (!target) return
      const main = root.current?.closest<HTMLElement>('.split-scroll-pane, .main')
      if (main) {
        const originY = main.scrollTop
        // Turn on the jump-back flag keeping the original pre-jump scroll position.
        setJumpBackY(prev => (prev === null ? originY : prev))
      }
      target.scrollIntoView({ behavior: 'smooth', block: 'center' })
      target.classList.remove('ref-flash')
      void target.offsetWidth
      target.classList.add('ref-flash')
      if (refFlashTimer.current !== null) window.clearTimeout(refFlashTimer.current)
      refFlashTimer.current = window.setTimeout(() => {
        target.classList.remove('ref-flash')
        refFlashTimer.current = null
      }, 1050)
    }
    const intLink = (e.target as HTMLElement).closest<HTMLElement>('a.int-link')
    if (intLink) {
      e.preventDefault()
      e.stopPropagation()
      let target: HTMLElement | null = null
      const anchor = intLink.dataset.anchor
      if (anchor) {
        if (anchor.startsWith('ref-')) {
          target = root.current?.querySelector<HTMLElement>(`[data-ref-entry="${CSS.escape(anchor.slice(4))}"]`) ?? null
        }
        if (!target && doc.anchors && anchor in doc.anchors) {
          const idx = doc.anchors[anchor]
          target = root.current?.querySelector<HTMLElement>(`[data-block-index="${idx}"]`) ?? null
        }
      }
      if (!target && intLink.dataset.block) {
        target = root.current?.querySelector<HTMLElement>(`[data-block-index="${CSS.escape(intLink.dataset.block)}"]`) ?? null
      }
      flashJumpTarget(target)
      return
    }
    const cite = (e.target as HTMLElement).closest<HTMLElement>('.cite-link[data-ref]')
    if (cite?.dataset.ref) {
      e.preventDefault()
      e.stopPropagation()
      const target = root.current?.querySelector<HTMLElement>(`[data-ref-entry="${CSS.escape(cite.dataset.ref)}"]`) ?? null
      flashJumpTarget(target)
      return
    }
    const mark = (e.target as HTMLElement).closest<HTMLElement>('[data-ann-id]')
    if (mark?.dataset.annId) {
      // Collect all nested/overlapping annotation marks under the clicked point (innermost first).
      const ids: string[] = []
      let cur: HTMLElement | null = mark
      while (cur && !cur.classList.contains('s')) {
        if (cur.dataset.annId) ids.push(cur.dataset.annId)
        cur = cur.parentElement
      }
      openAnnPopup(ids, mark)
    }
  }

  const handleDoubleClick = (e: React.MouseEvent) => {
    const mark = (e.target as HTMLElement).closest<HTMLElement>('[data-ann-id]')
    if (mark?.dataset.annId) {
      e.preventDefault()
      e.stopPropagation()
      openAnnInSidebar(mark.dataset.annId)
    }
  }

  return (
    <div
      className={`reader${swapped ? ' swapped' : ''}${cols === 'both' ? '' : ` only-${cols}`}${pane !== 'single' ? ' in-split-pane' : ''}`}
      ref={root}
      style={{ '--split': split, '--zoom': zoom } as React.CSSProperties}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
    >
      <div className="reader-progress-track" aria-hidden="true">
        <div ref={progressBarRef} className="reader-progress-bar" />
      </div>
      {finding && <FindBar root={root} content={findContent} paper={doc.id} focus={findFocus} onClose={() => setFinding(false)} />}
      <HoverPreview root={root} refIndex={refIndex} />
      <GlossaryTerms root={root} docId={doc.id} lang={lang} layoutKey={`${cols}:${zoom}:${swapped}`} />
      {cols === 'both' && <div
        className="col-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label={t('Column widths')}
        title={t('Drag to resize the columns · double-click to split evenly')}
        onPointerDown={resize}
        onDoubleClick={() => {
          localStorage.setItem('openpaper.split', '0.5')
          setSplit(0.5)
        }}
      />}
      <div className="cols-head">
        <span className="en">{t('Original')}</span>
        {cols === 'both' && onSwap && (
          <button
            type="button"
            className="cols-swap-btn"
            onClick={e => {
              e.stopPropagation()
              onSwap()
            }}
            title={swapped ? t('Put the original on the left') : t('Put the translation on the left')}
            aria-label={swapped ? t('Put the original on the left') : t('Put the translation on the left')}
          >
            ⇄
          </button>
        )}
        <span className="tr">{trLabel}</span>
      </div>
      {resources.length > 0 && (
        <div className="paper-resources" aria-label={t('Paper resources')}>
          {resources.map(r => (
            <button
              key={r.url}
              type="button"
              className={`res-badge kind-${r.kind}`}
              onClick={e => {
                e.stopPropagation()
                void api.openExternalUrl(r.url).catch(() => {})
              }}
              title={r.url}
            >
              <span className="res-badge-kind">
                {r.kind === 'github'
                  ? 'GitHub'
                  : r.kind === 'huggingface'
                    ? 'HF'
                    : r.kind === 'openreview'
                      ? 'OpenReview'
                      : 'Project'}
              </span>
              <span className="res-badge-label">{r.label}</span>
              <span aria-hidden="true">↗</span>
            </button>
          ))}
        </div>
      )}
      {doc.blocks.map((block, i) => (
        <TrSlice
          key={i}
          block={block}
          blockIndex={i}
          math={doc.math}
          tr={tr}
          lang={lang}
          annMap={annMap}
          refIndex={refIndex}
          bookmarkedKeys={bookmarkedKeys}
          cols={cols}
          onToggleBookmark={toggleBookmark}
          onClickAnnotation={onClickAnnotation}
          onDoubleClickAnnotation={openAnnInSidebar}
          onZoomImage={onZoomImage}
        />
      ))}
      {jumpBackY !== null && (
        <div className="jump-back-bar">
          <button
            type="button"
            className="jump-back-btn"
            onClick={e => {
              e.stopPropagation()
              returnFromJump()
            }}
            title={t('Return to previous position ({shortcut})', { shortcut: shortcut('[') })}
            aria-label={t('Return to previous position ({shortcut})', { shortcut: shortcut('[') })}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9.5 3.5 5 8l4.5 4.5" />
              <path d="M5.5 8h6.5" />
            </svg>
            <span>{t('Back to spot')}</span>
          </button>
        </div>
      )}
      {pane === 'single' && (
        <EdgeToc
          rootRef={root}
          docId={doc.id}
          tocItems={tocItems}
          bookmarks={bookmarks}
          annOpen={annOpen}
          onJumpHeading={jumpToHeading}
          onJumpSentence={jumpToSentence}
          onRemoveBookmark={removeBookmark}
        />
      )}
      {annPop && activeAnn && (
        <div
          ref={annPopRef}
          className={`ann-pop${annPop.above ? ' above' : ' below'}`}
          style={{ left: annPop.x, top: annPop.y, '--ann-color': activeAnn.color } as React.CSSProperties}
          role="dialog"
          aria-label={t('Annotation details')}
          onClick={e => e.stopPropagation()}
          onDoubleClick={e => e.stopPropagation()}
        >
          <div className="ann-pop-head">
            <span className="ann-pop-dot" aria-hidden="true" />
            <span className="ann-pop-kind">{annotationTypeLabel(activeAnn.annotationType)}</span>
            {activeAnn.pageLabel && <span className="ann-pop-page">p. {activeAnn.pageLabel}</span>}
            {popAnnotations.length > 1 && (
              <div className="ann-pop-layers" role="tablist" aria-label={t('Overlapping annotations')}>
                {popAnnotations.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={item.id === activeAnn.id}
                    className={`ann-pop-layer${item.id === activeAnn.id ? ' on' : ''}`}
                    style={{ '--ann-color': item.color } as React.CSSProperties}
                    title={annotationTypeLabel(item.annotationType)}
                    onClick={() => setAnnPop(prev => (prev ? { ...prev, activeId: item.id } : null))}
                  >
                    {item.annotationType === 'underline' ? 'U' : 'H'}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              className="ann-pop-close"
              onClick={() => setAnnPop(null)}
              aria-label={t('Close')}
            >
              ✕
            </button>
          </div>
          {onUpdateAnnotation && (
            <div className="ann-pop-style">
              {(activeAnn.annotationType === 'highlight' || activeAnn.annotationType === 'underline') && (
                <div className="ann-type-switch" role="group" aria-label={t('Annotation style')}>
                  <button
                    type="button"
                    className={activeAnn.annotationType === 'highlight' ? 'on' : ''}
                    onClick={() =>
                      activeAnn.annotationType !== 'highlight' &&
                      void onUpdateAnnotation(activeAnn.id, { annotationType: 'highlight' })
                    }
                  >
                    {t('Highlight')}
                  </button>
                  <button
                    type="button"
                    className={activeAnn.annotationType === 'underline' ? 'on' : ''}
                    onClick={() =>
                      activeAnn.annotationType !== 'underline' &&
                      void onUpdateAnnotation(activeAnn.id, { annotationType: 'underline' })
                    }
                  >
                    {t('Underline')}
                  </button>
                </div>
              )}
              <div className="ann-pop-swatches">
                {ZOTERO_COLORS.map(c => (
                  <button
                    key={c.hex}
                    type="button"
                    className={`ann-swatch${activeAnn.color.toLowerCase() === c.hex ? ' on' : ''}`}
                    style={{ background: c.hex }}
                    title={t(c.name)}
                    aria-label={t(c.name)}
                    onClick={() =>
                      activeAnn.color.toLowerCase() !== c.hex &&
                      void onUpdateAnnotation(activeAnn.id, { color: c.hex })
                    }
                  />
                ))}
              </div>
            </div>
          )}
          {activeAnn.text && <blockquote className="ann-pop-quote">{activeAnn.text}</blockquote>}
          <div className={`ann-pop-note${activeAnn.comment ? '' : ' empty'}`}>
            {activeAnn.comment || t('No note added')}
          </div>
          {activeAnn.tags.length > 0 && (
            <div className="ann-pop-tags">
              {activeAnn.tags.map(tag => (
                <span key={tag} className="ann-tag">
                  #{tag}
                </span>
              ))}
            </div>
          )}
          <div className="ann-pop-foot">
            <button
              type="button"
              className="ann-pop-open"
              onClick={() => openAnnInSidebar(activeAnn.id)}
              title={t('Double-click the annotation to open the sidebar')}
            >
              {t('Open in sidebar')}
            </button>
            <button
              type="button"
              className="ann-pop-del"
              disabled={deletingAnn}
              onClick={() => void removeActiveAnn()}
              title={t('Delete (⌫)')}
            >
              {t('Delete')} <kbd className="ann-pop-kbd">⌫</kbd>
            </button>
          </div>
        </div>
      )}
      {lightbox && (
        <FigureLightbox
          images={lightbox.images}
          index={lightbox.index}
          onChange={index => setLightbox(lb => (lb ? { ...lb, index } : null))}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  )
}
