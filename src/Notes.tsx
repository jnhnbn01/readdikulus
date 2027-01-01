import { namedIn, Shown } from './Shown'
import { Blank } from './Blank'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, errorText, type PaperNote, type Doc } from './api'
import { APPEARANCE, setAppearance, useAppearance } from './appearance'
import { Glyph } from './Glyph'
import { t, tError, useT } from './i18n'
import { LiveMarkdown } from './LiveMarkdown'
import { newHistory, type EditHistory, type LivePage } from './liveEditor'
import { insertBlock } from './markdownLines'
import { loadDistill, useDistill } from './distillStore'
import { noteDrafts } from './noteDrafts'
import { withoutPictures } from './notePictures'
import { openNoteTarget } from './noteTarget'
import { noteWindows, useNoteWindows } from './noteWindows'
import { SizeStepper } from './SizeStepper'

type SaveNote = (noteId: string | null, markdown: string, docId: string, was: string | null) => Promise<PaperNote>

/** A note that is open. It outlives its panel: another tab or paper may be opened over it while it is being saved. */
type Open = {
  key: number
  docId: string
  id: string | 'new'
  text: string
  /** The text as it was last saved, and as the list had it then. */
  saved: string
  listed: string
  big: boolean
  caret: { current?: number }
  history: EditHistory
  save: SaveNote
  /** Draws the panel again, if it is there. */
  tell: () => void
  timer: number
  /** When the text first differed from what is saved. */
  since: number
  running: Promise<void> | null
  failed: string | null
}
const opened = new Map<string, Open>()
let count = 0
const openNote = (docId: string, n: PaperNote | null, save: SaveNote, tell: () => void): Open => {
  const text = n?.markdown ?? ''
  return {
    key: ++count, docId, id: n?.id ?? 'new', text, saved: text, listed: text, big: false, caret: n ? {} : { current: 0 }, history: newHistory(),
    save, tell, timer: 0, since: 0, running: null, failed: null,
  }
}
const changed = (o: Open) => o.text.trim() !== o.saved.trim()

/** Saves when the writing pauses, and every few seconds while it doesn't. */
const PAUSE = 700
const LONGEST = 3000

/** Saves what is written; false when that failed, and then it is tried again. An emptied note is left as it was. */
async function store(o: Open): Promise<boolean> {
  window.clearTimeout(o.timer)
  while (o.running) await o.running
  if (!changed(o) || !o.text.trim()) {
    noteDrafts.drop(o.docId)
    return true
  }
  const text = o.text
  o.running = o
    .save(o.id === 'new' ? null : o.id, text, o.docId, o.id === 'new' ? null : o.listed)
    .then(
      n => {
        o.id = n.id
        o.saved = text
        o.listed = n.markdown
        o.failed = null
        o.since = Date.now()
        if (!changed(o)) noteDrafts.drop(o.docId)
      },
      e => {
        o.failed = errorText(e)
        o.timer = window.setTimeout(() => void store(o), 5000)
      }
    )
    .finally(() => {
      o.running = null
    })
  await o.running
  o.tell()
  return !o.failed
}

function wrote(o: Open, text: string) {
  const was = changed(o)
  o.text = text
  if (!was) o.since = Date.now()
  if (!changed(o)) {
    window.clearTimeout(o.timer)
    noteDrafts.drop(o.docId)
  } else {
    noteDrafts.keep({ docId: o.docId, id: o.id === 'new' ? null : o.id, text, was: o.id === 'new' ? null : o.listed })
    window.clearTimeout(o.timer)
    o.timer = window.setTimeout(() => void store(o), Math.max(0, Math.min(PAUSE, o.since + LONGEST - Date.now())))
  }
  if (was !== changed(o)) o.tell()
}

const storeAll = () => opened.forEach(o => void store(o))
window.addEventListener('blur', storeAll)
window.addEventListener('pagehide', storeAll)
document.addEventListener('visibilitychange', () => document.hidden && storeAll())

