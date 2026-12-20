/** Local per-paper reading bookmarks stored independently of Zotero. */
export type Bookmark = {
  /** Sentence key `${unitId}:${sentenceIndex}`. */
  key: string
  /** Short plain-text preview shown in the edge TOC / bookmark list. */
  snippet: string
  /** Epoch milliseconds when the bookmark was pinned (latest wins on reopen). */
  createdAt: number
}

const STORAGE_PREFIX = 'readdikulus.bookmarks.v1:'

export function stripFormatting(raw: string): string {
  return raw
    .replace(/⟦M\d+⟧/g, '…')
    .replace(/[*`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function loadBookmarks(docId: string): Bookmark[] {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${docId}`)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (b): b is Bookmark =>
          b &&
          typeof b.key === 'string' &&
          b.key.includes(':') &&
          typeof b.snippet === 'string' &&
          typeof b.createdAt === 'number'
      )
      .sort((a, b) => b.createdAt - a.createdAt)
  } catch {
    return []
  }
}

export function saveBookmarks(docId: string, bookmarks: Bookmark[]): void {
  try {
    if (!bookmarks.length) {
      localStorage.removeItem(`${STORAGE_PREFIX}${docId}`)
    } else {
      localStorage.setItem(`${STORAGE_PREFIX}${docId}`, JSON.stringify(bookmarks))
    }
  } catch {
    /* ignore quota errors */
  }
}

export function latestBookmark(bookmarks: Bookmark[]): Bookmark | null {
  if (!bookmarks.length) return null
  return bookmarks.reduce((best, cur) => (cur.createdAt > best.createdAt ? cur : best), bookmarks[0]!)
}
