// Where each paper is in the reading workflow (to read → reading → done, or revisit), how far it
// has been read, and when it was last opened. Kept in localStorage and shared by every window.

import { useSyncExternalStore } from 'react'

export type ReadingStatus = 'inbox' | 'reading' | 'done' | 'revisit'

export const READING_STATUSES: ReadingStatus[] = ['inbox', 'reading', 'done', 'revisit']

export type ReadingInfo = {
  status?: ReadingStatus
  /** 0–1, how far down the paper the reader has scrolled at most recently. */
  progress?: number
  openedAt?: number
  title?: string
  /** The page one was on, from 0, and how many there are; only where the PDF was read. */
  page?: number
  pages?: number
  /** The section one was in. */
  section?: string
}

const KEY = 'readdikulus.reading.v1'
const listeners = new Set<() => void>()

function load(): Record<string, ReadingInfo> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, ReadingInfo>) : {}
  } catch {
    return {}
  }
}

let data = load()
let saveTimer = 0

function emit() {
  for (const f of listeners) f()
}

function save(now = false) {
  const write = () => {
    saveTimer = 0
    try {
      localStorage.setItem(KEY, JSON.stringify(data))
    } catch {
      /* ignore quota errors */
    }
  }
  if (now) {
    window.clearTimeout(saveTimer)
    write()
  } else if (!saveTimer) {
    saveTimer = window.setTimeout(write, 800)
  }
}

window.addEventListener('storage', e => {
  if (e.key !== KEY) return
  data = load()
  emit()
})

function patch(id: string, next: Partial<ReadingInfo>, now = false) {
  data = { ...data, [id]: { ...data[id], ...next } }
  save(now)
  emit()
}

export function readingOf(id: string): ReadingInfo {
  return data[id] ?? {}
}

export function setReadingStatus(id: string, status: ReadingStatus | null, title?: string) {
  if (status === null) {
    const { status: _drop, ...rest } = data[id] ?? {}
    data = { ...data, [id]: rest }
    save(true)
    emit()
    return
  }
  patch(id, title ? { status, title } : { status }, true)
}

/** A paper was opened: remember when, and move a new one into "reading". */
export function noteOpened(id: string, title: string) {
  const cur = data[id]
  patch(id, { openedAt: Date.now(), title, status: cur?.status ?? 'reading' }, true)
}

export function noteProgress(id: string, progress: number, page?: number, pages?: number) {
  const p = Math.max(0, Math.min(1, progress))
  const cur = data[id]
  if (Math.abs((cur?.progress ?? 0) - p) < 0.01 && (page === undefined || cur?.page === page)) return
  patch(id, page === undefined ? { progress: p } : { progress: p, page, pages })
}

export function noteSection(id: string, section: string) {
  if (data[id]?.section !== section) patch(id, { section })
}

export function useReading(): Record<string, ReadingInfo> {
  return useSyncExternalStore(
    f => {
      listeners.add(f)
      return () => listeners.delete(f)
    },
    () => data
  )
}

/** Papers worth continuing: opened, not finished, most recent first. */
export function continueCandidates(all: Record<string, ReadingInfo>, limit = 4): { id: string; info: ReadingInfo }[] {
  return Object.entries(all)
    .filter(([, v]) => v.openedAt && v.status !== 'done' && (v.progress ?? 0) < 0.97)
    .sort((a, b) => (b[1].openedAt ?? 0) - (a[1].openedAt ?? 0))
    .slice(0, limit)
    .map(([id, info]) => ({ id, info }))
}
