import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Doc } from './api'
import { loadBookmarks, saveBookmarks, stripFormatting, type Bookmark } from './bookmarks'

/** Fired after a paper's bookmarks change, so its other views show them too. */
const CHANGED = 'readdikulus:bookmarks-changed'

/** The paper's bookmarks, shared by the text view, the PDF and the translation panel. */
export function useBookmarks(doc: Doc, tr: Record<string, string[]>, preferTranslation: boolean) {
  const [bookmarks, setBookmarks] = useState<Bookmark[]>(() => loadBookmarks(doc.id))
  useEffect(() => {
    const load = () => setBookmarks(loadBookmarks(doc.id))
    load()
    const onChange = (e: Event) => {
      if ((e as CustomEvent<string>).detail === doc.id) load()
    }
    window.addEventListener(CHANGED, onChange)
    return () => window.removeEventListener(CHANGED, onChange)
  }, [doc.id])

  const snippet = useCallback(
    (key: string): string => {
      const [unitId, idx] = key.split(':').map(Number) as [number, number]
      const translated = preferTranslation ? stripFormatting(tr[String(unitId)]?.[idx] ?? '') : ''
      if (translated) return translated.slice(0, 72)
      for (const b of doc.blocks) {
        const unit = b.kind === 'heading' || b.kind === 'para' ? b.unit : b.kind === 'figure' || b.kind === 'table' ? b.caption : null
        if (unit?.id === unitId) return stripFormatting(unit.sentences[idx] ?? unit.sentences.join(' ')).slice(0, 72)
      }
      return ''
    },
    [doc.blocks, tr, preferTranslation]
  )

  const save = useCallback(
    (next: Bookmark[]) => {
      saveBookmarks(doc.id, next)
      window.dispatchEvent(new CustomEvent(CHANGED, { detail: doc.id }))
    },
    [doc.id]
  )
  const removeBookmark = useCallback((key: string) => save(loadBookmarks(doc.id).filter(b => b.key !== key)), [doc.id, save])
  const toggleBookmark = useCallback(
    (key: string) => {
      const now = loadBookmarks(doc.id)
      if (now.some(b => b.key === key)) removeBookmark(key)
      else save([{ key, snippet: snippet(key), createdAt: Date.now() }, ...now])
    },
    [doc.id, save, snippet, removeBookmark]
  )
  const bookmarkedKeys = useMemo(() => new Set(bookmarks.map(b => b.key)), [bookmarks])
  return { bookmarks, bookmarkedKeys, toggleBookmark, removeBookmark }
}
