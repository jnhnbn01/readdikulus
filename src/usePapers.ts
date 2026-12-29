import { useCallback, useEffect, useRef, useState } from 'react'
import { type Meta, api } from './api'

const RECENT_KEY = 'openpaper.recent'

function loadRecent(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** The papers on this Mac and the ones opened last. */
export function usePapers() {
  const [papers, setPapers] = useState<Meta[]>([])
  const [recentIds, setRecentIds] = useState<string[]>(loadRecent)
  const recordRecent = useCallback((id: string) => {
    setRecentIds(prev => (prev[0] === id ? prev : [id, ...prev.filter(x => x !== id)].slice(0, 60)))
  }, [])
  // Also when a paper was removed, or goes on under another ID.
  const saved = useRef(recentIds)
  useEffect(() => {
    if (saved.current === recentIds) return
    saved.current = recentIds
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(recentIds))
    } catch {
      /* ignore quota errors */
    }
  }, [recentIds])

  const refreshList = useCallback(() => api.list().then(setPapers).catch(() => {}), [])
  useEffect(() => void refreshList(), [refreshList])

  return { papers, recentIds, recordRecent, refreshList, setPapers, setRecentIds }
}
export type PapersState = ReturnType<typeof usePapers>
