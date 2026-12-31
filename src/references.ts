import type { Block, Doc } from './api'

export type RefEntry = {
  num: number
  text: string
  /** Leading raw tag stripped (e.g. `[wang2024dust3r]` or `[12]`). */
  body: string
  /** Explicit tag found at the start of the reference, if any. */
  rawTag?: string
  /** Lowercase searchable text of the reference for BibTeX-key matching. */
  haystack: string
  years: Set<string>
}

export type RefBlockDisplay = {
  entries: RefEntry[]
}

export type ReferenceIndex = {
  byNum: Map<number, RefEntry>
  byBlockIndex: Map<number, RefBlockDisplay>
  byFigure: Map<string, number>
  byTable: Map<string, number>
  bySection: Map<string, number>
  byEquation: Map<string, number>
  maxNum: number
  resolveBibKey: (key: string) => number | null
  /** The entry of "Guo et al., 2024a"; null when there is none, or it could be several. */
  byAuthor: (name: string, year: string) => number | null
}

const REF_HEADING =
  /^(?:(?:\d+|[IVXLCDM]+)\.?\s+)?(?:references|bibliography|reference\s+list)(?:\s+and\s+notes)?\s*[.:]?$/i
const MERGED_REF_HEADING =
  /^(?:(?:\d+|[IVXLCDM]+)\.?\s+)?(?:references|bibliography)\s*[.:]?\s+(\[\d{1,3}\]\s+|\d{1,3}\.\s+[A-Z\p{L}])/iu
const POST_REF_HEADING =
  /^(?:appendix|supplementary(?:\s+material)?|acknowledg(?:e)?ments?|ethics\s+statement|broader\s+impact)\b/i
