import { api } from './api'

/**
 * What is being written in a note, kept at every key so that it survives the app being closed or stopped before the
 * next save. The save follows within a second and takes the draft away again.
 */
type Draft = { docId: string; id: string | null; text: string; was: string | null }
const KEY = 'readdikulus.noteDraft.'
// Two windows can have a note of the same paper open.
const own = Math.random().toString(36).slice(2, 8)
// Held as long as the window is there: the drafts of one that still is are its own business.
void navigator.locks?.request(KEY + own, () => new Promise(() => {}))
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('readdikulus.notes') : null

export const noteDrafts = {
  keep(draft: Draft) {
    try {
      localStorage.setItem(`${KEY}${own}.${draft.docId}`, JSON.stringify(draft))
    } catch {
      /* No room: the save that follows is what counts. */
    }
  },
  drop(docId: string) {
    localStorage.removeItem(`${KEY}${own}.${docId}`)
  },
  /** Saves the drafts that earlier runs left. Returns their papers. */
  async recover(): Promise<string[]> {
    const papers: string[] = []
    if ('__READDIKULUS_DETACHED__' in window || '__READDIKULUS_NOTE__' in window) return papers
    const open = ((await navigator.locks?.query())?.held ?? []).map(l => l.name ?? '').filter(n => n.startsWith(KEY))
    for (const key of Object.keys(localStorage).filter(k => k.startsWith(KEY) && !k.startsWith(KEY + own) && !open.some(n => k.startsWith(n + '.')))) {
      try {
        const d = JSON.parse(localStorage.getItem(key) ?? '') as Draft
        const text = d.text.trim()
        const there = (await api.paperNotesList(d.docId)).some(n => n.markdown === text)
        if (text && !there) {
          await api.paperNoteSave(d.docId, d.id, text, d.was)
          papers.push(d.docId)
        }
        localStorage.removeItem(key)
      } catch (e) {
        // One that can't be read is of no use; one that couldn't be saved is tried again next time.
        if (e instanceof SyntaxError) localStorage.removeItem(key)
      }
    }
    return papers
  },
  /** The notes of a paper were changed in this window. */
  tellOthers(docId: string) {
    channel?.postMessage(docId)
  },
  onOtherWindow(f: (docId: string) => void): () => void {
    const on = (e: MessageEvent) => f(String(e.data))
    channel?.addEventListener('message', on)
    return () => channel?.removeEventListener('message', on)
  },
}
