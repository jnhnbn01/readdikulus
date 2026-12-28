import { arxivIdOf, type Meta, type ZoteroItem, type ZoteroUpdateItemInput } from './api'

export const ZOTERO_TRASH_COL = '__trash__'
export const ZOTERO_UNFILED_COL = '__unfiled__'
export const ZOTERO_DUPLICATES_COL = '__duplicates__'
/** Papers opened to read (fetched and translated here) that were never saved to Zotero. */
export const ZOTERO_LOCAL_COL = '__local__'
export const ZOTERO_SAVED_PREFIX = '__saved__:'

export function isSmartView(col: string | null): boolean {
  return (
    col === ZOTERO_UNFILED_COL ||
    col === ZOTERO_DUPLICATES_COL ||
    col === ZOTERO_LOCAL_COL ||
    (!!col && col.startsWith(ZOTERO_SAVED_PREFIX))
  )
}

export function isSpecialView(col: string | null): boolean {
  return col === ZOTERO_TRASH_COL || isSmartView(col)
}

// ---- Saved Searches (Smart Collections) --------------------------------------------------

export type ReadFilter = 'all' | 'read' | 'unread'

export type SavedSearch = {
  id: string
  name: string
  query: string
  tags: string[]
  yearMin: string
  yearMax: string
  readFilter: ReadFilter
  collectionKey: string | null
}

const SAVED_SEARCHES_KEY = 'readdikulus.savedSearches.v1'

export function loadSavedSearches(): SavedSearch[] {
  try {
    const raw = JSON.parse(localStorage.getItem(SAVED_SEARCHES_KEY) ?? '[]') as unknown
    if (!Array.isArray(raw)) return []
    return raw.filter(
      (x): x is SavedSearch =>
        !!x && typeof x === 'object' && typeof (x as SavedSearch).id === 'string' && typeof (x as SavedSearch).name === 'string'
    )
  } catch {
    return []
  }
}

export function saveSavedSearches(list: SavedSearch[]) {
  try {
    localStorage.setItem(SAVED_SEARCHES_KEY, JSON.stringify(list))
  } catch {
    /* ignore */
  }
}

export function matchesSavedSearch(
  item: ZoteroItem,
  search: SavedSearch,
  byId: Map<string, Meta>
): boolean {
  if (search.collectionKey && !item.collections.includes(search.collectionKey)) return false
  if (search.tags.length > 0) {
    const itemTags = new Set(item.tags.map(t => t.toLowerCase()))
    for (const req of search.tags) {
      if (!itemTags.has(req.toLowerCase())) return false
    }
  }
  const yr = Number((item.year || '').match(/\d{4}/)?.[0] ?? NaN)
  if (search.yearMin.trim()) {
    const min = Number(search.yearMin.trim())
    if (Number.isFinite(min) && (!Number.isFinite(yr) || yr < min)) return false
  }
  if (search.yearMax.trim()) {
    const max = Number(search.yearMax.trim())
    if (Number.isFinite(max) && (!Number.isFinite(yr) || yr > max)) return false
  }
  if (search.readFilter !== 'all') {
    const meta = byId.get(`zotero-${item.key.toLowerCase()}`)
    const isRead = !!meta?.read
    if (search.readFilter === 'read' && !isRead) return false
    if (search.readFilter === 'unread' && isRead) return false
  }
  const q = search.query.trim().toLowerCase()
  if (q) {
    const hay = [
      item.title,
      item.shortTitle ?? '',
      item.publicationTitle ?? '',
      item.authors.join(' '),
      item.year,
      item.doi,
      item.arxivId ?? '',
      item.tags.join(' '),
    ]
      .join(' ')
      .toLowerCase()
    for (const token of q.split(/\s+/).filter(Boolean)) {
      if (!hay.includes(token)) return false
    }
  }
  return true
}

// ---- Color Tags --------------------------------------------------------------------------

export const TAG_COLORS = [
  '#dc2626', // red
  '#ea580c', // orange
  '#ca8a04', // amber
  '#16a34a', // green
  '#0d9488', // teal
  '#013377', // accent navy
  '#7c3aed', // purple
  '#db2777', // pink
] as const

const TAG_COLORS_KEY = 'readdikulus.tagColors.v1'

export function loadTagColors(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(TAG_COLORS_KEY) ?? '{}') as unknown
    if (!raw || typeof raw !== 'object') return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'string' && v.startsWith('#')) out[k.toLowerCase()] = v
    }
    return out
  } catch {
    return {}
  }
}

export function saveTagColors(map: Record<string, string>) {
  try {
    localStorage.setItem(TAG_COLORS_KEY, JSON.stringify(map))
  } catch {
    /* ignore */
  }
}

export function tagColorOf(tag: string, map: Record<string, string>): string | undefined {
  return map[tag.trim().toLowerCase()]
}

// ---- Duplicate Detection & Merge ---------------------------------------------------------

export type DuplicateReason = 'doi' | 'arxiv' | 'title'

export type DuplicateGroup = {
  id: string
  reason: DuplicateReason
  items: ZoteroItem[]
}

function normDoi(doi: string): string {
  return doi
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//, '')
    .replace(/^doi:\s*/, '')
}

function normArxiv(id: string | null): string {
  if (!id) return ''
  return id.trim().toLowerCase().replace(/^arxiv:/, '').replace(/v\d+$/, '')
}

function normTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\uac00-\ud7a3\u3040-\u30ff\u4e00-\u9fff]+/g, '')
}