const LEADING_NUM_TAG = /^\s*\[(\d{1,3})\]\s*/
const LEADING_RAW_TAG = /^\s*\[([^\]]{2,80})\]\s*/
const LEADING_DOT_NUM = /^\s*(\d{1,3})\.\s+(?=[A-Z\p{L}])/u
const BIBTEX_KEY_RE = /^[a-zA-Z][a-zA-Z0-9._:-]{2,64}$/
const AUTHOR_YEAR_RE =
  /^([A-Z][A-Za-z'-]{1,24})(?:\s+(?:et\s+al\.?|and\s+[A-Z][A-Za-z'-]+|&\s+[A-Z][A-Za-z'-]+))?[,\s]+((?:19|20)\d{2})[a-z]?$/

function normKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function normLabelId(s: string): string {
  return s.trim().toLowerCase().replace(/^[(\s]+|[)\s.]+$/g, '')
}

function extractYears(text: string): Set<string> {
  const out = new Set<string>()
  for (const m of text.matchAll(/\b((?:19|20)\d{2})\b/g)) {
    out.add(m[1]!)
  }
  return out
}

function stripMd(s: string): string {
  return s.replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, '$1').replace(/[*_`]/g, '').trim()
}

function blockPlainText(block: Block): string {
  if (block.kind === 'heading' || block.kind === 'para') {
    return block.unit.sentences.join(' ').trim()
  }
  if (block.kind === 'static' && !block.code) {
    return block.text.trim()
  }
  return ''
}

/**
 * True when a `heading` block encountered after `References` is actually a misclassified
 * bibliography entry (common in PDF extraction when references start with `1. Author...` or
 * `A. Vaswani, ...`) rather than a genuine Appendix/Supplementary heading.
 */
function looksLikeMisclassifiedRefHeading(text: string): boolean {
  const clean = stripMd(text)
  if (POST_REF_HEADING.test(clean) && !/\b(?:19|20)\d{2}\b/.test(clean) && !clean.includes(',')) {
    return false
  }
  if (LEADING_NUM_TAG.test(clean) || LEADING_DOT_NUM.test(clean)) return true
  if (/\b(?:19|20)\d{2}\b/.test(clean)) return true
  if (/^[A-Z]\.\s+[A-Z][a-z]+,/.test(clean)) return true
  if (clean.includes(',') && (/\bet\s+al\b/i.test(clean) || /\barxiv\b/i.test(clean) || clean.length > 42)) {
    return true
  }
  return false
}

function parseEntry(raw: string, fallbackNum: number): RefEntry {
  const trimmed = raw.trim()
  let num = fallbackNum
  let body = trimmed
  let rawTag: string | undefined

  const mNum = LEADING_NUM_TAG.exec(trimmed)
  if (mNum) {
    num = Number(mNum[1])
    body = trimmed.slice(mNum[0].length).trim()
    rawTag = mNum[1]
  } else {
    const mRaw = LEADING_RAW_TAG.exec(trimmed)
    if (mRaw) {
      rawTag = mRaw[1]!.trim()
      body = trimmed.slice(mRaw[0].length).trim()
    } else {
      const mDot = LEADING_DOT_NUM.exec(trimmed)
      if (mDot) {
        num = Number(mDot[1])
        body = trimmed.slice(mDot[0].length).trim()
        rawTag = mDot[1]
      }
    }
  }
  if (!body) body = trimmed
  const haystack = body.toLowerCase()
  return {
    num,
    text: trimmed,
    body,
    rawTag,
    haystack,
    years: extractYears(trimmed),
  }
}

function splitMergedRefs(text: string): string[] {
  // 1. Bracketed numeric citations merged into one block: `[1] ... [2] ...` (even `2024.[2] ...`)
  const bracketMatches = [...text.matchAll(/(?:^|[\s.;)\]])(\[\d{1,3}\])\s+/g)]
  if (bracketMatches.length >= 2) {
    const starts: number[] = []
    for (const m of bracketMatches) {
      const full = m[0]!
      const tag = m[1]!
      const offsetInMatch = full.indexOf(tag)
      starts.push(m.index! + Math.max(0, offsetInMatch))
    }
    const parts: string[] = []
    for (let i = 0; i < starts.length; i++) {
      const start = starts[i]!
      const end = i + 1 < starts.length ? starts[i + 1]! : text.length
      const chunk = text.slice(start, end).trim()
      if (chunk) parts.push(chunk)
    }
    if (parts.length >= 2) return parts
  }

  // 2. Dot-numbered references merged into one block: `1. Author ... 2. Author ...`
  // Guard strictly with ascending sequential numbers after start/newline/sentence-end so
  // `vol. 3.` or `pp. 12.` inside a reference never false-splits.
  const dotRe = /(?:^|\n|(?<=[.!?)\]]))\s*(\d{1,3})\.\s+(?=[A-Z\p{L}])/gu
  const dotMatches = [...text.matchAll(dotRe)]
  if (dotMatches.length >= 2) {
    const seqStarts: number[] = []
    let prevNum = -1
    for (const m of dotMatches) {
      const n = Number(m[1])
      const numIdx = m.index! + m[0]!.indexOf(m[1]!)
      if (prevNum === -1) {
        seqStarts.push(numIdx)
        prevNum = n
      } else if (n === prevNum + 1 || (n > prevNum && n <= prevNum + 3)) {
        seqStarts.push(numIdx)
        prevNum = n
      }
    }
    if (seqStarts.length >= 2) {
      const parts: string[] = []
      for (let i = 0; i < seqStarts.length; i++) {
        const start = seqStarts[i]!
        const end = i + 1 < seqStarts.length ? seqStarts[i + 1]! : text.length
        const chunk = text.slice(start, end).trim()
        if (chunk) parts.push(chunk)
      }
      if (parts.length >= 2) return parts
    }
  }

  return [text]
}

/**
 * Indexes both the bottom References/Bibliography section AND document cross-reference targets
 * (Figures, Tables, Sections/Appendices, Equations) so inline citations (`[22]`, `[73, 6]`, BibTeX
 * keys) and cross-references (`Fig. 2`, `Table 1`, `Sec. 3.1`, `Eq. (1)`) render as clickable links
 * that jump smoothly to the exact target.
 */
const indexes = new WeakMap<Doc, ReferenceIndex>()

/** The paper's references and numbered parts. Worked out once per paper; several views ask for it. */
export function buildReferenceIndex(doc: Doc): ReferenceIndex {
  const known = indexes.get(doc)
  if (known) return known
  const made = indexReferences(doc)
  indexes.set(doc, made)
  return made
}

function indexReferences(doc: Doc): ReferenceIndex {
  const byNum = new Map<number, RefEntry>()
  const byBlockIndex = new Map<number, RefBlockDisplay>()
  const exactTagMap = new Map<string, number>()
  const entriesList: RefEntry[] = []

  const byFigure = new Map<string, number>()
  const byTable = new Map<string, number>()
  const bySection = new Map<string, number>()
  const byEquation = new Map<string, number>()

  let inRefs = false
  let nextNum = 1

  const addRefBlock = (blockIndex: number, raw: string) => {
    const chunks = splitMergedRefs(raw)
    const blockEntries: RefEntry[] = []
    for (const chunk of chunks) {
      const entry = parseEntry(chunk, nextNum)
      if (byNum.has(entry.num)) {
        entry.num = nextNum
      }
      nextNum = Math.max(nextNum + 1, entry.num + 1)
      byNum.set(entry.num, entry)
      entriesList.push(entry)
      blockEntries.push(entry)
      if (entry.rawTag) {
        exactTagMap.set(entry.rawTag.toLowerCase(), entry.num)
        exactTagMap.set(normKey(entry.rawTag), entry.num)
      }
    }
    if (blockEntries.length) {
      byBlockIndex.set(blockIndex, { entries: blockEntries })
    }
  }

  const indexCrossRefTarget = (block: Block, blockIndex: number) => {
    if (block.kind === 'figure') {
      const cap = stripMd(block.caption?.sentences.join(' ') ?? '')
      const m = /^(?:fig(?:ure)?\.?|그림|图|図)\s*([A-Z]?\d+(?:[.-]\d+)?)/i.exec(cap)
      if (m) {
        const key = normLabelId(m[1]!)
        if (!byFigure.has(key)) byFigure.set(key, blockIndex)
      }
      return
    }
    if (block.kind === 'table') {
      const cap = stripMd(block.caption?.sentences.join(' ') ?? '')
      const m = /^(?:tab(?:le)?\.?|표|表)\s*([A-Z]?\d+(?:[.-]\d+)?)/i.exec(cap)
      if (m) {
        const key = normLabelId(m[1]!)
        if (!byTable.has(key)) byTable.set(key, blockIndex)
      }
      return
    }
    if (block.kind === 'equation') {
      for (const row of block.tex) {
        for (const m of row.matchAll(/\\tag\{([^}]+)\}/g)) {
          const key = normLabelId(m[1]!)
          if (key && !byEquation.has(key)) byEquation.set(key, blockIndex)
        }
      }
      return
    }
    if (block.kind === 'heading' && block.level >= 2) {
      const clean = stripMd(block.unit.sentences.join(' '))
      const m = /^(?:(?:section|sec\.?|appendix|app\.?)\s+)?((?:\d+(?:\.\d+)*|[A-Z](?:\.\d+)*))(?:\.?)(?:\s+|$)/i.exec(clean)
      if (m) {
        const key = normLabelId(m[1]!)
        if (key && !bySection.has(key)) bySection.set(key, blockIndex)
      }
      return
    }
    // PDF fallback: captions sometimes land as standalone `para` or `static` blocks.
    if (block.kind === 'para' || (block.kind === 'static' && !block.code)) {
      const txt = stripMd(blockPlainText(block))
      const fm = /^(?:fig(?:ure)?\.?)\s*([A-Z]?\d+(?:[.-]\d+)?)\s*[:.]/i.exec(txt)
      if (fm) {
        const key = normLabelId(fm[1]!)
        if (!byFigure.has(key)) byFigure.set(key, blockIndex)
      }
      const tm = /^(?:tab(?:le)?\.?)\s*([A-Z]?\d+(?:[.-]\d+)?)\s*[:.]/i.exec(txt)
      if (tm) {
        const key = normLabelId(tm[1]!)
        if (!byTable.has(key)) byTable.set(key, blockIndex)
      }
    }
  }

  doc.blocks.forEach((block: Block, blockIndex: number) => {
    indexCrossRefTarget(block, blockIndex)

    if (block.kind === 'heading') {
      const text = stripMd(block.unit.sentences.join(' '))
      if (REF_HEADING.test(text)) {
        inRefs = true
        return
      }
      if (inRefs) {
        if (looksLikeMisclassifiedRefHeading(text)) {
          addRefBlock(blockIndex, block.unit.sentences.join(' ').trim())
          return
        }
        if (POST_REF_HEADING.test(text) || (block.level <= 2 && !/^\d/.test(text))) {
          inRefs = false
        }
      }
      return
    }

    const raw = blockPlainText(block)
    if (!raw) return

    if (!inRefs) {
      const clean = stripMd(raw)
      if (clean.length <= 48 && REF_HEADING.test(clean)) {
        inRefs = true
        return
      }
      const merged = MERGED_REF_HEADING.exec(clean)
      if (merged) {
        inRefs = true
        const startOfRef = raw.indexOf(merged[1]!)
        if (startOfRef >= 0) {
          addRefBlock(blockIndex, raw.slice(startOfRef).trim())
        }
      }
      return
    }

    if (block.kind === 'static' && !block.code) {
      addRefBlock(blockIndex, raw)
    } else if (block.kind === 'para') {
      addRefBlock(blockIndex, raw)
    }
  })

  // Fallback for cached/lenient PDFs where no explicit `References` heading was preserved:
  // look in the trailing half of the document for a clear sequential `[1]`, `[2]`, `[3]` or
  // `1. `, `2. `, `3. ` bibliography block run.
  if (byNum.size === 0 && doc.blocks.length >= 4) {
    const scanStart = Math.floor(doc.blocks.length * 0.45)
    let fallbackStarted = false
    for (let i = scanStart; i < doc.blocks.length; i++) {
      const block = doc.blocks[i]!
      const raw = blockPlainText(block)
      if (!raw) continue
      const chunks = splitMergedRefs(raw)
      if (!fallbackStarted) {
        if (chunks.length >= 3 && (LEADING_NUM_TAG.test(chunks[0]!) || LEADING_DOT_NUM.test(chunks[0]!))) {
          fallbackStarted = true
          addRefBlock(i, raw)
          continue
        }
        if (LEADING_NUM_TAG.test(raw) && raw.trim().startsWith('[1]')) {
          // Verify next block(s) also look like `[2]` or `[3]` before activating fallback.
          const nextRaw = i + 1 < doc.blocks.length ? blockPlainText(doc.blocks[i + 1]!) : ''
          if (LEADING_NUM_TAG.test(nextRaw)) {
            fallbackStarted = true
            addRefBlock(i, raw)
          }
        }
      } else {
        if (block.kind === 'heading' && POST_REF_HEADING.test(stripMd(raw))) {
          break
        }
        if (block.kind === 'static' || block.kind === 'para' || (block.kind === 'heading' && looksLikeMisclassifiedRefHeading(raw))) {
          addRefBlock(i, raw)
        }
      }
    }
  }

  const keyCache = new Map<string, number | null>()

  const resolveBibKey = (rawKey: string): number | null => {
    const cleaned = rawKey.trim()
    if (!cleaned) return null
    if (/^\d{1,3}$/.test(cleaned)) {
      const n = Number(cleaned)
      return byNum.has(n) ? n : null
    }
    const lower = cleaned.toLowerCase()
    if (keyCache.has(lower)) return keyCache.get(lower)!

    const exact = exactTagMap.get(lower) ?? exactTagMap.get(normKey(lower))
    if (exact !== undefined) {
      keyCache.set(lower, exact)
      return exact
    }

    const ym4 = /((?:19|20)\d{2})/.exec(lower)
    let year: string | null = ym4?.[1] ?? null
    let withoutYear = lower
    if (ym4) {
      withoutYear = lower.replace(/((?:19|20)\d{2})\d*/g, ' ')
    } else {
      const ym2 = /(?<=[a-z])(\d{2})(?=[a-z]|$)/.exec(lower)
      if (ym2) {
        const yy = Number(ym2[1])
        year = yy >= 70 ? `19${ym2[1]}` : `20${ym2[1]}`
        withoutYear = lower.replace(/(?<=[a-z])\d{2}(?=[a-z]|$)/g, ' ')
      }
    }

    const camelParts = cleaned
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(tok => tok.length >= 2 && !/^\d+$/.test(tok))

    const baseTokens = withoutYear
      .split(/[^a-z0-9]+/)
      .filter(tok => tok.length >= 2 && !/^\d+$/.test(tok) && tok !== 'etal' && tok !== 'et' && tok !== 'al')

    const tokens = [...baseTokens]
    for (const cp of camelParts) {
      if (!tokens.includes(cp) && cp !== 'etal' && cp !== 'et' && cp !== 'al') {
        tokens.push(cp)
      }
    }

    if (!tokens.length && !year) {
      keyCache.set(lower, null)
      return null
    }

    const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const fullKeyWordRe = lower.length >= 4 && /^[a-z][a-z0-9_-]+$/.test(lower) ? new RegExp(`\\b${escapeRe(lower)}\\b`) : null

    let bestNum: number | null = null
    let bestScore = 0
    for (const entry of entriesList) {
      let score = 0
      if (year) {
        if (!entry.years.has(year)) continue
        score += 3
      }
      if (fullKeyWordRe && fullKeyWordRe.test(entry.haystack)) {
        score += 8
      }
      const author = tokens[0]
      if (author && entry.haystack.includes(author)) {
        score += 4
        if (entry.haystack.slice(0, 90).includes(author)) score += 2
      }
      let extraHits = 0
      for (let i = 1; i < tokens.length; i++) {
        const tok = tokens[i]!
        if (tok.length >= 3 && entry.haystack.includes(tok)) {
          score += 3
          extraHits++
        }
      }
      if (!year && !(fullKeyWordRe && fullKeyWordRe.test(entry.haystack)) && !(author && entry.haystack.includes(author) && extraHits >= 1)) {
        continue
      }
      if (score > bestScore) {
        bestScore = score
        bestNum = entry.num
      }
    }
    const minScore = year ? 6 : 7
    const resolved = bestScore >= minScore ? bestNum : null
    keyCache.set(lower, resolved)
    return resolved
  }

  const authorCache = new Map<string, number | null>()
  const byAuthor = (name: string, year: string): number | null => {
    const key = `${name}|${year}`
    const had = authorCache.get(key)
    if (had !== undefined) return had
    const plain = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    const surname = new RegExp(`(?<![\\p{L}-])${plain(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}-])`, 'u')
    // The first author stands at the start of the entry.
    const all = entriesList.filter(e => e.years.has(year.slice(0, 4)) || e.body.includes(year)).filter(e => surname.test(plain(e.body.slice(0, 48))))
    const lettered = year.length > 4 ? all.filter(e => e.body.includes(year)) : []
    const found = lettered.length === 1 ? lettered[0]! : all.length === 1 ? all[0]! : null
    authorCache.set(key, found?.num ?? null)
    return found?.num ?? null
  }

  let maxNum = 0
  for (const n of byNum.keys()) if (n > maxNum) maxNum = n

  return { byNum, byBlockIndex, byFigure, byTable, bySection, byEquation, maxNum, resolveBibKey, byAuthor }
}

function makeCiteLink(num: number): string {
  return `<a class="cite-link" href="#ref-${num}" data-ref="${num}">${num}</a>`
}

function makeBlockLink(blockIdx: number, label: string): string {
  return `<a class="int-link" href="#blk-${blockIdx}" data-block="${blockIdx}">${label}</a>`
}

function linkBracketGroup(inner: string, idx: ReferenceIndex): string | null {
  const parts = inner.split(/\s*[,;]\s*/).filter(Boolean)
  if (!parts.length) return null

  // Check if all parts are pure numeric / numeric-range tokens so partial matches like `[73, 6]`
  // still link any resolvable entry instead of dropping the whole bracket group.
  const allNumericLike = parts.every(p => /^\d{1,3}(?:\s*[-–—]\s*\d{1,3})?$/.test(p))

  const rendered: string[] = []
  let matchedAny = false

  for (const part of parts) {
    // Numeric range: `1-3` or `1–3`
    const rangeM = /^(\d{1,3})\s*[-–—]\s*(\d{1,3})$/.exec(part)
    if (rangeM) {
      const a = Number(rangeM[1])
      const b = Number(rangeM[2])
      const hasA = a >= 1 && idx.byNum.has(a)
      const hasB = b >= a && idx.byNum.has(b)
      if (hasA || hasB) {
        rendered.push(`${hasA ? makeCiteLink(a) : a}–${hasB ? makeCiteLink(b) : b}`)
        matchedAny = true
        continue
      }
      if (allNumericLike) {
        rendered.push(part)
        continue
      }
      return null
    }

    // Single numeric citation: `12`
    if (/^\d{1,3}$/.test(part)) {
      const n = Number(part)
      if (n >= 1 && idx.byNum.has(n)) {
        rendered.push(makeCiteLink(n))
        matchedAny = true
        continue
      }
      if (allNumericLike) {
        rendered.push(part)
        continue
      }
      return null
    }

    // BibTeX-style citekey: `wang2024dust3r`, `vaswani_2017_attention`, etc.
    if (BIBTEX_KEY_RE.test(part)) {
      const n = idx.resolveBibKey(part)
      if (n !== null) {
        rendered.push(makeCiteLink(n))
        matchedAny = true
        continue
      }
      return null
    }

    // Author-year citation inside brackets: `[Vaswani et al., 2017]`
    const ay = AUTHOR_YEAR_RE.exec(part)
    if (ay) {
      const n = idx.resolveBibKey(`${ay[1]}${ay[2]}`)
      if (n !== null) {
        rendered.push(makeCiteLink(n))
        matchedAny = true
        continue
      }
      return null
    }

    return null
  }

  if (!matchedAny) return null
  return `[${rendered.join(', ')}]`
}

const FIG_HINT = /fig|그림/i
const TAB_HINT = /tab|표/i
const SEC_HINT = /sec|app|§|절|부록/i
const EQ_HINT = /eq|식/i
const ANY_LINKABLE_HINT = /[\[\(]|\\cite|(?:19|20)\d{2}|fig|tab|sec|app|eq|§|그림|표|절|부록|식/i
const MAX_LINK_CACHE = 4000
const linkHtmlCache = new WeakMap<ReferenceIndex, Map<string, string>>()

/** "Guo et al. (2024)", "Ha & Schmidhuber, 2018a": the surname and the year. */
export const AUTHOR_CITE = /(?<![\p{L}-])(\p{Lu}[\p{L}'’-]{1,24})(?:\s+et\s+al\.?|\s+(?:and|&|&amp;)\s+\p{Lu}[\p{L}'’-]+)?,?\s*\(?((?:19|20)\d{2}[a-z]?)\)?(?![\p{L}\d])/gu

function linkCrossRefsInText(text: string, idx: ReferenceIndex): string {
  let s = text
  // Figures: `Fig. 2`, `Figure 2`, `그림 2`
  if (idx.byFigure.size > 0 && FIG_HINT.test(s)) {
    s = s.replace(/\b((?:Figures?|Figs?\.?)\s*([A-Z]?\d+(?:[.-]\d+)?))\b/gi, (full, _phrase: string, num: string) => {
      const blk = idx.byFigure.get(normLabelId(num))
      return blk !== undefined ? makeBlockLink(blk, full) : full
    })
    s = s.replace(/(그림\s*([A-Z]?\d+(?:[.-]\d+)?))/g, (full, _phrase: string, num: string) => {
      const blk = idx.byFigure.get(normLabelId(num))
      return blk !== undefined ? makeBlockLink(blk, full) : full
    })
  }
  // Tables: `Table 1`, `Tab. 1`, `표 1`
  if (idx.byTable.size > 0 && TAB_HINT.test(s)) {
    s = s.replace(/\b((?:Tables?|Tabs?\.?)\s*([A-Z]?\d+(?:[.-]\d+)?))\b/gi, (full, _phrase: string, num: string) => {
      const blk = idx.byTable.get(normLabelId(num))
      return blk !== undefined ? makeBlockLink(blk, full) : full
    })
    s = s.replace(/(표\s*([A-Z]?\d+(?:[.-]\d+)?))/g, (full, _phrase: string, num: string) => {
      const blk = idx.byTable.get(normLabelId(num))
      return blk !== undefined ? makeBlockLink(blk, full) : full
    })
  }
  // Sections & Appendices: `Sec. 3.1`, `Section 3`, `Appendix A`, `§3.1`, `3.1절`, `부록 A`
  if (idx.bySection.size > 0 && SEC_HINT.test(s)) {
    s = s.replace(
      /\b((?:Sections?|Secs?\.?|Appendix|App\.?)\s+((?:\d+(?:\.\d+)*|[A-Z](?:\.\d+)*)))\b/gi,
      (full, _phrase: string, num: string) => {
        const blk = idx.bySection.get(normLabelId(num))
        return blk !== undefined ? makeBlockLink(blk, full) : full
      }
    )
    s = s.replace(/(§\s*(\d+(?:\.\d+)*|[A-Z](?:\.\d+)*))/g, (full, _phrase: string, num: string) => {
      const blk = idx.bySection.get(normLabelId(num))
      return blk !== undefined ? makeBlockLink(blk, full) : full
    })
    s = s.replace(/((\d+(?:\.\d+)*)절|부록\s*([A-Z](?:\.\d+)*))/g, (full, _p: string, secNum: string | undefined, appNum: string | undefined) => {
      const key = normLabelId(secNum ?? appNum ?? '')
      const blk = key ? idx.bySection.get(key) : undefined
      return blk !== undefined ? makeBlockLink(blk, full) : full
    })
  }
  // Equations: `Eq. (1)`, `Equation (2)`, `수식 (1)`, `식 (1)`
  if (idx.byEquation.size > 0 && EQ_HINT.test(s)) {
    s = s.replace(/\b((?:Equations?|Eqs?\.?)\s*\(?(\d+(?:\.\d+)?)\)?)/gi, (full, _phrase: string, num: string) => {
      const blk = idx.byEquation.get(normLabelId(num))
      return blk !== undefined ? makeBlockLink(blk, full) : full
    })
    s = s.replace(/(수?식\s*\(?(\d+(?:\.\d+)?)\)?)/g, (full, _phrase: string, num: string) => {
      const blk = idx.byEquation.get(normLabelId(num))
      return blk !== undefined ? makeBlockLink(blk, full) : full
    })
  }
  return s
}

/**
 * Post-processes rendered sentence HTML (outside HTML tags, existing `<a>` links, and KaTeX spans)
 * to turn citations (`[22]`, `[73, 6]`, `[1-3]`, BibTeX keys) and internal cross-references
 * (`Fig. 2`, `Table 1`, `Sec. 3.1`, `Eq. (1)`) into clickable jump links.
 */
export function linkCitationsInHtml(html: string, idx: ReferenceIndex): string {
  const hasCites = idx.byNum.size > 0
  const hasCrossRefs =
    idx.byFigure.size > 0 || idx.byTable.size > 0 || idx.bySection.size > 0 || idx.byEquation.size > 0
  if ((!hasCites && !hasCrossRefs) || !html || !ANY_LINKABLE_HINT.test(html)) return html

  let perIdx = linkHtmlCache.get(idx)
  if (perIdx) {
    const hit = perIdx.get(html)
    if (hit !== undefined) return hit
  }

  // Walk HTML tags, skipping anything inside `<span class="katex"...>...</span>` or existing `<a>...</a>`.
  const out: string[] = []
  let i = 0
  let katexDepth = 0
  let anchorDepth = 0

  while (i < html.length) {
    if (html[i] === '<') {
      const close = html.indexOf('>', i)
      if (close === -1) {
        out.push(html.slice(i))
        break
      }
      const tag = html.slice(i, close + 1)
      if (/^<span\b[^>]*class="[^"]*\bkatex\b/.test(tag)) {
        katexDepth++
      } else if (katexDepth > 0) {
        if (/^<span\b/.test(tag)) katexDepth++
        else if (/^<\/span\b/.test(tag)) katexDepth--
      }
      if (/^<a\b/.test(tag)) anchorDepth++
      else if (/^<\/a\b/.test(tag) && anchorDepth > 0) anchorDepth--
      out.push(tag)
      i = close + 1
      continue
    }

    const nextTag = html.indexOf('<', i)
    const end = nextTag === -1 ? html.length : nextTag
    const text = html.slice(i, end)

    if (katexDepth > 0 || anchorDepth > 0) {
      out.push(text)
    } else {
      let linked = text
      if (hasCites && (linked.includes('[') || linked.includes('(') || linked.includes('\\cite') || /(?:19|20)\d{2}/.test(linked))) {
        // Match `\cite{...}`, `[...]` groups (numeric, BibTeX keys, or author-year), and `(...)` BibTeX key lists.
        linked = linked.replace(
          /\\cite[a-zA-Z*]*\{([^{}]{1,240})\}|\[([^\[\]]{1,240})\]|\(([a-zA-Z][a-zA-Z0-9._:-]*\d{4}[a-zA-Z0-9._:-]*(?:\s*[,;]\s*[a-zA-Z][a-zA-Z0-9._:-]*\d{4}[a-zA-Z0-9._:-]*)*)\)/g,
          (full, citeArg: string | undefined, br: string | undefined, par: string | undefined) => {
            const inner = citeArg ?? br ?? par ?? ''
            const res = linkBracketGroup(inner, idx)
            return res ?? full
          }
        )
        // Also catch bare unbracketed BibTeX citekeys like `wang2024dust3r` that match a reference.
        if (/(?:19|20)\d{2}/.test(linked)) {
          linked = linked.replace(/\b([a-z][a-z-]{2,18}(?:19|20)\d{2}[a-z0-9_-]{2,20})\b/g, (full, key: string) => {
            const n = idx.resolveBibKey(key)
            return n !== null ? `[${makeCiteLink(n)}]` : full
          })
          // Citations by name, where the paper has no links of its own.
          if (!linked.includes('<a'))
            linked = linked.replace(AUTHOR_CITE, (full, name: string, year: string) => {
              const n = idx.byAuthor(name, year)
              return n !== null ? `<a class="cite-link" href="#ref-${n}" data-ref="${n}">${full}</a>` : full
            })
        }
      }
      if (hasCrossRefs) {
        // Apply cross-ref linking only to text segments outside any newly injected `<a>...</a>` cite links.
        linked = linked.includes('<a')
          ? linked
              .split(/(<a\b[^>]*>.*?<\/a>)/g)
              .map(seg => (seg.startsWith('<a') ? seg : linkCrossRefsInText(seg, idx)))
              .join('')
          : linkCrossRefsInText(linked, idx)
      }
      out.push(linked)
    }
    i = end
  }

  const result = out.join('')
  if (!perIdx) {
    perIdx = new Map()
    linkHtmlCache.set(idx, perIdx)
  } else if (perIdx.size >= MAX_LINK_CACHE) {
    perIdx.clear()
  }
  perIdx.set(html, result)
  return result
}

/**
 * Resolves a grounded citation chip label (e.g. `§3.2`, `Sec. 3.2`, `3.2절`, `Eq. 4`, `식 4`,
 * `Table 2`, `표 2`, `Fig. 3`, `그림 3`, `Appendix A`, `Ref 12`) to a block index or reference entry.
 */
export function resolveGroundedCitation(
  rawLabel: string,
  idx: ReferenceIndex
): { blockIndex?: number; refNum?: number } | null {
  const s = rawLabel.trim().replace(/^\[|\]$/g, '').trim()
  if (!s) return null
  let m: RegExpExecArray | null
  if ((m = /^(?:Figures?|Figs?\.?|그림)\s*([A-Z]?\d+(?:[.-]\d+)?)$/i.exec(s))) {
    const b = idx.byFigure.get(normLabelId(m[1]!))
    return b !== undefined ? { blockIndex: b } : null
  }
  if ((m = /^(?:Tables?|Tabs?\.?|표)\s*([A-Z]?\d+(?:[.-]\d+)?)$/i.exec(s))) {
    const b = idx.byTable.get(normLabelId(m[1]!))
    return b !== undefined ? { blockIndex: b } : null
  }
  if ((m = /^(?:Equations?|Eqs?\.?|수?식)\s*\(?(\d+(?:\.\d+)?)\)?$/i.exec(s))) {
    const b = idx.byEquation.get(normLabelId(m[1]!))
    return b !== undefined ? { blockIndex: b } : null
  }
  if ((m = /^(?:§\s*|Sections?\s+|Secs?\.?\s+|Appendix\s+|App\.?\s+|부록\s*)((?:\d+(?:\.\d+)*|[A-Z](?:\.\d+)*))$/i.exec(s))) {
    const b = idx.bySection.get(normLabelId(m[1]!))
    return b !== undefined ? { blockIndex: b } : null
  }
  if ((m = /^(\d+(?:\.\d+)*)절$/.exec(s))) {
    const b = idx.bySection.get(normLabelId(m[1]!))
    return b !== undefined ? { blockIndex: b } : null
  }
  if ((m = /^(?:Ref\.?\s*|#)?(\d{1,3})$/i.exec(s))) {
    const num = Number(m[1])
    if (idx.byNum.has(num)) return { refNum: num }
  }
  return null
}
