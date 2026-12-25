import type { ZoteroItem } from './api'
import { copyText } from './clipboard'

export type CiteStyle = 'bibtex' | 'apa' | 'ieee' | 'chicago' | 'mla'
export type CitekeyFormat = 'authorYearTitle' | 'author_year' | 'zotero'

export const CITE_STYLES: { id: CiteStyle; label: string }[] = [
  { id: 'bibtex', label: 'BibTeX' },
  { id: 'apa', label: 'APA' },
  { id: 'ieee', label: 'IEEE' },
  { id: 'chicago', label: 'Chicago' },
  { id: 'mla', label: 'MLA' },
]

export const CITEKEY_FORMATS: { id: CitekeyFormat; label: string; example: string }[] = [
  { id: 'authorYearTitle', label: 'Better BibTeX (authorYearTitle)', example: 'ranftl2021vision' },
  { id: 'author_year', label: 'Author_Year', example: 'ranftl_2021' },
  { id: 'zotero', label: 'Zotero key', example: 'AB12CD34' },
]

const CITEKEY_STORAGE = 'readdikulus.citekeyFmt.v1'

export function loadCitekeyFormat(): CitekeyFormat {
  try {
    const v = localStorage.getItem(CITEKEY_STORAGE)
    if (v === 'authorYearTitle' || v === 'author_year' || v === 'zotero') return v
  } catch {
    /* ignore */
  }
  return 'authorYearTitle'
}

export function saveCitekeyFormat(fmt: CitekeyFormat) {
  try {
    localStorage.setItem(CITEKEY_STORAGE, fmt)
  } catch {
    /* ignore */
  }
}

export type CitationInput = {
  key?: string
  title: string
  authors?: string[]
  year?: string
  publicationTitle?: string
  itemType?: string
  doi?: string
  url?: string
  arxivId?: string | null
}

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'on', 'in', 'to', 'for', 'with', 'by', 'from', 'at', 'as', 'and', 'or', 'via', 'towards', 'toward', 'using',
])

function asciiSlug(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
}

function splitName(full: string): { first: string; last: string } {
  const clean = full.trim()
  if (!clean) return { first: '', last: '' }
  if (clean.includes(',')) {
    const [last = '', first = ''] = clean.split(',').map(s => s.trim())
    return { first, last }
  }
  const parts = clean.split(/\s+/)
  if (parts.length === 1) return { first: '', last: parts[0]! }
  return { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1]! }
}

function initials(first: string, withSpace = true): string {
  const parts = first
    .split(/[\s-]+/)
    .map(p => p.trim())
    .filter(Boolean)
    .map(p => `${p[0]!.toUpperCase()}.`)
  return parts.join(withSpace ? ' ' : '')
}

function firstTitleWord(title: string): string {
  const words = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  const meaningful = words.find(w => w.length >= 3 && !STOP_WORDS.has(w))
  return meaningful ?? words[0] ?? 'paper'
}

export function generateCitekey(item: CitationInput, fmt: CitekeyFormat = loadCitekeyFormat()): string {
  if (fmt === 'zotero' && item.key) return item.key
  const firstAuthor = item.authors?.[0] ?? ''
  const last = asciiSlug(splitName(firstAuthor).last) || 'paper'
  const yr = (item.year ?? '').match(/\d{4}/)?.[0] ?? ''
  if (fmt === 'author_year') {
    return yr ? `${last}_${yr}` : last
  }
  const word = firstTitleWord(item.title)
  return `${last}${yr}${word}`
}

function escapeBib(s: string): string {
  return s.replace(/[{}]/g, c => `\\${c}`).replace(/\s+/g, ' ').trim()
}

function bibEntryType(item: CitationInput): string {
  switch (item.itemType) {
    case 'conferencePaper':
      return 'inproceedings'
    case 'book':
      return 'book'
    case 'bookSection':
      return 'incollection'
    case 'thesis':
      return 'phdthesis'
    case 'preprint':
    case 'attachment': // a PDF saved in Zotero on its own
      return 'misc'
    case 'journalArticle':
      return 'article'
    default:
      return item.arxivId && !item.publicationTitle ? 'misc' : 'article'
  }
}

export function formatBibtex(item: CitationInput, fmt: CitekeyFormat = loadCitekeyFormat(), usedKeys?: Set<string>): string {
  let citekey = generateCitekey(item, fmt)
  if (usedKeys) {
    if (usedKeys.has(citekey)) {
      let suffix = 97 // 'a'
      while (usedKeys.has(`${citekey}${String.fromCharCode(suffix)}`)) suffix++
      citekey = `${citekey}${String.fromCharCode(suffix)}`
    }
    usedKeys.add(citekey)
  }
  const kind = bibEntryType(item)
  const fields: [string, string][] = []
  fields.push(['title', `{${escapeBib(item.title)}}`])
  if (item.authors?.length) {
    const authorStr = item.authors
      .map(a => {
        const { first, last } = splitName(a)
        return first ? `${last}, ${first}` : last
      })
      .join(' and ')
    fields.push(['author', `{${escapeBib(authorStr)}}`])
  }
  const yr = (item.year ?? '').match(/\d{4}/)?.[0]
  if (yr) fields.push(['year', `{${yr}}`])
  if (item.publicationTitle) {
    const fieldName = kind === 'inproceedings' || kind === 'incollection' ? 'booktitle' : 'journal'
    fields.push([fieldName, `{${escapeBib(item.publicationTitle)}}`])
  }
  if (item.arxivId) {
    fields.push(['eprint', `{${item.arxivId}}`])
    fields.push(['archivePrefix', '{arXiv}'])
  }
  if (item.doi) fields.push(['doi', `{${escapeBib(item.doi)}}`])
  if (item.url) fields.push(['url', `{${escapeBib(item.url)}}`])
  const body = fields.map(([k, v]) => `  ${k} = ${v}`).join(',\n')
  return `@${kind}{${citekey},\n${body}\n}`
}

