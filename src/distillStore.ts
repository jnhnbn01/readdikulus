// What the reader distilled of each paper: read once, kept here while it is written, and saved as they write. What is not on
// disk yet is kept as a draft at every key, so that it survives the app being closed or stopped.
import { useSyncExternalStore } from 'react'
import { distilled } from './aids'
import { api, errorText, type Distill, type Lang } from './api'

export type DistillState = {
  distill: Distill
  loaded: boolean
  /** Written and not on disk yet. */
  dirty: boolean
  /** It could not be saved; it is tried again. */
  failed: boolean
  /** The comparison being made, for stopping it. */
  comparing: string | null
  error: string | null
}
const NONE: DistillState = { distill: { title: '', text: '', updatedAt: 0, compared: '', comments: [], hints: 0 }, loaded: false, dirty: false, failed: false, comparing: null, error: null }

const states = new Map<string, DistillState>()
const timers = new Map<string, number>()
const saving = new Map<string, Promise<void>>()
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

const DRAFT = 'readdikulus.distillDraft.'
const draft = {
  keep(docId: string, d: Distill) {
    try {
      localStorage.setItem(DRAFT + docId, JSON.stringify(d))
    } catch {
      /* No room: the save that follows is what counts. */
    }
  },
  read(docId: string): Distill | null {
    try {
      const d = JSON.parse(localStorage.getItem(DRAFT + docId) ?? 'null') as Distill | null
      return d && typeof d.text === 'string' && Array.isArray(d.comments) ? d : null
    } catch {
      return null
    }
  },
  drop: (docId: string) => localStorage.removeItem(DRAFT + docId),
}
/** What a draft is for: all but the name, and the note it is kept in. */
const words = (d: Distill) => JSON.stringify([d.text, d.compared, d.comments, d.hints])
/** Another window saved the Distill of a paper. */
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('readdikulus.distill') : null
channel?.addEventListener('message', e => now(String(e.data)).loaded && void loadDistill(String(e.data)))

/** It is a note as well: the list of notes shows it, and Zotero gets it. */
let onSaved: ((docId: string) => void) | null = null
export const whenDistillSaved = (f: (docId: string) => void) => {
  onSaved = f
  return () => {
    if (onSaved === f) onSaved = null
  }
}
/** The notes of a paper were read again: one of them may be this, changed in Zotero or another window. */
export const distillNoteSeen = (docId: string) => void (now(docId).loaded && !now(docId).dirty && loadDistill(docId))

/** Reads what is saved, unless something written here is newer. What an earlier run could not save any more is saved now. */
export async function loadDistill(docId: string) {
  try {
    const distill = await api.distillGet(docId)
    if (now(docId).dirty || now(docId).comparing) return
    const left = draft.read(docId)
    if (left && left.updatedAt >= distill.updatedAt && words(left) !== words(distill)) {
      patch(docId, { loaded: true, error: null })
      change(docId, left)
    } else {
      if (left) draft.drop(docId)
      patch(docId, { distill, loaded: true, error: null })
    }
  } catch (e) {
    if (!now(docId).loaded) patch(docId, { error: errorText(e) })
  }
}
/** Saves what earlier runs left of papers that may not be opened for long. */
export function recoverDistills() {
  for (const key of Object.keys(localStorage)) if (key.startsWith(DRAFT)) void loadDistill(key.slice(DRAFT.length))
}

/** One save at a time, so that an older text never arrives after a newer one. */
export async function saveDistill(docId: string): Promise<void> {
  window.clearTimeout(timers.get(docId))
  while (saving.has(docId)) await saving.get(docId)
  const { distill, dirty } = now(docId)
  if (!dirty) return
  const run = api.distillSave(docId, distill).then(
    kept => {
      channel?.postMessage(docId)
      onSaved?.(docId)
      // What was written meanwhile is still to be saved.
      if (now(docId).distill !== distill) return patch(docId, { failed: false, error: null })
      draft.drop(docId)
      patch(docId, { distill: { ...distill, text: kept.text === distill.text.trim() ? distill.text : kept.text, updatedAt: kept.updatedAt, note: kept.note }, dirty: false, failed: false, error: null })
    },
    e => {
      patch(docId, { failed: true, error: errorText(e) })
      timers.set(docId, window.setTimeout(() => void saveDistill(docId), 5000))
    }
  )
  saving.set(docId, run)
  await run
  saving.delete(docId)
}
export function change(docId: string, p: Partial<Distill>) {
  const distill = { ...now(docId).distill, ...p }
  patch(docId, { distill, dirty: true })
  draft.keep(docId, distill)
  window.clearTimeout(timers.get(docId))
  timers.set(docId, window.setTimeout(() => void saveDistill(docId), 500))
}
const saveAll = () => states.forEach((s, id) => s.dirty && void saveDistill(id))
window.addEventListener('blur', saveAll)
window.addEventListener('pagehide', saveAll)
document.addEventListener('visibilitychange', () => document.hidden && saveAll())

let seq = 0
/** Holds the text against the paper and the AI's own, which is written first if it is not there yet. */
export async function compare(docId: string, lang: Lang) {
  if (now(docId).comparing) return
  const request = `compare-${Date.now().toString(36)}-${++seq}`
  const mine = () => now(docId).comparing === request
  patch(docId, { comparing: request, error: null })
  if (!distilled.now(docId, lang).data) {
    // Being written already, or from now on: either way it is waited for.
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
