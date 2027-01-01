import { useCallback, useEffect, useRef, useState } from 'react'
import { type PaperNote, api, errorText } from './api'
import { DETACHED, NOTE_WINDOW } from './appWindow'
import { distillNoteSeen, recoverDistills, whenDistillSaved } from './distillStore'
import { t } from './i18n'
import { noteDrafts } from './noteDrafts'
import { noteWindows } from './noteWindows'
import { problemsChanged, syncSoon } from './offlineQueue'
import type { NoticesState } from './useNotices'

/** The notes on the paper: saved here as they are written, then sent to Zotero. */
export function usePaperNotes({
  notices,
  paper,
}: {
  notices: Pick<NoticesState, 'flashAnnUndo' | 'setAnnSyncError'>
  paper: { loadedRef: { readonly current: { id: string } | null } }
}) {
  const { flashAnnUndo, setAnnSyncError } = notices
  const { loadedRef } = paper

  const [paperNotes, setPaperNotes] = useState<PaperNote[]>([])
  /** Counts the notes saved or deleted: a list read before one of them is out of date. */
  const noteEdits = useRef(0)
  /** Shows the paper's notes as they are on this Mac now. */
  const showNotes = useCallback(async (docId: string) => {
    for (let seen = -1; seen !== noteEdits.current; ) {
      seen = noteEdits.current
      const notes = await api.paperNotesList(docId)
      if (loadedRef.current?.id !== docId) return
      if (seen === noteEdits.current) setPaperNotes(notes)
    }
    distillNoteSeen(docId)
  }, [])
  const syncNotesRef = useRef<(docId: string) => Promise<void>>(async () => {})

  const syncNotes = useCallback(
    async (docId: string) => {
      try {
        const done = await api.paperNotesSync(docId)
        await showNotes(docId)
        noteDrafts.tellOthers(docId)
        if (done.waiting) syncSoon()
        problemsChanged()
        if (done.keptBoth) flashAnnUndo(t('A note was also changed in Zotero. Both versions are kept.'))
      } catch {
        syncSoon()
      }
    },
    [showNotes, flashAnnUndo]
  )
  syncNotesRef.current = syncNotes
  const noteTimers = useRef(new Map<string, number>())
  /** Notes are saved here while they are written, and go to Zotero once the writing rests. */
  const sendNotes = useCallback((docId: string, delay = 4000) => {
    const timers = noteTimers.current
    window.clearTimeout(timers.get(docId))
    timers.set(
      docId,
      window.setTimeout(() => {
        timers.delete(docId)
        void syncNotesRef.current(docId)
      }, delay)
    )
  }, [])

  // What was being written when the app was closed or stopped, and notes changed in another window.
  useEffect(() => {
    const show = (docId: string) => loadedRef.current?.id === docId && void showNotes(docId).catch(() => {})
    const recover = () =>
      void noteDrafts.recover().then(ids =>
        ids.forEach(id => {
          noteEdits.current++
          show(id)
          sendNotes(id)
        })
      )
    recover()
    if (!DETACHED && !NOTE_WINDOW) recoverDistills()
    const off = noteDrafts.onOtherWindow(show)
    // A note's window that was closed right after a key may have left what was typed last.
    const offDistill = whenDistillSaved(id => {
      noteEdits.current++
      show(id)
      noteDrafts.tellOthers(id)
      sendNotes(id)
    })
    const offGone = noteWindows.onGone(() => window.setTimeout(recover, 400))
    return () => {
      off()
      offGone()
      offDistill()
    }
  }, [showNotes, sendNotes])

  /** Saves on this Mac; Zotero gets it a little later. Rejects when it could not be saved. `was`: the text that was edited. */
  const savePaperNote = useCallback(
    async (noteId: string | null, markdown: string, forDoc?: string, was: string | null = null) => {
      const id = forDoc ?? loadedRef.current?.id
      if (!id) throw new Error(t('Open a paper first'))
      noteEdits.current++
      try {
        const saved = await api.paperNoteSave(id, noteId, markdown, was)
        if (loadedRef.current?.id === id) {
          setPaperNotes(prev => (prev.some(n => n.id === noteId) ? prev.map(n => (n.id === noteId ? saved : n)) : [saved, ...prev.filter(n => n.id !== saved.id)]))
        }
        noteDrafts.tellOthers(id)
        sendNotes(id)
        return saved
      } finally {
        noteEdits.current++
      }
    },
    [sendNotes]
  )

  const deletePaperNote = useCallback(
    async (noteId: string) => {
      const id = loadedRef.current?.id
      if (!id) return
      noteEdits.current++
      try {
        await api.paperNoteDelete(id, noteId)
        if (loadedRef.current?.id === id) setPaperNotes(prev => prev.filter(n => n.id !== noteId))
        noteDrafts.tellOthers(id)
        sendNotes(id, 300)
      } catch (e) {
        setAnnSyncError(errorText(e))
      } finally {
        noteEdits.current++
      }
    },
    [sendNotes]
  )

  return { deletePaperNote, paperNotes, savePaperNote, sendNotes, setPaperNotes, showNotes, syncNotesRef }
}
export type PaperNotesState = ReturnType<typeof usePaperNotes>