/** Finds groups of likely duplicate papers by DOI, arXiv ID, or normalized title. */
export function findDuplicateGroups(items: ZoteroItem[]): DuplicateGroup[] {
  const parent = new Map<string, string>()
  const find = (k: string): string => {
    let cur = k
    while (parent.get(cur) && parent.get(cur) !== cur) {
      cur = parent.get(cur)!
    }
    parent.set(k, cur)
    return cur
  }
  const union = (a: string, b: string) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent.set(rb, ra)
  }

  for (const it of items) parent.set(it.key, it.key)

  const byDoi = new Map<string, string[]>()
  const byArxiv = new Map<string, string[]>()
  const byTitle = new Map<string, string[]>()
  const reasonByKey = new Map<string, DuplicateReason>()

  for (const it of items) {
    const d = normDoi(it.doi)
    if (d.length >= 6) {
      const arr = byDoi.get(d) ?? []
      arr.push(it.key)
      byDoi.set(d, arr)
    }
    const a = normArxiv(it.arxivId)
    if (a.length >= 7) {
      const arr = byArxiv.get(a) ?? []
      arr.push(it.key)
      byArxiv.set(a, arr)
    }
    const nt = normTitle(it.title)
    if (nt.length >= 12) {
      const arr = byTitle.get(nt) ?? []
      arr.push(it.key)
      byTitle.set(nt, arr)
    }
  }

  const linkMap = (m: Map<string, string[]>, reason: DuplicateReason) => {
    for (const keys of m.values()) {
      if (keys.length < 2) continue
      for (let i = 1; i < keys.length; i++) {
        union(keys[0]!, keys[i]!)
      }
      for (const k of keys) {
        if (!reasonByKey.has(k)) reasonByKey.set(k, reason)
      }
    }
  }
  linkMap(byDoi, 'doi')
  linkMap(byArxiv, 'arxiv')
  linkMap(byTitle, 'title')

  const groups = new Map<string, ZoteroItem[]>()
  for (const it of items) {
    const root = find(it.key)
    const arr = groups.get(root) ?? []
    arr.push(it)
    groups.set(root, arr)
  }

  const out: DuplicateGroup[] = []
  for (const [root, list] of groups) {
    if (list.length < 2) continue
    // Prefer items with PDFs, more collections/tags, or newer modified date as default primary.
    list.sort((a, b) => {
      const score = (x: ZoteroItem) =>
        (x.hasLocalPdf ? 4 : 0) +
        (x.hasCloudPdf || x.attachmentKey ? 2 : 0) +
        (x.doi ? 1 : 0) +
        (x.shortTitle ? 1 : 0) +
        x.collections.length +
        x.tags.length
      return score(b) - score(a) || b.dateModified.localeCompare(a.dateModified)
    })
    const reason =
      list.map(x => reasonByKey.get(x.key)).find(Boolean) ?? 'title'
    out.push({ id: root, reason, items: list })
  }
  return out
}

/** Builds a merged `ZoteroUpdateItemInput` that unions collections, tags, and missing fields into `primary`. */
export function buildMergedPatch(primary: ZoteroItem, others: ZoteroItem[]): ZoteroUpdateItemInput {
  const cols = new Set<string>(primary.collections)
  const tags: string[] = [...primary.tags]
  const seenTag = new Set(tags.map(t => t.toLowerCase()))

  let shortTitle = primary.shortTitle ?? ''
  let year = primary.year
  let doi = primary.doi
  let url = primary.url

  for (const o of others) {
    for (const c of o.collections) cols.add(c)
    for (const t of o.tags) {
      if (!seenTag.has(t.toLowerCase())) {
        seenTag.add(t.toLowerCase())
        tags.push(t)
      }
    }
    if (!shortTitle && o.shortTitle) shortTitle = o.shortTitle
    if (!year && o.year) year = o.year
    if (!doi && o.doi) doi = o.doi
    if (!url && o.url) url = o.url
  }

  return {
    title: primary.title,
    shortTitle,
    year,
    doi,
    url,
    tags,
    collections: [...cols],
  }
}

const bareArxiv = (id: string) => id.toLowerCase().replace(/v\d+$/, '')

/**
 * An arXiv paper's Zotero item and its copy on this Mac. The copy tied to Zotero comes before one that
 * was only opened to read: marks made on the other would never reach Zotero.
 */
export function findArxivPaper(papers: Meta[], allItems: ZoteroItem[], arxivId: string): { item?: ZoteroItem; copy?: Meta } {
  const id = bareArxiv(arxivId)
  const items = allItems.filter(it => it.arxivId && bareArxiv(it.arxivId) === id)
  for (const item of items) {
    const copy = papers.find(p => p.id === `zotero-${item.key.toLowerCase()}`)
    if (copy) return { item, copy }
  }
  return { item: items[0], copy: papers.find(p => bareArxiv(arxivIdOf(p.id) ?? '') === id) }
}

/**
 * Papers in the local library that are not in Zotero: not imported from it (`zotero-<key>`) and
 * not an arXiv paper whose ID any Zotero item carries. Newest first.
 */
export function localOnlyPapers(papers: Meta[], allItems: ZoteroItem[]): Meta[] {
  const inZotero = new Set(allItems.filter(it => it.arxivId).map(it => bareArxiv(it.arxivId!)))
  return papers
    .filter(p => !p.id.startsWith('zotero-'))
    .filter(p => {
      const ax = arxivIdOf(p.id)
      return !ax || !inZotero.has(bareArxiv(ax))
    })
    .sort((a, b) => b.addedAt - a.addedAt)
}
