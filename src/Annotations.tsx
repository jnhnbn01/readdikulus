import { useEffect, useMemo, useState } from 'react'
import { api, errorText, type Annotation, type AnnotationPosition, type AnnotationType, type Doc, type PaperNote, type UpdateAnnotationInput, type ZoteroCollection, type ZoteroItem, type ZoteroLink, type ZoteroUpdateItemInput } from './api'
import { CollapsibleCollectionPicker } from './Zotero'
import { t, useT } from './i18n'
import { inline } from './render'

export const ZOTERO_COLORS: { hex: string; name: string }[] = [
  { hex: '#ffd400', name: 'Yellow' },
  { hex: '#ff6666', name: 'Red' },
  { hex: '#5fb236', name: 'Green' },
  { hex: '#2ea8e5', name: 'Blue' },
  { hex: '#a28ae5', name: 'Purple' },
  { hex: '#e56eee', name: 'Magenta' },
  { hex: '#f19837', name: 'Orange' },
  { hex: '#aaaaaa', name: 'Gray' },
]

/** Primary 5 quick-pick colors shown in the floating selection bar. */
export const QUICK_COLORS = ZOTERO_COLORS.slice(0, 5)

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
  const bySentence = new Map<string, SentenceHighlight[]>()
  const byUnit = new Map<number, Annotation[]>()
  const targetKey = new Map<string, string>()
  if (!annotations.length) return { bySentence, byUnit, targetKey }

  const flat = flattenDoc(doc)
  const byKey = new Map(flat.map(f => [f.key, f]))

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
    if (isTextMark && ann.text.trim()) {
      const q = normalizePlain(ann.text)
      if (q.length >= 2) {
        let matched = false
        // Single-sentence exact normalized substring match.
        for (const s of flat) {
          const at = s.norm.indexOf(q)
          if (at >= 0) {
            const start = s.map[at] ?? 0
            const endIdx = at + q.length - 1
            const end = (s.map[endIdx] ?? sentEnd(s.raw)) + 1
            addSentenceHl(s.key, { annotation: ann, start, end: Math.min(end, s.raw.length) })
            matched = true
            break
          }
        }
        if (matched) continue

        // Multi-sentence or slightly differing PDF text: find sentence(s) containing prefix/suffix or high token overlap.
        const words = q.split(' ').filter(w => w.length >= 3)
        if (words.length >= 2) {
          const probe = words.slice(0, Math.min(6, words.length)).join(' ')
          for (let i = 0; i < flat.length; i++) {
            const s = flat[i]!
            const at = s.norm.indexOf(probe)
            if (at >= 0) {
              const start = s.map[at] ?? 0
              addSentenceHl(s.key, { annotation: ann, start, end: s.raw.length })
              // If the highlight continues into the next sentence, highlight it too.
              const tail = words.slice(-Math.min(4, words.length)).join(' ')
              if (!s.norm.includes(tail) && i + 1 < flat.length) {
                const next = flat[i + 1]!
                const tAt = next.norm.indexOf(tail)
                if (tAt >= 0) {
                  const end = (next.map[tAt + tail.length - 1] ?? next.raw.length - 1) + 1
                  addSentenceHl(next.key, { annotation: ann, start: 0, end: Math.min(end, next.raw.length) })
                }
              }
              matched = true
              break
            }
          }
          if (matched) continue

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
          if (best) {
            addSentenceHl(best.key, { annotation: ann, start: 0, end: best.raw.length })
            continue
          }
        }
      }
    }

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
      return t('Text note')
    case 'image':
      return t('Area clip')
    case 'ink':
      return t('Ink drawing')
  }
}

type Filter = 'all' | 'highlight' | 'underline' | 'note' | 'other'
type PanelTab = 'highlights' | 'notes' | 'ai' | 'info'

