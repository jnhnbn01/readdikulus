import { Blank } from './Blank'
import { FirstPage } from './FirstPage'
import { AreaPicture } from './AreaPicture'
import { Glyph, type GlyphName } from './Glyph'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { api, errorText, type Annotation, type AnnotationPosition, type AnnotationType, type Doc, type Lang, type UpdateAnnotationInput, type ZoteroCollection, type ZoteroItem, type ZoteroLink } from './api'
import { AutoEntry, useAutoHighlight, type AutoPoint } from './AutoHighlight'
import { Making } from './GuidePanel'
import { guides } from './aids'
import { CollapsibleCollectionPicker } from './Zotero'
import { CheckIcon, CloseIcon } from './Icons'
import { t, tError, useT } from './i18n'
import { editOf, enqueueOfflineOp, inOrder, isNetworkError } from './offlineQueue'
import { TagInput } from './TagInput'
import { inline } from './render'
import { showMarginNotes, useMarginNotes } from './marginNotes'
import { ColorPicker } from './ColorPicker'
import { colorsFor, ZOTERO_COLORS } from './markColors'

export type SentenceHighlight = {
  annotation: Annotation
  start: number
  end: number
}

export type DocAnnotationMap = {
  /** Keyed by `${unitId}:${sentenceIndex}` -> inline text highlight/underline ranges. */
  bySentence: Map<string, SentenceHighlight[]>
  /** Keyed by unitId -> non-text or anchored badge annotations (notes, ink, image, text). */
  byUnit: Map<number, Annotation[]>
  /** Keyed by annotation.id -> `${unitId}:${sentenceIndex}` target for jump-to-passage. */
  targetKey: Map<string, string>
}

/** Strips math placeholders and collapses whitespace/punctuation into a normalized string + index map. */
function normalizeWithMap(raw: string): { norm: string; map: number[] } {
  const chars: string[] = []
  const map: number[] = []
  let inMath = false
  let prevSpace = true
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!
    if (ch === '⟦') {
      inMath = true
      continue
    }
    if (ch === '⟧') {
      inMath = false
      continue
    }
    if (inMath) continue
    if (/[\p{L}\p{N}]/u.test(ch)) {
      chars.push(ch.toLowerCase())
      map.push(i)
      prevSpace = false
    } else if (!prevSpace) {
      chars.push(' ')
      map.push(i)
      prevSpace = true
    }
  }
  while (chars.length && chars[chars.length - 1] === ' ') {
    chars.pop()
    map.pop()
  }
  return { norm: chars.join(''), map }
}

function normalizePlain(s: string): string {
  return normalizeWithMap(s).norm
}

type FlatSentence = {
  unitId: number
  sentenceIndex: number
  key: string
  raw: string
  norm: string
  map: number[]
}

/** A place in one sentence that an annotation's text was found at. */
type Found = { key: string; start: number; end: number }
/** A paper's sentences made ready for matching, and where texts were found in them: every new mark asks again. */
type Flat = { sentences: FlatSentence[]; byKey: Map<string, FlatSentence>; found: Map<string, Found[]> }
const flats = new WeakMap<Doc, Flat>()

function flatten(doc: Doc): Flat {
  let flat = flats.get(doc)
  if (!flat) {
    const sentences = flattenDoc(doc)
    flat = { sentences, byKey: new Map(sentences.map(f => [f.key, f])), found: new Map() }
    flats.set(doc, flat)
  }
  return flat
}

function flattenDoc(doc: Doc): FlatSentence[] {
  const out: FlatSentence[] = []
  const pushUnit = (unit: { id: number; sentences: string[] }) => {
    unit.sentences.forEach((raw, sentenceIndex) => {
      if (!raw) return
      const { norm, map } = normalizeWithMap(raw)
      out.push({
        unitId: unit.id,
        sentenceIndex,
        key: `${unit.id}:${sentenceIndex}`,
        raw,
        norm,
        map,
      })
    })
  }
  for (const b of doc.blocks) {
    if (b.kind === 'heading' || b.kind === 'para') pushUnit(b.unit)
    else if ((b.kind === 'figure' || b.kind === 'table') && b.caption) pushUnit(b.caption)
  }
  return out
}

/**
 * Matches Zotero & local annotations onto OpenPaper's structured units/sentences so highlights and
 * underlines appear inline and notes/ink/image annotations anchor beside the right paragraph.
 */
export function matchAnnotationsToDoc(doc: Doc, annotations: Annotation[]): DocAnnotationMap {
  // The PDF and the translation beside it ask for the same.
  const last = matched.get(annotations)
  if (last?.doc === doc) return last.map
  const map = matchAnnotations(doc, annotations)
  matched.set(annotations, { doc, map })
  return map
}
const matched = new WeakMap<Annotation[], { doc: Doc; map: DocAnnotationMap }>()

