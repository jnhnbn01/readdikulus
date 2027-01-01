// What the reader distilled of each paper: read once, kept here while it is written, and saved as they write.
import { useSyncExternalStore } from 'react'
import { distilled } from './aids'
import { api, errorText, type Distill, type Lang } from './api'

export type DistillState = {
  distill: Distill
  loaded: boolean
  /** Written and not on disk yet. */
  dirty: boolean
  /** The comparison being made, for stopping it. */
  comparing: string | null
  error: string | null
}
const NONE: DistillState = { distill: { title: '', text: '', updatedAt: 0, compared: '', comments: [], hints: 0 }, loaded: false, dirty: false, comparing: null, error: null }

const states = new Map<string, DistillState>()
const timers = new Map<string, number>()
const listeners = new Set<() => void>()
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}
const now = (docId: string) => states.get(docId) ?? NONE
const patch = (docId: string, p: Partial<DistillState>) => {
  states.set(docId, { ...now(docId), ...p })
  listeners.forEach(f => f())
}
export const useDistill = (docId: string) => useSyncExternalStore(subscribe, () => now(docId))

/** Reads what is saved, unless something written here is newer. */
export async function loadDistill(docId: string) {
  try {
    const distill = await api.distillGet(docId)
    if (!now(docId).dirty && !now(docId).comparing) patch(docId, { distill, loaded: true, error: null })
  } catch (e) {
    if (!now(docId).loaded) patch(docId, { error: errorText(e) })
  }
}

export async function saveDistill(docId: string) {
  window.clearTimeout(timers.get(docId))
  const { distill, dirty } = now(docId)
  if (!dirty) return
  try {
    await api.distillSave(docId, distill)
    // What was written meanwhile is still to be saved.
    if (now(docId).distill === distill) patch(docId, { dirty: false, error: null })
  } catch (e) {
    patch(docId, { error: errorText(e) })
  }
}
export function change(docId: string, p: Partial<Distill>) {
  patch(docId, { distill: { ...now(docId).distill, ...p }, dirty: true })
  window.clearTimeout(timers.get(docId))
  timers.set(docId, window.setTimeout(() => void saveDistill(docId), 500))
}
window.addEventListener('pagehide', () => states.forEach((_, id) => void saveDistill(id)))

let seq = 0
/** Holds the text against the paper and the AI's own, which is written first if it is not there yet. */
export async function compare(docId: string, lang: Lang) {
  if (now(docId).comparing) return
  const request = `compare-${Date.now().toString(36)}-${++seq}`
  const mine = () => now(docId).comparing === request
  patch(docId, { comparing: request, error: null })
  if (!distilled.now(docId, lang).data) {
    await distilled.make(docId, lang)
    if (!mine()) return
    if (!distilled.now(docId, lang).data) return patch(docId, { comparing: null })
  }
  const { text } = now(docId).distill
  try {
    const comments = await api.distillCompare(docId, text, lang, request)
    if (!mine()) return
    patch(docId, { comparing: null })
    change(docId, { comments, compared: text })
  } catch (e) {
    if (mine()) patch(docId, { comparing: null, error: errorText(e) })
  }
}
export function stopCompare(docId: string, lang: Lang) {
  const request = now(docId).comparing
  patch(docId, { comparing: null })
  distilled.stop(docId, lang)
  if (request) void api.askStop(request).catch(() => {})
}