/** Renders a lightweight safe Markdown preview for Zotero rich child notes. */
function NoteMarkdownPreview({ markdown }: { markdown: string }) {
  const lines = markdown.split('\n')
  const nodes: React.ReactNode[] = []
  let i = 0
  let key = 0
  while (i < lines.length) {
    const raw = lines[i] ?? ''
    const trimmed = raw.trim()
    if (!trimmed) {
      i++
      continue
    }
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = []
      i++
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) {
        codeLines.push(lines[i] ?? '')
        i++
      }
      i++
      nodes.push(<pre key={key++} className="note-md-pre"><code>{codeLines.join('\n')}</code></pre>)
      continue
    }
    if (trimmed.startsWith('### ')) {
      nodes.push(<h5 key={key++} dangerouslySetInnerHTML={{ __html: inline(trimmed.slice(4), []) }} />)
      i++
      continue
    }
    if (trimmed.startsWith('## ')) {
      nodes.push(<h4 key={key++} dangerouslySetInnerHTML={{ __html: inline(trimmed.slice(3), []) }} />)
      i++
      continue
    }
    if (trimmed.startsWith('# ')) {
      nodes.push(<h3 key={key++} dangerouslySetInnerHTML={{ __html: inline(trimmed.slice(2), []) }} />)
      i++
      continue
    }
    if (trimmed.startsWith('> ')) {
      nodes.push(<blockquote key={key++} dangerouslySetInnerHTML={{ __html: inline(trimmed.slice(2), []) }} />)
      i++
      continue
    }
    if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      const items: string[] = []
      while (i < lines.length) {
        const lt = (lines[i] ?? '').trim()
        if (lt.startsWith('- ') || lt.startsWith('* ')) {
          items.push(lt.slice(2))
          i++
        } else break
      }
      nodes.push(
        <ul key={key++}>
          {items.map((it, idx) => (
            <li key={idx} dangerouslySetInnerHTML={{ __html: inline(it, []) }} />
          ))}
        </ul>,
      )
      continue
    }
    nodes.push(<p key={key++} dangerouslySetInnerHTML={{ __html: inline(trimmed, []) }} />)
    i++
  }
  return <div className="note-md-preview">{nodes}</div>
}

/** Right-hand Zotero-compatible annotations, rich child notes, and Zotero metadata inspector drawer. */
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