function matchAnnotations(doc: Doc, annotations: Annotation[]): DocAnnotationMap {
  const bySentence = new Map<string, SentenceHighlight[]>()
  const byUnit = new Map<number, Annotation[]>()
  const targetKey = new Map<string, string>()
  if (!annotations.length) return { bySentence, byUnit, targetKey }

  const { sentences: flat, byKey, found } = flatten(doc)

  const addSentenceHl = (key: string, hl: SentenceHighlight) => {
    const arr = bySentence.get(key) ?? []
    arr.push(hl)
    bySentence.set(key, arr)
    if (!targetKey.has(hl.annotation.id)) targetKey.set(hl.annotation.id, key)
  }
  const addUnitBadge = (unitId: number, sentenceKey: string, ann: Annotation) => {
    const arr = byUnit.get(unitId) ?? []
    arr.push(ann)
    byUnit.set(unitId, arr)
    if (!targetKey.has(ann.id)) targetKey.set(ann.id, sentenceKey)
  }

  /** Marks the sentences holding the annotation's text; false when nothing in the paper resembles it. */
  const markByText = (ann: Annotation): boolean => {
    let at = found.get(ann.text)
    if (!at) found.set(ann.text, (at = findText(ann.text)))
    for (const { key, start, end } of at) addSentenceHl(key, { annotation: ann, start, end })
    return at.length > 0
  }
  const findText = (text: string): Found[] => {
    const q = normalizePlain(text)
    if (q.length < 2) return []
    // Single-sentence exact normalized substring match.
    for (const s of flat) {
      const at = s.norm.indexOf(q)
      if (at >= 0) {
        const start = s.map[at] ?? 0
        const endIdx = at + q.length - 1
        const end = (s.map[endIdx] ?? sentEnd(s.raw)) + 1
        return [{ key: s.key, start, end: Math.min(end, s.raw.length) }]
      }
    }
    // Multi-sentence or slightly differing PDF text: find sentence(s) containing prefix/suffix or high token overlap.
    const words = q.split(' ').filter(w => w.length >= 3)
    if (words.length >= 2) {
      const probe = words.slice(0, Math.min(6, words.length)).join(' ')
      for (let i = 0; i < flat.length; i++) {
        const s = flat[i]!
        const at = s.norm.indexOf(probe)
        if (at >= 0) {
          const start = s.map[at] ?? 0
          const out: Found[] = [{ key: s.key, start, end: s.raw.length }]
          // If the highlight continues into the next sentence, highlight it too.
          const tail = words.slice(-Math.min(4, words.length)).join(' ')
          if (!s.norm.includes(tail) && i + 1 < flat.length) {
            const next = flat[i + 1]!
            const tAt = next.norm.indexOf(tail)
            if (tAt >= 0) {
              const end = (next.map[tAt + tail.length - 1] ?? next.raw.length - 1) + 1
              out.push({ key: next.key, start: 0, end: Math.min(end, next.raw.length) })
            }
          }
          return out
        }
      }
      // Fallback: best token overlap sentence.
      let best: FlatSentence | null = null
      let bestScore = 0
      for (const s of flat) {
        let hits = 0
        for (const w of words) if (s.norm.includes(w)) hits++
        const score = hits / words.length
        if (score >= 0.65 && score > bestScore) {
          bestScore = score
          best = s
        }
      }
      if (best) return [{ key: best.key, start: 0, end: best.raw.length }]
    }
    return []
  }

  for (const ann of annotations) {
    const isTextMark = ann.annotationType === 'highlight' || ann.annotationType === 'underline'

    // 1. Direct OpenPaper anchor (exact match for annotations created inside OpenPaper).
    if (ann.anchor) {
      const key = `${ann.anchor.unitId}:${ann.anchor.sentenceIndex}`
      const sent = byKey.get(key)
      if (sent) {
        if (isTextMark) {
          // Prefer exact normalized substring match within the anchored sentence so inline math
          // (`⟦M0⟧`) and Markdown formatting (`**bold**`) never shift highlight offsets.
          const q = normalizePlain(ann.text)
          if (q.length >= 2) {
            let bestAt = -1
            let bestDist = Infinity
            let from = 0
            while (from <= sent.norm.length - q.length) {
              const at = sent.norm.indexOf(q, from)
              if (at < 0) break
              const mapped = sent.map[at] ?? 0
              const dist = Math.abs(mapped - ann.anchor.startOffset)
              if (dist < bestDist) {
                bestDist = dist
                bestAt = at
              }
              from = at + 1
            }
            if (bestAt >= 0) {
              const start = sent.map[bestAt] ?? 0
              const end = (sent.map[bestAt + q.length - 1] ?? sentEnd(sent.raw)) + 1
              if (end > start) {
                addSentenceHl(key, { annotation: ann, start, end: Math.min(end, sent.raw.length) })
                continue
              }
            }
          }
          // The text isn't in that sentence as it stands (it runs into the next one, holds a formula, or
          // the paper was fetched again and its paragraphs moved): look for it in the whole paper first,
          // and only then mark the stored offsets.
          if (normalizePlain(ann.text).length >= 12 && markByText(ann)) continue
          const start = Math.max(0, Math.min(ann.anchor.startOffset, sent.raw.length))
          const end = Math.max(start, Math.min(ann.anchor.endOffset, sent.raw.length))
          if (end > start) {
            addSentenceHl(key, { annotation: ann, start, end })
            continue
          }
        } else {
          addUnitBadge(sent.unitId, key, ann)
          continue
        }
      }
    }

    // 2. Match Zotero highlight / underline text against sentences.
    if (isTextMark && ann.text.trim() && markByText(ann)) continue

    // 3. Anchor note / text / ink / image annotations using `contextHint` or `text`.
    const probe = normalizePlain(ann.contextHint || ann.text)
    if (probe.length >= 4) {
      const words = probe.split(' ').filter(w => w.length >= 3)
      if (words.length >= 2) {
        let best: FlatSentence | null = null
        let bestHits = 0
        for (const s of flat) {
          let hits = 0
          for (const w of words) if (s.norm.includes(w)) hits++
          if (hits > bestHits) {
            bestHits = hits
            best = s
          }
        }
        if (best && bestHits >= Math.min(2, words.length)) {
          addUnitBadge(best.unitId, best.key, ann)
        }
      }
    }
  }

  return { bySentence, byUnit, targetKey }
}

function sentEnd(s: string): number {
  return Math.max(0, s.length - 1)
}

/**
 * Computes a raw-index -> rendered-visible-offset table matching `inline()` in `render.ts`, where
 * matched inline Markdown delimiters (`` ` ``, `***`, `**`, `*`) occupy 0 visible characters and
 * each `⟦M<n>⟧` math token occupies 1 atomic visible unit (matching its `<span class="katex">`).
 */