/** What a card says of a note: its first line, and the start of the rest. */
function brief(markdown: string): { title: string; rest: string } {
  const lines = withoutPictures(markdown, '$1')
    .replace(/^\s*```.*$/gm, '')
    .replace(/\$\$[^$]+\$\$/g, '')
    .split('\n')
    .map(l =>
      l
        .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*•]\s+|\d+\.\s+)/, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/⟦\d+: ([^⟧]*)⟧/g, '$1')
        .replace(/\*\*|`|<\/?(?:u|s|sub|sup)>|(?<![\w*])\*(?=\S)|(?<=\S)\*(?![\w*])/g, '')
        // The name under a picture or table.
        .replace(/^\[([^\]]+)\]$/, '$1')
        .trim()
    )
    // The bars of a table.
    .map(l => (/^\|.*\|$/.test(l) ? l.slice(1, -1).split('|').map(c => c.trim()).filter(c => c && !/^:?-+:?$/.test(c)).join(' · ') : l))
    .filter(l => l && !/^(-{3,}|\*{3,}|_{3,}|\$\$)$/.test(l))
    .filter((l, i, all) => l !== all[i - 1])
  return { title: lines[0] ?? (markdown.includes('$$') ? '$$ … $$' : ''), rest: lines.slice(1).join(' ').slice(0, 240) }
}

const stateName = (s: PaperNote['syncState']) => (s === 'synced' ? t('Synced with Zotero') : s === 'local' ? t('Saved locally') : t('Pending sync to Zotero'))

