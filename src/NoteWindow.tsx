import { useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { api } from './api'
import { inTauri, NOTE_WINDOW, nativeMenu } from './appWindow'
import { NotesPanel, storeOpenNotes } from './Notes'
import { noteTarget } from './noteTarget'
import { beNoteWindow } from './noteWindows'
import { initialTheme } from './theme'
import { usePaperNotes } from './usePaperNotes'

const note = NOTE_WINDOW ?? { docId: '', noteId: null, title: '' }
const own = NOTE_WINDOW && beNoteWindow(note.docId, markdown => noteTarget()?.insert(markdown))
const shown = { id: note.noteId }
const onId = (id: string | null) => {
  shown.id = id ?? shown.id
  own?.shows(shown.id)
}
const loadedRef = { current: { id: note.docId } }

/** One note in a window of its own. It is saved, and sent to Zotero, just as it is beside the paper. */
export function NoteWindow() {
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const timer = useRef(0)
  const [loaded, setLoaded] = useState(false)
  const [at, setAt] = useState({ docId: note.docId, noteId: note.noteId })
  const store = usePaperNotes({
    notices: {
      setAnnSyncError: setError,
      flashAnnUndo: text => {
        window.clearTimeout(timer.current)
        setMessage(text)
        timer.current = window.setTimeout(() => setMessage(null), 4000)
      },
    },
    paper: { loadedRef },
  })
  const { showNotes } = store
  useEffect(() => {
    void showNotes(at.docId)
      .catch(e => setError(String(e)))
      .finally(() => setLoaded(true))
  }, [showNotes, at.docId])
  // The paper was added to Zotero and goes on under another ID, with its notes.
  useEffect(() => {
    const off = listen<{ meta: { id: string }; moved: string[] }>('paper-moved', e => {
      const { meta, moved } = e.payload
      if (!moved.includes(loadedRef.current.id)) return
      void storeOpenNotes().finally(() => {
        loadedRef.current = { id: meta.id }
        own?.moved(meta.id)
        setLoaded(false)
        setAt({ docId: meta.id, noteId: shown.id })
      })
    })
    return () => void off.then(un => un()).catch(() => {})
  }, [])
  useEffect(() => {
    if (inTauri) void api.setWindowAppearance(initialTheme() === 'dark').catch(() => {})
    const close = () => void storeOpenNotes().finally(() => void getCurrentWindow().close().catch(() => {}))
    if (!nativeMenu) return
    // ⌘W and ⌘Z are the menu's.
    const off = listen<string>(
      'menu',
      e => {
        if (e.payload === 'close-tab') close()
        else if (e.payload === 'undo') document.execCommand('undo')
      },
      { target: getCurrentWindow().label }
    )
    return () => void off.then(un => un()).catch(() => {})
  }, [])

  return (
    <div className="note-window">
      <div className="note-window-bar" data-tauri-drag-region />
      <NotesPanel
        key={at.docId}
        docId={at.docId}
        docTitle={note.title}
        notes={store.paperNotes}
        error={error}
        showNote={null}
        onNoteShown={() => {}}
        onSave={store.savePaperNote}
        onRest={docId => store.sendNotes(docId, 300)}
        onDelete={store.deletePaperNote}
        onCopy={() => {}}
        onExport={() => {}}
        alone={{ noteId: at.noteId, loaded, onId }}
      />
      {message && <div className="ann-undo-toast" role="status" aria-live="polite">{message}</div>}
    </div>
  )
}