export function AnnotationsPanel({
  annotations,
  notes = [],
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
  onSavePaperNote,
  onDeletePaperNote,
  onSaveZoteroItem,
  onSaveDocToZotero,
  onCopyMarkdown,
  onExportMarkdown,
  onSync,
  onClose,
  aiPane,
  onOrganizeHighlights,
  activeTabOverride,
  onPanelTabChange,
}: {
  annotations: Annotation[]
  notes?: PaperNote[]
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
  onSavePaperNote?: (noteId: string | null, markdown: string) => Promise<void>
  onDeletePaperNote?: (noteId: string) => Promise<void>
  onSaveZoteroItem?: (updated: ZoteroItem) => void
  onSaveDocToZotero?: (selectedCols: string[]) => Promise<void>
  onCopyMarkdown?: () => Promise<void> | void
  onExportMarkdown?: () => void
  onSync: () => Promise<void>
  onClose: () => void
  aiPane?: React.ReactNode
  onOrganizeHighlights?: () => void
  activeTabOverride?: PanelTab | null
  onPanelTabChange?: (tab: PanelTab) => void
}) {
  useT()
  const [panelTab, setPanelTabState] = useState<PanelTab>('highlights')
  const setPanelTab = (next: PanelTab) => {
    setPanelTabState(next)
    onPanelTabChange?.(next)
  }
  useEffect(() => {
    if (activeTabOverride) setPanelTabState(activeTabOverride)
  }, [activeTabOverride])
  const [filter, setFilter] = useState<Filter>('all')
  const [colorFilter, setColorFilter] = useState<string | null>(null)
  const [addingNote, setAddingNote] = useState(false)
  const [newNoteText, setNewNoteText] = useState('')
  const [newNoteColor, setNewNoteColor] = useState('#ffd400')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editComment, setEditComment] = useState('')
  const [editTags, setEditTags] = useState('')
  const [copiedMd, setCopiedMd] = useState(false)
  // Rich child notes state
  const [editingChildId, setEditingChildId] = useState<string | 'new' | null>(null)
  const [childDraft, setChildDraft] = useState('')
  const [childPreview, setChildPreview] = useState(false)
  const [savingChild, setSavingChild] = useState(false)
  // Zotero metadata info editor state
  const [infoTitle, setInfoTitle] = useState(zoteroItem?.title ?? docTitle)
  const [infoShortTitle, setInfoShortTitle] = useState(zoteroItem?.shortTitle ?? '')
  const [infoYear, setInfoYear] = useState(zoteroItem?.year ?? '')
  const [infoDoi, setInfoDoi] = useState(zoteroItem?.doi ?? '')
  const [infoUrl, setInfoUrl] = useState(zoteroItem?.url ?? '')
  const [infoTags, setInfoTags] = useState<string[]>(zoteroItem?.tags ?? [])
  const [infoTagInput, setInfoTagInput] = useState('')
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
    setInfoTagInput('')
    setInfoCols(new Set(zoteroItem?.collections ?? []))
    setInfoError(null)
    setInfoConflict(null)
    setInfoSavedNotice(null)
  }, [zoteroItem?.key, zoteroItem?.version, zoteroItem?.title, docTitle])

  const addInfoTags = (raw: string) => {
    const parts = raw.split(',').map(s => s.trim()).filter(Boolean)
    if (!parts.length) return
    setInfoTags(prev => {
      const seen = new Set(prev.map(x => x.toLowerCase()))
      const next = [...prev]
      for (const p of parts) {
        if (!seen.has(p.toLowerCase())) {
          seen.add(p.toLowerCase())
          next.push(p)
        }
      }
      return next
    })
    setInfoTagInput('')
  }

  const submitInfoSave = async (force = false) => {
    if (!zoteroItem || !infoTitle.trim() || infoSaving) return
    const pending = infoTagInput.split(',').map(s => s.trim()).filter(Boolean)
    const finalTags = [...infoTags]
    const seen = new Set(finalTags.map(x => x.toLowerCase()))
    for (const p of pending) {
      if (!seen.has(p.toLowerCase())) {
        seen.add(p.toLowerCase())
        finalTags.push(p)
      }
    }
    setInfoSaving(true)
    setInfoError(null)
    setInfoConflict(null)
    setInfoSavedNotice(null)
    const patch: ZoteroUpdateItemInput = {
      title: infoTitle.trim(),
      shortTitle: infoShortTitle.trim(),
      year: infoYear.trim(),
      doi: infoDoi.trim(),
      url: infoUrl.trim(),
      tags: finalTags,
      collections: [...infoCols],
      expectedVersion: force ? undefined : zoteroItem.version,
      force,
    }
    try {
      const updated = await api.zoteroUpdateItem(zoteroItem.key, patch)
      setInfoTagInput('')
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
      } else {
        setInfoError(msg)
      }
    } finally {
      setInfoSaving(false)
    }
  }

  const commitChildNote = async () => {
    if (!onSavePaperNote || !childDraft.trim() || savingChild) return
    setSavingChild(true)
    try {
      await onSavePaperNote(editingChildId === 'new' ? null : editingChildId, childDraft)
      setEditingChildId(null)
      setChildDraft('')
      setChildPreview(false)
    } finally {
      setSavingChild(false)
    }
  }

  const pendingCount = useMemo(
    () => annotations.filter(a => a.syncState === 'pending-create' || a.syncState === 'pending-update').length,
    [annotations]
  )

  const filtered = useMemo(
    () =>
      annotations.filter(a => {
        if (colorFilter && a.color.toLowerCase() !== colorFilter.toLowerCase()) return false
        if (filter === 'highlight') return a.annotationType === 'highlight'
        if (filter === 'underline') return a.annotationType === 'underline'
        if (filter === 'note') return a.annotationType === 'note' || a.annotationType === 'text'
        if (filter === 'other') return a.annotationType === 'ink' || a.annotationType === 'image'
        return true
      }),
    [annotations, filter, colorFilter]
  )

  const startEdit = (a: Annotation) => {
    setEditingId(a.id)
    setEditComment(a.comment)
    setEditTags(a.tags.join(', '))
  }

  const commitEdit = async (a: Annotation) => {
    const tags = editTags
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
    await onUpdate(a.id, { comment: editComment, tags })
    setEditingId(null)
  }

  const submitNewNote = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newNoteText.trim()) return
    await onAddNote(newNoteText.trim(), newNoteColor)
    setNewNoteText('')
    setAddingNote(false)
  }

  return (
    <aside className="ann-panel" aria-label={t('Annotations')}>
      <div className="ann-ide-head">
        <div className="ann-panel-tabs quad" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={panelTab === 'highlights'}
            className={panelTab === 'highlights' ? 'on' : ''}
            onClick={() => setPanelTab('highlights')}
          >
            {t('Highlights')} <span className="ann-tab-n">{annotations.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={panelTab === 'notes'}
            className={panelTab === 'notes' ? 'on' : ''}
            onClick={() => setPanelTab('notes')}
          >
            {t('Notes')} <span className="ann-tab-n">{notes.length}</span>
          </button>
          {aiPane && (
            <button
              type="button"
              role="tab"
              aria-selected={panelTab === 'ai'}
              className={panelTab === 'ai' ? 'on' : ''}
              onClick={() => setPanelTab('ai')}
            >
              AI
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={panelTab === 'info'}
            className={panelTab === 'info' ? 'on' : ''}
            onClick={() => setPanelTab('info')}
          >
            {t('Info')}
          </button>
        </div>
        <div className="ann-ide-head-actions">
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
          <button type="button" className="asst-close" onClick={onClose} aria-label={t('Close')}>×</button>
        </div>
      </div>

      {panelTab === 'highlights' && (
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
          </select>
          <div className="ann-color-dots" role="group" aria-label={t('Filter by color')}>
            {QUICK_COLORS.map(c => (
              <button
                key={c.hex}
                type="button"
                className={`ann-swatch${colorFilter === c.hex ? ' on' : ''}`}
                style={{ background: c.hex }}
                title={t(c.name)}
                aria-label={t(c.name)}
                onClick={() => setColorFilter(prev => (prev === c.hex ? null : c.hex))}
              />
            ))}
          </div>
          <div className="ann-ide-bar-right">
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
                {copiedMd ? '✓' : <CopySvg />}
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
        </div>
      )}

      {panelTab === 'notes' && (
        <div className="ann-ide-bar">
          {onSavePaperNote && (
            <button
              type="button"
              className="ann-add-btn"
              onClick={() => {
                setEditingChildId('new')
                setChildDraft('')
                setChildPreview(false)
              }}
              title={t('New Markdown child note')}
            >
              + {t('New note')}
            </button>
          )}
          {onOrganizeHighlights && annotations.length > 0 && (
            <button
              type="button"
              className="ann-add-btn"
              onClick={onOrganizeHighlights}
              title={t('Organize highlights into a structured study note with AI')}
            >
              {t('AI organize')}
            </button>
          )}
          <div className="ann-ide-bar-right">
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
                {copiedMd ? '✓' : <CopySvg />}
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
        </div>
      )}

      {syncError && panelTab !== 'info' && panelTab !== 'ai' && <div className="ann-error" role="alert">{syncError}</div>}

      {panelTab === 'ai' && aiPane ? (
        aiPane
      ) : panelTab === 'info' ? (
        <div className="ann-list ann-info-pane">
          {zoteroItem ? (
            <form
              className="ann-info-form"
              onSubmit={e => {
                e.preventDefault()
                void submitInfoSave(false)
              }}
            >
              <div className="field">
                <label htmlFor="ai-title">{t('Title')}</label>
                <input id="ai-title" value={infoTitle} onChange={e => setInfoTitle(e.target.value)} required />
              </div>

              {zoteroItem.authors.length > 0 && (
                <div className="field">
                  <span className="field-label">{t('Authors')}</span>
                  <div className="ann-info-readonly">{zoteroItem.authors.join(', ')}</div>
                </div>
              )}

              <div className="ann-info-grid">
                <div className="field">
                  <label htmlFor="ai-short">{t('Short title')}</label>
                  <input
                    id="ai-short"
                    value={infoShortTitle}
                    onChange={e => setInfoShortTitle(e.target.value)}
                    placeholder={t('e.g. LoRA, FlashAttention')}
                  />
                </div>
                <div className="field">
                  <label htmlFor="ai-year">{t('Year / Date')}</label>
                  <input id="ai-year" value={infoYear} onChange={e => setInfoYear(e.target.value)} placeholder="2025" />
                </div>
              </div>

              {zoteroItem.publicationTitle && (
                <div className="field">
                  <span className="field-label">{t('Publication')}</span>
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
                <label htmlFor="ai-tag-in">{t('Tags')}</label>
                <div className="ze-tags-box">
                  {infoTags.map(tag => (
                    <span key={tag} className="ze-tag-chip">
                      {tag}
                      <button
                        type="button"
                        onClick={() => setInfoTags(prev => prev.filter(x => x !== tag))}
                        aria-label={t('Remove')}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  <input
                    id="ai-tag-in"
                    value={infoTagInput}
                    onChange={e => setInfoTagInput(e.target.value)}
                    onKeyDown={e => {
                      if ((e.key === 'Enter' || e.key === ',') && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        addInfoTags(infoTagInput)
                      } else if (e.key === 'Backspace' && !infoTagInput && infoTags.length > 0) {
                        setInfoTags(prev => prev.slice(0, -1))
                      }
                    }}
                    onBlur={() => infoTagInput.trim() && addInfoTags(infoTagInput)}
                    placeholder={t('Add tag and press Enter…')}
                    spellCheck={false}
                  />
                </div>
              </div>

              {collections.length > 0 && (
                <div className="field">
                  <span className="field-label">{t('Collections')}</span>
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

              {infoError && <div className="ann-error" role="alert">{infoError}</div>}
              {infoSavedNotice && <div className="ann-info-saved">{infoSavedNotice}</div>}

              <div className="ann-info-foot">
                <button type="submit" className="primary" disabled={!infoTitle.trim() || infoSaving}>
                  {infoSaving ? t('Saving…') : t('Save to Zotero')}
                </button>
              </div>
            </form>
          ) : (
            <div className="ann-info-local">
              <div className="field">
                <span className="field-label">{t('Title')}</span>
                <div className="ann-info-readonly">{docTitle}</div>
              </div>
              {docSource && (
                <div className="field">
                  <span className="field-label">{t('Source')}</span>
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
                  {infoError && <div className="ann-error" role="alert">{infoError}</div>}
                  <button
                    type="button"
                    className="primary"
                    disabled={addingToZotero}
                    onClick={() => {
                      setAddingToZotero(true)
                      setInfoError(null)
                      void onSaveDocToZotero([...addCols])
                        .catch(e => setInfoError(errorText(e)))
                        .finally(() => setAddingToZotero(false))
                    }}
                  >
                    {addingToZotero ? t('Adding…') : t('Add to Zotero')}
                  </button>
                </div>
              ) : (
                <p className="ann-empty">{t('Connect Zotero in Settings to inspect and edit bibliographic metadata.')}</p>
              )}
            </div>
          )}
        </div>
      ) : panelTab === 'notes' ? (
        <div className="ann-list note-list">
          {editingChildId && (
            <div className="note-editor">
              <div className="note-editor-bar">
                <span className="note-editor-label">
                  {editingChildId === 'new' ? t('New child note') : t('Edit note')}
                </span>
                <div className="note-editor-mode">
                  <button
                    type="button"
                    className={!childPreview ? 'on' : ''}
                    onClick={() => setChildPreview(false)}
                  >
                    {t('Write')}
                  </button>
                  <button
                    type="button"
                    className={childPreview ? 'on' : ''}
                    onClick={() => setChildPreview(true)}
                  >
                    {t('Preview')}
                  </button>
                </div>
              </div>
              {childPreview ? (
                <div className="note-editor-preview">
                  {childDraft.trim() ? (
                    <NoteMarkdownPreview markdown={childDraft} />
                  ) : (
                    <span className="ann-empty">{t('Nothing to preview')}</span>
                  )}
                </div>
              ) : (
                <textarea
                  value={childDraft}
                  onChange={e => setChildDraft(e.target.value)}
                  placeholder={t('Write a Markdown study note… (syncs as Zotero child note)')}
                  rows={7}
                  autoFocus
                />
              )}
              <div className="ann-edit-actions">
                <button
                  type="button"
                  onClick={() => {
                    setEditingChildId(null)
                    setChildDraft('')
                    setChildPreview(false)
                  }}
                >
                  {t('Cancel')}
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={!childDraft.trim() || savingChild}
                  onClick={() => void commitChildNote()}
                >
                  {savingChild ? t('Saving…') : t('Save')}
                </button>
              </div>
            </div>
          )}

          {notes.map(n => (
            <article key={n.id} className="note-card">
              <div className="note-card-head">
                <span className={`ann-state ${n.zoteroKey ? 'synced' : 'local'}`} title={n.zoteroKey ? t('Synced with Zotero') : t('Saved locally')} />
                <span className="note-card-meta">
                  {n.dateModified ? n.dateModified.slice(0, 10) : t('Local')}
                </span>
                <div className="ann-card-tools">
                  {onSavePaperNote && (
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        setEditingChildId(n.id)
                        setChildDraft(n.markdown)
                        setChildPreview(false)
                      }}
                    >
                      {t('Edit')}
                    </button>
                  )}
                  {onDeletePaperNote && (
                    <button
                      type="button"
                      className="link danger"
                      onClick={() => void onDeletePaperNote(n.id)}
                    >
                      {t('Delete')}
                    </button>
                  )}
                </div>
              </div>
              <NoteMarkdownPreview markdown={n.markdown} />
            </article>
          ))}

          {notes.length === 0 && !editingChildId && (
            <div className="ann-empty">
              {t('No Markdown study notes yet. Create one to keep long-form reading notes synced with Zotero.')}
            </div>
          )}
        </div>
      ) : (
        <>

      {addingNote && (
        <form className="ann-composer" onSubmit={e => void submitNewNote(e)}>
          <textarea
            value={newNoteText}
            onChange={e => setNewNoteText(e.target.value)}
            placeholder={t('Write a Zotero-compatible note…')}
            rows={3}
            autoFocus
          />
          <div className="ann-composer-foot">
            <div className="ann-swatches">
              {ZOTERO_COLORS.slice(0, 6).map(c => (
                <button
                  key={c.hex}
                  type="button"
                  className={`ann-swatch${newNoteColor === c.hex ? ' on' : ''}`}
                  style={{ background: c.hex }}
                  title={t(c.name)}
                  onClick={() => setNewNoteColor(c.hex)}
                />
              ))}
            </div>
            <div className="ann-composer-btns">
              <button type="button" onClick={() => setAddingNote(false)}>{t('Cancel')}</button>
              <button type="submit" className="primary" disabled={!newNoteText.trim()}>{t('Save')}</button>
            </div>
          </div>
        </form>
      )}

      <div className="ann-list">
        {filtered.map(a => {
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
                  className={`ann-state ${a.syncState}`}
                  title={
                    a.syncState === 'synced'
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

              {a.annotationType === 'image' && (
                <div className="ann-area-note">
                  {t('PDF area clip from Zotero (page {page})', { page: a.pageLabel || '?' })}
                </div>
              )}

              {isEditing ? (
                <div className="ann-edit" onClick={e => e.stopPropagation()}>
                  {(a.annotationType === 'highlight' || a.annotationType === 'underline') && (
                    <div className="ann-type-switch" role="group" aria-label={t('Annotation style')}>
                      <button
                        type="button"
                        className={a.annotationType === 'highlight' ? 'on' : ''}
                        onClick={() => a.annotationType !== 'highlight' && void onUpdate(a.id, { annotationType: 'highlight' })}
                      >
                        {t('Highlight')}
                      </button>
                      <button
                        type="button"
                        className={a.annotationType === 'underline' ? 'on' : ''}
                        onClick={() => a.annotationType !== 'underline' && void onUpdate(a.id, { annotationType: 'underline' })}
                      >
                        {t('Underline')}
                      </button>
                    </div>
                  )}
                  <div className="ann-swatches">
                    {ZOTERO_COLORS.map(c => (
                      <button
                        key={c.hex}
                        type="button"
                        className={`ann-swatch${a.color.toLowerCase() === c.hex ? ' on' : ''}`}
                        style={{ background: c.hex }}
                        title={t(c.name)}
                        onClick={() => void onUpdate(a.id, { color: c.hex })}
                      />
                    ))}
                  </div>
                  <textarea
                    value={editComment}
                    onChange={e => setEditComment(e.target.value)}
                    placeholder={t('Add a comment or note…')}
                    rows={3}
                    autoFocus
                  />
                  <input
                    value={editTags}
                    onChange={e => setEditTags(e.target.value)}
                    placeholder={t('Tags, comma-separated')}
                    spellCheck={false}
                  />
                  <div className="ann-edit-actions">
                    <button type="button" onClick={() => setEditingId(null)}>{t('Cancel')}</button>
                    <button type="button" className="primary" onClick={() => void commitEdit(a)}>{t('Save')}</button>
                  </div>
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
        {filtered.length === 0 && (
          <div className="ann-empty">
            {annotations.length === 0
              ? t('Select text in the paper to highlight, underline, or add a Zotero-compatible note.')
              : t('No annotations match this filter')}
          </div>
        )}
      </div>
        </>
      )}
    </aside>
  )
}