function buildRawToVisMap(raw: string, math: string[]): number[] {
  const n = raw.length
  const hidden = new Uint8Array(n)
  const inCode = new Uint8Array(n)

  // 1. Math placeholders: keep first char as the 1-slot atomic token, hide the rest of `⟦M...⟧`.
  const mathRe = /⟦M(\d+)⟧/g
  let m: RegExpExecArray | null
  while ((m = mathRe.exec(raw))) {
    const idx = Number(m[1])
    if (math[idx] !== undefined) {
      for (let i = m.index + 1; i < m.index + m[0].length; i++) hidden[i] = 1
    }
  }

  // 2. Inline code spans `` `...` `` (hide delimiters and protect inner text from emphasis matching).
  const codeRe = /`([^`\n]+)`/g
  while ((m = codeRe.exec(raw))) {
    hidden[m.index] = 1
    hidden[m.index + m[0].length - 1] = 1
    for (let i = m.index; i < m.index + m[0].length; i++) inCode[i] = 1
  }

  // Mask code spans with spaces when scanning emphasis so `*` inside code is ignored.
  const scanStr = raw
    .split('')
    .map((ch, i) => (inCode[i] ? ' ' : ch))
    .join('')

  const hideEmphasis = (re: RegExp, delimLen: number, hasLeadGroup = false) => {
    let em: RegExpExecArray | null
    while ((em = re.exec(scanStr))) {
      const lead = hasLeadGroup ? (em[1]?.length ?? 0) : 0
      const start = em.index + lead
      const end = em.index + em[0].length
      let overlapsHidden = false
      for (let i = start; i < start + delimLen; i++) if (hidden[i]) overlapsHidden = true
      for (let i = end - delimLen; i < end; i++) if (hidden[i]) overlapsHidden = true
      if (overlapsHidden) continue
      for (let i = start; i < start + delimLen; i++) hidden[i] = 1
      for (let i = end - delimLen; i < end; i++) hidden[i] = 1
    }
  }
  hideEmphasis(/\*\*\*([^\s*\n](?:[^\n]*?[^\s*\n])?)\*\*\*/g, 3)
  hideEmphasis(/\*\*([^\s*\n](?:[^\n]*?[^\s*\n])?)\*\*/g, 2)
  hideEmphasis(/(^|[^*])\*([^\s*\n](?:[^\n]*?[^\s*\n])?)\*(?!\*)/g, 1, true)

  const map = new Array<number>(n + 1)
  let vis = 0
  for (let i = 0; i < n; i++) {
    map[i] = vis
    if (!hidden[i]) vis++
  }
  map[n] = vis
  return map
}

function wrapWithMarks(inner: Node, active: { annotation: Annotation; start: number; end: number }[]): Node {
  const ordered = [...active].sort((x, y) => {
    const tx = x.annotation.annotationType === 'underline' ? 1 : 0
    const ty = y.annotation.annotationType === 'underline' ? 1 : 0
    if (tx !== ty) return tx - ty
    return (y.end - y.start) - (x.end - x.start) || x.annotation.id.localeCompare(y.annotation.id)
  })
  let node: Node = inner
  let ulDepth = 0
  for (let j = ordered.length - 1; j >= 0; j--) {
    const ann = ordered[j]!.annotation
    const isUl = ann.annotationType === 'underline'
    const cls = isUl ? `ann-mark ann-underline${ulDepth > 0 ? ' ann-ul-stacked' : ''}` : 'ann-mark ann-highlight'
    if (isUl) ulDepth += 1
    const hasComment = ann.comment.trim().length > 0 ? ' has-comment' : ''
    const safeColor = /^#[0-9a-f]{6}$/i.test(ann.color) ? ann.color : '#ffd400'
    const safeId = ann.id.replace(/[^a-zA-Z0-9_-]/g, '')
    const mark = document.createElement('mark')
    mark.className = `${cls}${hasComment}`
    mark.setAttribute('data-ann-id', safeId)
    mark.style.setProperty('--ann-color', safeColor)
    mark.appendChild(node)
    node = mark
  }
  return node
}

/**
 * Renders a sentence to HTML (with KaTeX math and intact Markdown bold/italic/code formatting)
 * FIRST, then injects nested `<mark>` spans onto the rendered DOM text & math nodes so highlights
 * and underlines NEVER split or break `**bold**` / `*italic*` / `` `code` `` delimiters.
 */
export function renderAnnotatedSentence(raw: string, math: string[], highlights?: SentenceHighlight[]): string {
  const baseHtml = inline(raw, math)
  if (!highlights || !highlights.length || typeof document === 'undefined') return baseHtml

  const rawToVis = buildRawToVisMap(raw, math)
  const visHighlights = highlights
    .map(h => {
      const s = Math.max(0, Math.min(h.start, raw.length))
      const e = Math.max(s, Math.min(h.end, raw.length))
      return {
        annotation: h.annotation,
        start: rawToVis[s] ?? 0,
        end: rawToVis[e] ?? 0,
      }
    })
    .filter(h => h.end > h.start)

  if (!visHighlights.length) return baseHtml

  const tpl = document.createElement('template')
  tpl.innerHTML = baseHtml

  type Leaf = { kind: 'text'; node: Text; start: number; end: number } | { kind: 'math'; el: Element; start: number; end: number }
  const leaves: Leaf[] = []
  let offset = 0
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node as Text
      const len = t.nodeValue?.length ?? 0
      if (len > 0) {
        leaves.push({ kind: 'text', node: t, start: offset, end: offset + len })
        offset += len
      }
      return
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element
      if (el.classList.contains('katex')) {
        leaves.push({ kind: 'math', el, start: offset, end: offset + 1 })
        offset += 1
        return
      }
      for (const child of Array.from(el.childNodes)) walk(child)
    }
  }
  for (const child of Array.from(tpl.content.childNodes)) walk(child)

  for (const leaf of leaves) {
    const overlapping = visHighlights.filter(h => h.start < leaf.end && h.end > leaf.start)
    if (!overlapping.length) continue
    if (leaf.kind === 'math') {
      const parent = leaf.el.parentNode
      if (!parent) continue
      const placeholder = document.createComment('')
      parent.insertBefore(placeholder, leaf.el)
      const wrapped = wrapWithMarks(leaf.el, overlapping)
      parent.replaceChild(wrapped, placeholder)
      continue
    }
    const text = leaf.node.nodeValue ?? ''
    const pointSet = new Set<number>([leaf.start, leaf.end])
    for (const h of overlapping) {
      pointSet.add(Math.max(leaf.start, h.start))
      pointSet.add(Math.min(leaf.end, h.end))
    }
    const pts = Array.from(pointSet).sort((a, b) => a - b)
    const frag = document.createDocumentFragment()
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!
      const b = pts[i + 1]!
      if (b <= a) continue
      const slice = text.slice(a - leaf.start, b - leaf.start)
      const active = overlapping.filter(h => h.start <= a && h.end >= b)
      const tn = document.createTextNode(slice)
      frag.appendChild(active.length ? wrapWithMarks(tn, active) : tn)
    }
    leaf.node.parentNode?.replaceChild(frag, leaf.node)
  }

  return tpl.innerHTML
}

/** Renders Zotero freehand `ink` strokes as a scaled vector SVG preview. */
export function InkPreview({ position, color }: { position: AnnotationPosition; color: string }) {
  const paths = position.paths
  if (!paths || !paths.length) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const stroke of paths) {
    for (let i = 0; i + 1 < stroke.length; i += 2) {
      const x = stroke[i]!
      const y = stroke[i + 1]!
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  if (!Number.isFinite(minX)) return null
  const pad = 6
  const w = Math.max(20, maxX - minX + pad * 2)
  const h = Math.max(20, maxY - minY + pad * 2)
  const strokeWidth = Math.max(1.2, (position.width ?? 2) * 0.9)
  return (
    <svg className="ann-ink-svg" viewBox={`0 0 ${w} ${h}`} aria-label={t('Handwritten note preview')}>
      {paths.map((stroke, idx) => {
        const pts: string[] = []
        for (let i = 0; i + 1 < stroke.length; i += 2) {
          const x = stroke[i]! - minX + pad
          // Flip PDF bottom-left Y to SVG top-down Y.
          const y = maxY - stroke[i + 1]! + pad
          pts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`)
        }
        return (
          <path
            key={idx}
            d={pts.join(' ')}
            fill="none"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )
      })}
    </svg>
  )
}