/** The notes on the paper: Markdown, kept as child notes in Zotero. */
export function NotesPanel({
  docId,
  doc,
  docTitle,
  notes,
  error,
  showNote,
  onNoteShown,
  onSave,
  onRest,
  onDelete,
  onDistill,
  onOrganize,
  organizing = false,
  onCopy,
  onExport,
  alone,
}: {
  docId: string
  /** The paper, to show the figure or table a note is about. */
  doc?: Doc
  docTitle: string
  notes: PaperNote[]
  error: string | null
  /** A note to open the notes at; `onNoteShown` is called once it is in view. */
  showNote: string | null
  onNoteShown: () => void
  /** Rejects when the note could not be saved. */
  onSave: SaveNote
  /** The writing is done for now: Zotero can have it. */
  onRest: (docId: string) => void
  onDelete: (noteId: string) => Promise<void>
  /** Opens what was distilled, which is one of the notes, where it is written. */
  onDistill?: () => void
  /** Has AI make one note of the highlights and notes; `organizing` while it does. */
  onOrganize?: () => void
  organizing?: boolean
  onCopy: () => Promise<void> | void
  onExport: () => void
  /** In a window of its own: only this note, `null` for a new one. `onId` tells which one it is, once it is saved. */
  alone?: { noteId: string | null; loaded: boolean; onId: (id: string | null) => void }
}) {
  useT()
  useNoteWindows()
  const { distill } = useDistill(docId)
  const isDistill = (n: PaperNote) => !!onDistill && !alone && (n.id === distill.note || (!!distill.note && n.zoteroKey === distill.note))
  useEffect(() => void (onDistill && loadDistill(docId)), [docId, !onDistill])
  const [windowError, setWindowError] = useState<string | null>(null)
  const [, redraw] = useState(0)
  const [sizing, setSizing] = useState(false)
  const [copied, setCopied] = useState(false)
  const { noteFont } = useAppearance()
  const refresh = useCallback(() => redraw(n => n + 1), [])
  const page = useRef<LivePage | null>(null)
  const o = opened.get(docId)
  if (o) {
    o.save = onSave
    o.tell = refresh
  }

  // The open note was changed in Zotero or in another window, and nothing is being written here.
  useEffect(() => {
    const o = opened.get(docId)
    const now = o && notes.find(n => n.id === o.id)
    if (!now || now.markdown === o.listed || o.running || changed(o)) return
    if (page.current && !page.current.adopt(now.markdown)) return
    o.text = o.saved = o.listed = now.markdown
    refresh()
  }, [notes, docId, refresh])

  /** False when it could not be saved: the note then stays open. */
  const save = async () => {
    const o = opened.get(docId)
    if (!o) return false
    if (!(await store(o))) return false
    onRest(docId)
    return true
  }
  const show = async (n: PaperNote | null) => {
    const elsewhere = n && !alone && noteWindows.of(docId, n.id)
    if (elsewhere) return noteWindows.focus(elsewhere)
    if (n && isDistill(n)) return onDistill!()
    if (opened.has(docId) && !(await save())) return
    opened.set(docId, openNote(docId, n, onSave, refresh))
    refresh()
  }
  /** Back to the list, with what was written saved. */
  const close = async () => {
    if (!(await save())) return
    opened.delete(docId)
    refresh()
  }
  /** Moves a note to a window of its own; it is written there and no longer here. */
  const toWindow = async (id: string | null) => {
    setWindowError(null)
    const elsewhere = id && noteWindows.of(docId, id)
    if (elsewhere) return noteWindows.focus(elsewhere)
    const mine = opened.get(docId)
    if (mine && (mine.id === 'new' ? id === null : mine.id === id)) {
      if (!(await save())) return
      if (mine.id !== 'new') id = mine.id
      opened.delete(docId)
      refresh()
    }
    try {
      await api.openNoteWindow(docId, id, docTitle)
    } catch (e) {
      setWindowError(errorText(e))
    }
  }
  const size = useCallback(
    (big: boolean) => {
      const o = opened.get(docId)
      if (o) o.big = big
      refresh()
    },
    [docId, refresh]
  )

  useEffect(() => {
    const n = showNote && notes.find(n => n.id === showNote)
    if (!n) return
    onNoteShown()
    if (opened.get(docId)?.id !== n.id) void show(n)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showNote, notes, onNoteShown])

  // In its own window the note is open from the start.
  const started = useRef(false)
  useEffect(() => {
    if (!alone?.loaded || started.current) return
    const n = notes.find(n => n.id === alone.noteId)
    if (alone.noteId && !n) return
    started.current = true
    void show(n ?? null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alone?.loaded, notes])
  const openId = o && o.id !== 'new' ? o.id : null
  const onId = alone?.onId
  useEffect(() => onId?.(openId), [onId, openId])

  const shown = !!o
  useEffect(() => {
    if (!shown) return
    return openNoteTarget({
      insert: block => {
        const o = opened.get(docId)
        if (!o) return false
        if (page.current) page.current.insert(block)
        else wrote(o, insertBlock(o.text, o.text.length, block).text)
        return true
      },
    })
  }, [shown, docId])

  // Leaving the panel leaves nothing unsaved.
  useEffect(
    () => () => {
      const o = opened.get(docId)
      if (o) void store(o)
    },
    [docId]
  )

  useEffect(() => {
    if (!sizing) return
    const off = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key !== 'Escape' : (e.target as Element).closest?.('.note-size')) return
      if (e instanceof KeyboardEvent) {
        e.preventDefault()
        e.stopPropagation()
      }
      setSizing(false)
    }
    window.addEventListener('pointerdown', off, true)
    window.addEventListener('keydown', off, true)
    return () => {
      window.removeEventListener('pointerdown', off, true)
      window.removeEventListener('keydown', off, true)
    }
  }, [sizing])

  const big = !!o?.big
  useEffect(() => {
    if (!big) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return
      e.preventDefault()
      e.stopPropagation()
      size(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [big, size])

  if (o) {
    const dirty = changed(o) && !!o.text.trim()
    const state = notes.find(n => n.id === o.id)?.syncState ?? 'local'
    const name = o.id === 'new' ? t('New note') : t('Edit note')
    const body = (
      <>
        <div className="note-bar">
          {!big && !alone && (
            <button type="button" className="ico" onClick={() => void close()} title={t('Back to the notes')} aria-label={t('Back to the notes')}><Glyph name="back" /></button>
          )}
          <span className="note-bar-name" title={alone ? docTitle : undefined}>{big || alone ? docTitle : o.id === 'new' ? t('New note') : (notes.find(n => n.id === o.id)?.dateModified?.slice(0, 10) ?? '')}</span>
          {(o.id !== 'new' || dirty) && (
            <span className="note-saved" role="status" title={dirty ? t('Saving…') : stateName(state)}>
              <span className={`ann-state ${dirty ? 'pending-update' : state}`} aria-hidden="true" />
              {o.failed ? t('Not saved') : dirty ? t('Saving…') : t('Saved')}
            </span>
          )}
          <span className="note-size">
            <button type="button" className={`ico${sizing ? ' on' : ''}`} aria-expanded={sizing} onClick={() => setSizing(v => !v)} title={t('Text size of the note')} aria-label={t('Text size of the note')}>
              <Glyph name="textSize" />
            </button>
            {sizing && (
              <SizeStepper label={t('Text size of the note')} area={big ? 'bigNote' : 'note'} value={noteFont} min={APPEARANCE.noteFont.min} max={APPEARANCE.noteFont.max} onChange={noteFont => setAppearance({ noteFont })} />
            )}
          </span>
          {!alone && (
            <>
              <button type="button" className="ico" onClick={() => void toWindow(o.id === 'new' ? null : o.id)} title={t('Open in its own window')} aria-label={t('Open in its own window')}>
                <Glyph name="window" />
              </button>
              <button type="button" className="ico" onClick={() => size(!big)} title={big ? t('Back to the sidebar') : t('Write in a large view')} aria-label={big ? t('Back to the sidebar') : t('Write in a large view')}>
                <Glyph name={big ? 'shrink' : 'fit'} />
              </button>
            </>
          )}
        </div>
        {(o.failed ?? windowError ?? error) && <div className="ann-error" role="alert">{o.failed ?? windowError ?? error}</div>}
        <div className="note-page">
          <LiveMarkdown
            key={`${o.key}:${big}`}
            value={o.text}
            caret={o.caret}
            history={o.history}
            page={page}
            placeholder={t('Write in Markdown…')}
            onChange={text => wrote(o, text)}
            onSubmit={() => void save()}
          />
        </div>
      </>
    )
    if (!big) return <section className="notes-panel note-open" aria-label={name}>{body}</section>
    return createPortal(
      <div className="modal-back" onMouseDown={e => e.target === e.currentTarget && size(false)}>
        <div className="modal note-dialog" role="dialog" aria-modal="true" aria-label={name}>{body}</div>
      </div>,
      document.body
    )
  }

  if (alone) return <section className="notes-panel" aria-label="Note">{alone.loaded && alone.noteId && !notes.some(n => n.id === alone.noteId) && <div className="ann-empty">{t('This note is no longer there.')}</div>}</section>

  return (
    <section className="notes-panel" aria-label="Note">
      <div className="ann-ide-bar">
        <button type="button" className="ann-add-btn ico" onClick={() => void show(null)} title={t('New note')} aria-label={t('New note')}><Glyph name="plus" /></button>
        {onOrganize && (
          <button type="button" className={`ann-add-btn ico${organizing ? ' busy' : ''}`} disabled={organizing} onClick={onOrganize} title={organizing ? t('Making a note…') : t('Organize highlights into a structured study note with AI')} aria-label={organizing ? t('Making a note…') : t('AI organize')}><Glyph name="wand" /></button>
        )}
        <div className="ann-ide-bar-right">
          <button
            type="button"
            className={`ann-card-icon-btn${copied ? ' on' : ''}`}
            onClick={() => {
              void Promise.resolve(onCopy()).then(() => {
                setCopied(true)
                window.setTimeout(() => setCopied(false), 1800)
              })
            }}
            title={t('Copy Markdown note')}
            aria-label={t('Copy Markdown note')}
          >
            <Glyph name={copied ? 'check' : 'copy'} size={14} />
          </button>
          <button type="button" className="ann-card-icon-btn" onClick={onExport} title={t('Export notes & highlights as Markdown')} aria-label={t('Export notes & highlights as Markdown')}>
            <Glyph name="download" size={14} />
          </button>
        </div>
      </div>
      {(windowError ?? error) && <div className="ann-error" role="alert">{windowError ?? error}</div>}
      <div className="ann-list note-list">
        {notes.map(n => {
          const { title, rest } = brief(n.markdown)
          const away = !!noteWindows.of(docId, n.id)
          return (
            <article key={n.id} className={`note-card${away ? ' away' : ''}${isDistill(n) ? ' distill' : ''}`} data-note={n.id} onClick={() => void show(n)}>
              <button type="button" className="note-card-title">{isDistill(n) && <Glyph name="distill" size={14} />}{title || t('Empty note')}</button>
              {rest && <p className="note-card-rest">{rest}</p>}
              <Shown doc={doc} labels={namedIn(n.markdown, 1)} />
              <div className="note-card-head">
                <span
                  className={`ann-state ${n.problem ? 'problem' : n.syncState}`}
                  title={n.problem ? tError(n.problem) : stateName(n.syncState)}
                />
                <span className="note-card-meta">{away ? t('Open in another window') : n.dateModified ? n.dateModified.slice(0, 10) : t('Local')}</span>
                <button
                  type="button"
                  className="ann-card-icon-btn"
                  onClick={e => {
                    e.stopPropagation()
                    void toWindow(n.id)
                  }}
                  title={away ? t('Show its window') : t('Open in its own window')}
                  aria-label={away ? t('Show its window') : t('Open in its own window')}
                >
                  <Glyph name="window" size={13} />
                </button>
                <button
                  type="button"
                  className="ann-card-icon-btn danger"
                  disabled={away}
                  onClick={e => {
                    e.stopPropagation()
                    void onDelete(n.id)
                  }}
                  title={t('Delete')}
                  aria-label={t('Delete')}
                >
                  <Glyph name="trash" size={13} />
                </button>
              </div>
            </article>
          )
        })}
        {notes.length === 0 && <Blank icon="note" title={t('No notes yet')}><button type="button" className="ui-btn primary" onClick={() => void show(null)}>{t('New note')}</button></Blank>}
      </div>
    </section>
  )
}

/** Closing the window: what is written is saved first. */
export const storeOpenNotes = () => Promise.all([...opened.values()].map(store))