export function formatBibtexBatch(items: CitationInput[], fmt: CitekeyFormat = loadCitekeyFormat()): string {
  const used = new Set<string>()
  return items.map(it => formatBibtex(it, fmt, used)).join('\n\n') + (items.length ? '\n' : '')
}

function venueOrArxiv(item: CitationInput): string {
  if (item.publicationTitle?.trim()) return item.publicationTitle.trim()
  if (item.arxivId) return `arXiv preprint arXiv:${item.arxivId}`
  return ''
}

function formatAuthorsApa(authors: string[]): string {
  if (!authors.length) return ''
  const fmtOne = (a: string) => {
    const { first, last } = splitName(a)
    const ini = initials(first)
    return ini ? `${last}, ${ini}` : last
  }
  if (authors.length === 1) return fmtOne(authors[0]!)
  if (authors.length <= 20) {
    return `${authors.slice(0, -1).map(fmtOne).join(', ')}, & ${fmtOne(authors[authors.length - 1]!)}`
  }
  return `${authors.slice(0, 19).map(fmtOne).join(', ')}, ... ${fmtOne(authors[authors.length - 1]!)}`
}

function formatAuthorsIeee(authors: string[]): string {
  if (!authors.length) return ''
  const fmtOne = (a: string) => {
    const { first, last } = splitName(a)
    const ini = initials(first)
    return ini ? `${ini} ${last}` : last
  }
  if (authors.length === 1) return fmtOne(authors[0]!)
  if (authors.length === 2) return `${fmtOne(authors[0]!)} and ${fmtOne(authors[1]!)}`
  if (authors.length > 6) return `${fmtOne(authors[0]!)} et al.`
  return `${authors.slice(0, -1).map(fmtOne).join(', ')}, and ${fmtOne(authors[authors.length - 1]!)}`
}

function formatAuthorsChicago(authors: string[]): string {
  if (!authors.length) return ''
  const firstFull = (a: string) => {
    const { first, last } = splitName(a)
    return first ? `${last}, ${first}` : last
  }
  if (authors.length === 1) return firstFull(authors[0]!)
  if (authors.length === 2) return `${firstFull(authors[0]!)}, and ${authors[1]}`
  if (authors.length > 10) return `${authors.slice(0, 7).map((a, i) => (i === 0 ? firstFull(a) : a)).join(', ')}, et al.`
  return `${firstFull(authors[0]!)}, ${authors.slice(1, -1).join(', ')}, and ${authors[authors.length - 1]}`
}

function formatAuthorsMla(authors: string[]): string {
  if (!authors.length) return ''
  const firstFull = (a: string) => {
    const { first, last } = splitName(a)
    return first ? `${last}, ${first}` : last
  }
  if (authors.length === 1) return firstFull(authors[0]!)
  if (authors.length === 2) return `${firstFull(authors[0]!)}, and ${authors[1]}`
  return `${firstFull(authors[0]!)}, et al.`
}

export function formatCitation(item: CitationInput, style: CiteStyle, fmt: CitekeyFormat = loadCitekeyFormat()): string {
  if (style === 'bibtex') return formatBibtex(item, fmt)
  const authors = item.authors ?? []
  const yr = (item.year ?? '').match(/\d{4}/)?.[0] ?? 'n.d.'
  const title = item.title.trim().replace(/\.$/, '')
  const venue = venueOrArxiv(item)
  const doiUrl = item.doi ? `https://doi.org/${item.doi.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')}` : item.url || ''

  switch (style) {
    case 'apa': {
      const a = formatAuthorsApa(authors)
      const parts = [a ? `${a} (${yr}).` : `(${yr}).`, `${title}.`]
      if (venue) parts.push(`${venue}.`)
      if (doiUrl) parts.push(doiUrl)
      return parts.join(' ')
    }
    case 'ieee': {
      const a = formatAuthorsIeee(authors)
      const parts: string[] = []
      if (a) parts.push(`${a},`)
      parts.push(`"${title},"`)
      if (venue) parts.push(`${venue},`)
      parts.push(`${yr}.`)
      if (item.doi) parts.push(`doi: ${item.doi}.`)
      return parts.join(' ')
    }
    case 'chicago': {
      const a = formatAuthorsChicago(authors)
      const parts: string[] = []
      if (a) parts.push(`${a.replace(/\.$/, '')}.`)
      parts.push(`"${title}."`)
      if (venue) parts.push(`${venue} (${yr}).`)
      else parts.push(`${yr}.`)
      if (doiUrl) parts.push(`${doiUrl}.`)
      return parts.join(' ')
    }
    case 'mla': {
      const a = formatAuthorsMla(authors)
      const parts: string[] = []
      if (a) parts.push(`${a.replace(/\.$/, '')}.`)
      parts.push(`"${title}."`)
      if (venue) parts.push(`${venue},`)
      parts.push(`${yr}.`)
      if (doiUrl) parts.push(`${doiUrl}.`)
      return parts.join(' ')
    }
  }
}

export function zoteroToCitation(item: ZoteroItem): CitationInput {
  return {
    key: item.key,
    title: item.title,
    authors: item.authors,
    year: item.year,
    publicationTitle: item.publicationTitle,
    itemType: item.itemType,
    doi: item.doi,
    url: item.url,
    arxivId: item.arxivId,
  }
}

export async function copyToClipboard(text: string): Promise<void> {
  await copyText(text)
}