export function annotationTypeLabel(type: AnnotationType): string {
  switch (type) {
    case 'highlight':
      return t('Highlight')
    case 'underline':
      return t('Underline')
    case 'note':
      return t('Sticky note')
    case 'text':
      return t('Text box')
    case 'image':
      return t('Area box')
    case 'ink':
      return t('Ink drawing')
  }
}

type Filter = 'all' | 'highlight' | 'underline' | 'note' | 'other' | 'auto'

/** Zotero-compatible annotations and the paper's Zotero details, in the left sidebar. */
function SyncSvg({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13.2 8a5.2 5.2 0 1 1-1.35-3.5" />
      <path d="M13.5 2.5v2.7h-2.7" />
    </svg>
  )
}

function CopySvg({ size = 12.5 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.6" />
      <path d="M10.5 5.5V3.8A1.3 1.3 0 0 0 9.2 2.5H3.8A1.3 1.3 0 0 0 2.5 3.8v5.4a1.3 1.3 0 0 0 1.3 1.3h1.7" />
    </svg>
  )
}

function DownloadSvg({ size = 12.5 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 2.5v7.5M5 7.4 8 10.4l3-3M2.8 12.8h10.4" />
    </svg>
  )
}

function LocateSvg({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="8" r="4.2" />
      <path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2" />
    </svg>
  )
}

function PencilSvg({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11.3 2.3a1.6 1.6 0 0 1 2.3 2.3L5.4 12.8 2.2 13.8l1-3.2 8.1-8.3Z" />
    </svg>
  )
}

function TrashSvg({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.8 4.4h10.4M6 4.4V3.1c0-.5.4-.9.9-.9h2.2c.5 0 .9.4.9.9v1.3M4.4 4.4l.7 8.4c.1.6.5 1 1.1 1h3.6c.6 0 1-.4 1.1-1l.7-8.4" />
    </svg>
  )
}

/** The comment and tags of an annotation being edited. It keeps the text itself, so typing doesn't redraw the list. */
function AnnotationFields({ annotation, onCancel, onSave }: { annotation: Annotation; onCancel: () => void; onSave: (patch: UpdateAnnotationInput) => Promise<void> }) {
  const [comment, setComment] = useState(annotation.comment)
  const [tags, setTags] = useState(annotation.tags)
  return (
    <>
      <textarea value={comment} onChange={e => setComment(e.target.value)} placeholder={t('Add a comment or note…')} rows={3} autoFocus />
      <TagInput value={tags} onChange={setTags} />
      <div className="ann-edit-actions">
        <button type="button" onClick={onCancel} className="ico" title={t('Cancel')} aria-label={t('Cancel')}><Glyph name="close" /></button>
        <button type="button" className="primary ico" onClick={() => void onSave({ comment, tags })} title={t('Save')} aria-label={t('Save')}><Glyph name="check" /></button>
      </div>
    </>
  )
}

/** A new sticky note. Like the other fields here it keeps its own text, so typing doesn't redraw the list;
    `draft` holds it while another tab of the panel is open. */
function NewNoteForm({ draft, onCancel, onAdd }: { draft: React.RefObject<string>; onCancel: () => void; onAdd: (text: string, color: string) => Promise<void> }) {
  const [text, setText] = useState(draft.current)
  const [color, setColor] = useState('#ffd400')
  const write = (next: string) => {
    draft.current = next
    setText(next)
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!text.trim()) return
    await onAdd(text.trim(), color)
    draft.current = ''
  }
  return (
    <form className="ann-composer" onSubmit={e => void submit(e)}>
      <textarea
        value={text}
        onChange={e => write(e.target.value)}
        placeholder={t('Write a Zotero-compatible note…')}
        rows={3}
        autoFocus
      />
      <div className="ann-composer-foot">
        <ColorPicker value={color} onPick={setColor} />
        <div className="ann-composer-btns">
          <button type="button" onClick={onCancel} className="ico" title={t('Cancel')} aria-label={t('Cancel')}><Glyph name="close" /></button>
          <button type="submit" className="primary ico" disabled={!text.trim()} title={t('Save')} aria-label={t('Save')}><Glyph name="check" /></button>
        </div>
      </div>
    </form>
  )
}

/** What the list and the pages show besides the marks, turned on and off here. */
function Switch({ icon, name, on, busy = false, onClick }: { icon: GlyphName; name: string; on: boolean; busy?: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} className={`ann-switch${on ? ' on' : ''}${busy ? ' auto-hl making' : ''}`} onClick={onClick}>
      <Glyph name={icon} size={18} />
      <span>{name}</span>
    </button>
  )
}

export function AnnotationsPanel({
  docId,
  tab,
  doc,
  lang,
  onGoTo,
  onKeep,
  besidePages,
  annotations,
  docTitle = '',
  docSource = '',
  zoteroLink,
  zoteroItem = null,
  zoteroConnected = false,
  collections = [],
  syncing,
  syncNotice,
  syncError,
  selectedId,
  onSelect,
  onJump,
  onAddNote,
  onUpdate,
  onDelete,
  onSaveZoteroItem,
  onSaveDocToZotero,
  onCopyMarkdown,
  onExportMarkdown,
  onSync,
}: {
  docId?: string
  tab: 'annotations' | 'info'
  doc: Doc
  lang: Lang
  /** To a sentence, table or figure of the paper. */
  onGoTo: (target: string) => void
  /** Makes a key sentence of Auto Highlight a mark of the reader's. */
  onKeep: (point: AutoPoint) => void
  /** The paper is shown as its PDF, so memos can be put beside its pages. */
  besidePages: boolean
  annotations: Annotation[]
  docTitle?: string
  docSource?: string
  zoteroLink: ZoteroLink | null
  zoteroItem?: ZoteroItem | null
  zoteroConnected?: boolean
  collections?: ZoteroCollection[]
  syncing: boolean
  syncNotice: string | null
  syncError: string | null
  selectedId: string | null
  onSelect: (id: string | null) => void
  onJump: (id: string) => void
  onAddNote: (comment: string, color: string) => Promise<void>
  onUpdate: (id: string, patch: UpdateAnnotationInput) => Promise<void>
  onDelete: (id: string) => Promise<void>
  onSaveZoteroItem?: (updated: ZoteroItem) => void
  onSaveDocToZotero?: (selectedCols: string[]) => Promise<void>
  onCopyMarkdown?: () => Promise<void> | void
  onExportMarkdown?: () => void
  onSync: () => Promise<void>
}) {
  useT()
  const [filter, setFilter] = useState<Filter>('all')
  const [colorFilter, setColorFilter] = useState<string | null>(null)
  const [addingNote, setAddingNote] = useState(false)
  const margins = useMarginNotes()
  const newNoteDraft = useRef('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [copiedMd, setCopiedMd] = useState(false)
  // Zotero metadata info editor state
  const [infoTitle, setInfoTitle] = useState(zoteroItem?.title ?? docTitle)
  const [infoShortTitle, setInfoShortTitle] = useState(zoteroItem?.shortTitle ?? '')
  const [infoYear, setInfoYear] = useState(zoteroItem?.year ?? '')
  const [infoDoi, setInfoDoi] = useState(zoteroItem?.doi ?? '')
  const [infoUrl, setInfoUrl] = useState(zoteroItem?.url ?? '')
  const [infoTags, setInfoTags] = useState<string[]>(zoteroItem?.tags ?? [])
  const [infoCols, setInfoCols] = useState<Set<string>>(() => new Set(zoteroItem?.collections ?? []))
  const [infoSaving, setInfoSaving] = useState(false)
  const [infoSavedNotice, setInfoSavedNotice] = useState<string | null>(null)
  const [infoError, setInfoError] = useState<string | null>(null)
  const [infoConflict, setInfoConflict] = useState<ZoteroItem | null>(null)
  const [addCols, setAddCols] = useState<Set<string>>(() => new Set())
  const [addingToZotero, setAddingToZotero] = useState(false)

  useEffect(() => {
    setInfoTitle(zoteroItem?.title ?? docTitle)
    setInfoShortTitle(zoteroItem?.shortTitle ?? '')
    setInfoYear(zoteroItem?.year ?? '')
    setInfoDoi(zoteroItem?.doi ?? '')
    setInfoUrl(zoteroItem?.url ?? '')
    setInfoTags(zoteroItem?.tags ?? [])
    setInfoCols(new Set(zoteroItem?.collections ?? []))
    setInfoError(null)
    setInfoConflict(null)
    setInfoSavedNotice(null)
  }, [zoteroItem?.key, zoteroItem?.version, zoteroItem?.title, docTitle])

  const submitInfoSave = async (force = false) => {
    if (!zoteroItem || !infoTitle.trim() || infoSaving) return
    setInfoSaving(true)
    setInfoError(null)
    setInfoConflict(null)
    setInfoSavedNotice(null)
    const patch = editOf(zoteroItem, {
      title: infoTitle.trim(),
      shortTitle: infoShortTitle.trim(),
      year: infoYear.trim(),
      doi: infoDoi.trim(),
      url: infoUrl.trim(),
      tags: infoTags,
      collections: [...infoCols],
      force,
    })
    try {
      const updated = await inOrder(() => api.zoteroUpdateItem(zoteroItem.key, patch))
      onSaveZoteroItem?.(updated)
      setInfoSavedNotice(t('Saved to Zotero'))
      window.setTimeout(() => setInfoSavedNotice(null), 2200)
    } catch (err) {
      const msg = errorText(err)
      if (msg.startsWith('CONFLICT::')) {
        try {
          setInfoConflict(JSON.parse(msg.slice('CONFLICT::'.length)) as ZoteroItem)
        } catch {
          setInfoError(t('This item was modified in Zotero on another device.'))
        }
      } else if (isNetworkError(err)) {
        enqueueOfflineOp({ kind: 'updateItem', itemKey: zoteroItem.key, patch })
        const { was: _, force: __, ...now } = patch
        onSaveZoteroItem?.({ ...zoteroItem, ...now })
        setInfoSavedNotice(t('Saved offline — will sync when reconnected'))
      } else {
        setInfoError(msg)
      }
    } finally {
      setInfoSaving(false)
    }
  }

  const auto = useAutoHighlight(doc, lang)
  const autoOn = auto.on

  const pendingCount = useMemo(
    () => annotations.filter(a => a.syncState === 'pending-create' || a.syncState === 'pending-update').length,
    [annotations]
  )

  // Turned off, there is nothing of it to filter for.
  useEffect(() => {
    if (filter === 'auto' && !autoOn) setFilter('all')
  }, [filter, autoOn])
  const filtered = useMemo(
    () =>
      annotations.filter(a => {
        if (colorFilter && a.color.toLowerCase() !== colorFilter.toLowerCase()) return false
        if (filter === 'auto') return false
        if (filter === 'highlight') return a.annotationType === 'highlight'
        if (filter === 'underline') return a.annotationType === 'underline'
        if (filter === 'note') return a.annotationType === 'note' || a.annotationType === 'text'
        if (filter === 'other') return a.annotationType === 'ink' || a.annotationType === 'image'
        return true
      }),
    [annotations, filter, colorFilter]
  )

  /** The colours there are marks in: the others filter nothing. */
  const used = useMemo(() => new Set([...annotations.map(a => a.color.toLowerCase()), ...(colorFilter ? [colorFilter] : [])]), [annotations, colorFilter])

  /** The reader's marks and, while Auto Highlight is on, its sentences between them, in the order of the paper. */
  const entries = useMemo(() => {
    const mine = filtered.map(a => ({ a, point: null as AutoPoint | null }))
    if (!auto.on || colorFilter || (filter !== 'all' && filter !== 'auto')) return mine
    const order = (key: string | undefined) => {
      const [unit, sentence] = (key ?? '').split(':').map(Number)
      return Number.isFinite(unit) ? unit! * 1000 + (sentence || 0) : null
    }
    const { targetKey } = matchAnnotationsToDoc(doc, annotations)
    const points = [...auto.guide!.points].map(point => ({ point, at: order(point.at.key) ?? 0 })).sort((x, y) => x.at - y.at)
    const out: { a: Annotation | null; point: AutoPoint | null }[] = []
    for (const m of mine) {
      const at = order(targetKey.get(m.a.id))
      while (at !== null && points.length && points[0]!.at <= at) out.push({ a: null, point: points.shift()!.point })
      out.push(m)
    }
    return [...out, ...points.map(p => ({ a: null, point: p.point }))]
  }, [filtered, auto.on, auto.guide, colorFilter, filter, doc, annotations])

  const startEdit = (a: Annotation) => setEditingId(a.id)

  return (
    <aside className="ann-panel" aria-label={t('Annotations')}>
      {tab === 'annotations' && (
        <div className="ann-switches">
          <Switch icon="autoMarker" name="Auto Highlight" on={auto.on} busy={auto.making} onClick={auto.toggle} />
          {besidePages && <Switch icon="marginNote" name={t('Margin notes')} on={margins} onClick={() => showMarginNotes(!margins)} />}
        </div>
      )}
      {tab === 'annotations' && (
        <div className="ann-ide-bar">
          <select
            className="ann-filter-select"
            value={filter}
            onChange={e => setFilter(e.target.value as Filter)}
            aria-label={t('All')}
          >
            <option value="all">{t('All')}</option>
            <option value="highlight">{t('Highlights')}</option>
            <option value="underline">{t('Underlines')}</option>
            <option value="note">{t('Notes')}</option>
            <option value="other">{t('Ink')}</option>
            {auto.on && <option value="auto">Auto Highlight</option>}
          </select>
          <div className="ann-ide-bar-right">
            {zoteroLink && (
              <button
                type="button"
                className={`ann-card-icon-btn${pendingCount > 0 ? ' on' : ''}${syncing ? ' spinning' : ''}`}
                onClick={() => void onSync()}
                disabled={syncing}
                title={
                  syncing
                    ? t('Syncing…')
                    : syncNotice
                      ? syncNotice
                      : pendingCount > 0
                        ? t('{n} unsynced changes', { n: pendingCount })
                        : t('Synced with Zotero')
                }
                aria-label={t('Sync annotations with Zotero')}
              >
                <SyncSvg size={13} />
                {pendingCount > 0 && <span className="ann-sync-n">{pendingCount}</span>}
              </button>
            )}
            <button
              type="button"
              className={`ann-card-icon-btn${addingNote ? ' on' : ''}`}
              onClick={() => setAddingNote(v => !v)}
              title={t('Add a sticky note')}
              aria-label={t('Add a sticky note')}
            >
              +
            </button>
            {onCopyMarkdown && (
              <button
                type="button"
                className={`ann-card-icon-btn${copiedMd ? ' on' : ''}`}
                onClick={() => {
                  void Promise.resolve(onCopyMarkdown()).then(() => {
                    setCopiedMd(true)
                    window.setTimeout(() => setCopiedMd(false), 1800)
                  })
                }}
                title={t('Copy Markdown note')}
                aria-label={t('Copy Markdown note')}
              >
                {copiedMd ? <CheckIcon size={13} /> : <CopySvg />}
              </button>
            )}
            {onExportMarkdown && (
              <button
                type="button"
                className="ann-card-icon-btn"
                onClick={onExportMarkdown}
                title={t('Export notes & highlights as Markdown')}
                aria-label={t('Export notes & highlights as Markdown')}
              >
                <DownloadSvg />
              </button>
            )}
          </div>
          <div className="ann-color-dots">
            <ColorPicker colors={ZOTERO_COLORS.filter(c => used.has(c.hex))} value={colorFilter} label={t('Filter by color')} editable={false} onPick={hex => setColorFilter(prev => (prev === hex ? null : hex))} />
          </div>
        </div>
      )}

      {syncError && tab !== 'info' && <div className="ann-error" role="alert">{syncError}</div>}

      {tab === 'info' ? (
        <>
        {(zoteroItem || (zoteroConnected && onSaveDocToZotero)) && (
          // Apart from the list, so that it stays when that scrolls.
          <div className="ann-info-head">
            <span className="ann-info-saved" role="status">{infoSavedNotice}</span>
            {zoteroItem ? (
              <button type="submit" form="ann-info-form" className="ui-btn primary" disabled={!infoTitle.trim() || infoSaving}>
                {infoSaving ? t('Saving…') : t('Save')}
              </button>
            ) : (
              <button
                type="button"
                className="ui-btn primary"
                disabled={addingToZotero}
                onClick={() => {
                  setAddingToZotero(true)
                  setInfoError(null)
                  void onSaveDocToZotero!([...addCols])
                    .catch(e => setInfoError(errorText(e)))
                    .finally(() => setAddingToZotero(false))
                }}
              >
                {addingToZotero ? t('Adding…') : t('Add to Zotero')}
              </button>
            )}
          </div>
        )}
        <div className="ann-list ann-info-pane">
          <FirstPage key={doc.id} docId={doc.id} large />
          {infoError && <div className="ann-error" role="alert">{infoError}</div>}
          {zoteroItem ? (
            <form
              id="ann-info-form"
              className="ann-info-form"
              onSubmit={e => {
                e.preventDefault()
                void submitInfoSave(false)
              }}
            >
              {infoConflict && (
                <div className="zotero-conflict-box" role="alert">
                  <div className="zotero-conflict-title">{t('Sync conflict detected')}</div>
                  <p className="zotero-conflict-desc">
                    {t('This paper was updated in Zotero (v{v}) while you were editing.', { v: infoConflict.version ?? '?' })}
                  </p>
                  <div className="zotero-conflict-actions">
                    <button
                      type="button"
                      onClick={() => {
                        onSaveZoteroItem?.(infoConflict)
                        setInfoConflict(null)
                      }}
                    >
                      {t('Keep Zotero version')}
                    </button>
                    <button type="button" className="primary" onClick={() => void submitInfoSave(true)} disabled={infoSaving}>
                      {t('Overwrite with mine')}
                    </button>
                  </div>
                </div>
              )}
              <div className="field">
                <label htmlFor="ai-title">Title</label>
                <input id="ai-title" value={infoTitle} onChange={e => setInfoTitle(e.target.value)} required />
              </div>

              {zoteroItem.authors.length > 0 && (
                <div className="field">
                  <span className="field-label">Authors</span>
                  <div className="ann-info-readonly">{zoteroItem.authors.join(', ')}</div>
                </div>
              )}

              <div className="ann-info-grid">
                <div className="field">
                  <label htmlFor="ai-short">Short title</label>
                  <input
                    id="ai-short"
                    value={infoShortTitle}
                    onChange={e => setInfoShortTitle(e.target.value)}
                    placeholder="e.g. LoRA, FlashAttention"
                  />
                </div>
                <div className="field">
                  <label htmlFor="ai-year">Year / Date</label>
                  <input id="ai-year" value={infoYear} onChange={e => setInfoYear(e.target.value)} placeholder="2025" />
                </div>
              </div>

              {zoteroItem.publicationTitle && (
                <div className="field">
                  <span className="field-label">Publication</span>
                  <div className="ann-info-readonly">{zoteroItem.publicationTitle}</div>
                </div>
              )}

              <div className="field">
                <label htmlFor="ai-doi">DOI</label>
                <input id="ai-doi" value={infoDoi} onChange={e => setInfoDoi(e.target.value)} placeholder="10.xxxx/..." spellCheck={false} />
              </div>

              <div className="field">
                <label htmlFor="ai-url">URL</label>
                <input id="ai-url" value={infoUrl} onChange={e => setInfoUrl(e.target.value)} placeholder="https://..." spellCheck={false} />
              </div>

              <div className="field">
                <label htmlFor="ai-tag-in">Tags</label>
                <TagInput id="ai-tag-in" value={infoTags} onChange={setInfoTags} />
              </div>

              {collections.length > 0 && (
                <div className="field">
                  <span className="field-label">Collections</span>
                  <CollapsibleCollectionPicker
                    collections={collections}
                    selected={infoCols}
                    onToggle={k =>
                      setInfoCols(prev => {
                        const next = new Set(prev)
                        if (next.has(k)) next.delete(k)
                        else next.add(k)
                        return next
                      })
                    }
                  />
                </div>
              )}

            </form>
          ) : (
            <div className="ann-info-local">
              <div className="field">
                <span className="field-label">Title</span>
                <div className="ann-info-readonly">{docTitle}</div>
              </div>
              {docSource && (
                <div className="field">
                  <span className="field-label">Source</span>
                  <div className="ann-info-readonly">{docSource}</div>
                </div>
              )}
              {zoteroConnected && onSaveDocToZotero ? (
                <div className="ann-info-save-zotero">
                  <p className="field-hint">{t('This paper is not linked to Zotero yet. Pick collections to save it to Zotero.')}</p>
                  {collections.length > 0 && (
                    <CollapsibleCollectionPicker
                      collections={collections}
                      selected={addCols}
                      onToggle={k =>
                        setAddCols(prev => {
                          const next = new Set(prev)
                          if (next.has(k)) next.delete(k)
                          else next.add(k)
                          return next
                        })
                      }
                    />
                  )}
                </div>
              ) : (
                <p className="ann-empty">{t('Connect Zotero in Settings to inspect and edit bibliographic metadata.')}</p>
              )}
            </div>
          )}
        </div>
        </>
      ) : (
        <>

      {addingNote && (
        <NewNoteForm
          draft={newNoteDraft}
          onCancel={() => setAddingNote(false)}
          onAdd={async (text, color) => {
            await onAddNote(text, color)
            setAddingNote(false)
          }}
        />
      )}

      <div className="ann-list">
        {auto.making && <Making text={t('Reading the paper…')} onStop={() => guides.stop(doc.id, lang)} />}
        {auto.error && <div className="ann-error" role="alert">{auto.error}</div>}
        {entries.map(({ a, point }) => {
          if (!a) return <AutoEntry key={`auto:${point!.at.key}`} doc={doc} point={point!} onJump={onGoTo} onKeep={onKeep} />
          const isEditing = editingId === a.id
          const isSelected = selectedId === a.id
          return (
            <article
              key={a.id}
              className={`ann-card${isSelected ? ' selected' : ''}`}
              style={{ '--ann-color': a.color } as React.CSSProperties}
              onClick={() => onSelect(a.id)}
            >
              <div className="ann-card-head">
                <span className="ann-kind">{annotationTypeLabel(a.annotationType)}</span>
                {a.pageLabel && <span className="ann-page">p. {a.pageLabel}</span>}
                <span
                  className={`ann-state ${a.problem ? 'problem' : a.syncState}`}
                  title={
                    a.problem
                      ? tError(a.problem)
                      : a.syncState === 'synced'
                      ? t('Synced with Zotero')
                      : a.syncState === 'local'
                        ? t('Saved locally')
                        : t('Pending sync to Zotero')
                  }
                />
                <div className="ann-card-tools">
                  <button
                    type="button"
                    className="ann-card-icon-btn"
                    onClick={e => {
                      e.stopPropagation()
                      onJump(a.id)
                    }}
                    title={t('Jump to passage')}
                    aria-label={t('Locate')}
                  >
                    <LocateSvg />
                  </button>
                  <button
                    type="button"
                    className={`ann-card-icon-btn${isEditing ? ' on' : ''}`}
                    onClick={e => {
                      e.stopPropagation()
                      if (isEditing) setEditingId(null)
                      else startEdit(a)
                    }}
                    title={isEditing ? t('Cancel') : t('Edit')}
                    aria-label={isEditing ? t('Cancel') : t('Edit')}
                  >
                    <PencilSvg />
                  </button>
                  <button
                    type="button"
                    className="ann-card-icon-btn danger"
                    onClick={e => {
                      e.stopPropagation()
                      void onDelete(a.id)
                    }}
                    title={t('Delete')}
                    aria-label={t('Delete')}
                  >
                    <TrashSvg />
                  </button>
                </div>
              </div>

              {a.text && (
                <blockquote
                  className="ann-quote"
                  onClick={e => {
                    e.stopPropagation()
                    onJump(a.id)
                  }}
                >
                  {a.text}
                </blockquote>
              )}

              {a.annotationType === 'ink' && a.position?.paths && (
                <div className="ann-ink-wrap">
                  <InkPreview position={a.position} color={a.color} />
                </div>
              )}

              {a.annotationType === 'image' && docId && a.position?.rects?.length && (
                <div
                  className="ann-area-link"
                  onClick={e => {
                    e.stopPropagation()
                    onJump(a.id)
                  }}
                >
                  <AreaPicture docId={docId} position={a.position} />
                </div>
              )}

              {isEditing ? (
                <div className="ann-edit" onClick={e => e.stopPropagation()}>
                  {(a.annotationType === 'highlight' || a.annotationType === 'underline') && (
                    <div className="ann-type-switch" role="group" aria-label={t('Annotation style')}>
                      <button
                        type="button"
                        className={`ico${a.annotationType === 'highlight' ? ' on' : ''}`}
                        onClick={() => a.annotationType !== 'highlight' && void onUpdate(a.id, { annotationType: 'highlight' })} title={t('Highlight')} aria-label={t('Highlight')}><Glyph name="marker" /></button>
                      <button
                        type="button"
                        className={`ico${a.annotationType === 'underline' ? ' on' : ''}`}
                        onClick={() => a.annotationType !== 'underline' && void onUpdate(a.id, { annotationType: 'underline' })} title={t('Underline')} aria-label={t('Underline')}><Glyph name="underline" /></button>
                    </div>
                  )}
                  <ColorPicker colors={colorsFor(a.annotationType)} value={a.color} line={a.annotationType === 'underline'} onPick={hex => void onUpdate(a.id, { color: hex })} />
                  <AnnotationFields
                    annotation={a}
                    onCancel={() => setEditingId(null)}
                    onSave={async patch => {
                      await onUpdate(a.id, patch)
                      setEditingId(null)
                    }}
                  />
                </div>
              ) : (
                <>
                  {a.comment ? (
                    <p className="ann-comment" onDoubleClick={() => startEdit(a)}>{a.comment}</p>
                  ) : (
                    <button
                      type="button"
                      className="ann-add-comment"
                      onClick={e => {
                        e.stopPropagation()
                        startEdit(a)
                      }}
                    >
                      {t('Add comment…')}
                    </button>
                  )}
                  {a.tags.length > 0 && (
                    <div className="ann-tags">
                      {a.tags.map(tag => (
                        <span key={tag} className="zotero-tag">{tag}</span>
                      ))}
                    </div>
                  )}
                </>
              )}
            </article>
          )
        })}
        {entries.length === 0 && !auto.making && (
          <Blank icon="marker" title={annotations.length === 0 ? t('Select text in the paper to mark it') : t('No annotations match this filter')} />
        )}
      </div>
        </>
      )}
    </aside>
  )
}
