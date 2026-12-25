import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { errorText, type PaperNote } from './api'
import { Glyph } from './Glyph'
import { t, useT } from './i18n'
import { LiveMarkdown } from './LiveMarkdown'
import { newHistory, type EditHistory, type LivePage } from './liveEditor'
import { insertBlock } from './markdownLines'
import { withoutPictures } from './notePictures'
import { openNoteTarget } from './noteTarget'

/** A note that is open. It outlives its panel, with what is not saved yet: another tab or paper may be opened over it. */
type Open = {
  key: number
  id: string | 'new'
  text: string
  /** The text as it was last saved, and as the list had it then. */
  saved: string
  listed: string
  big: boolean
  caret: { current?: number }
  history: EditHistory
}
const opened = new Map<string, Open>()
let count = 0
const openNote = (n: PaperNote | null): Open => {
  const text = n?.markdown ?? ''
  return { key: ++count, id: n?.id ?? 'new', text, saved: text, listed: text, big: false, caret: n ? {} : { current: 0 }, history: newHistory() }
}
const changed = (o: Open) => o.text.trim() !== o.saved.trim()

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

/** The notes on the paper: Markdown, kept as child notes in Zotero. */
export function NotesPanel({
  docId,
  docTitle,
  notes,
  error,
  showNote,
  onNoteShown,
  onSave,
  onDelete,
  onOrganize,
  onCopy,
  onExport,
}: {
  docId: string
  docTitle: string
  notes: PaperNote[]
  error: string | null
  /** A note to open the notes at; `onNoteShown` is called once it is in view. */
  showNote: string | null
  onNoteShown: () => void
  /** Rejects when the note could not be saved. */
  onSave: (noteId: string | null, markdown: string, docId: string) => Promise<PaperNote>
  onDelete: (noteId: string) => Promise<void>
  onOrganize?: () => void
  onCopy: () => Promise<void> | void
  onExport: () => void
}) {
  useT()
  const [, redraw] = useState(0)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const open = opened.get(docId)
  const refresh = useCallback(() => redraw(n => n + 1), [])

  // The open note was changed in Zotero, or deleted, and nothing was written here meanwhile.
  if (open && open.id !== 'new' && !changed(open) && !saving) {
    const now = notes.find(n => n.id === open.id)
    if (now && now.markdown !== open.listed) opened.set(docId, { ...openNote(now), big: open.big })
  }
  const o = opened.get(docId)

  /** False when it could not be saved: the note then stays open. */
  const save = async () => {
    const o = opened.get(docId)
    if (!o || saving) return false
    if (!changed(o) || !o.text.trim()) return true
    const text = o.text
    setSaving(true)
    setFailed(null)
    try {
      const n = await onSave(o.id === 'new' ? null : o.id, text, docId)
      o.id = n.id
      o.saved = text
      o.listed = n.markdown
      return true
    } catch (e) {
      setFailed(errorText(e))
      return false
    } finally {
      setSaving(false)
    }
  }
  const show = async (n: PaperNote | null) => {
    if (opened.has(docId) && !(await save())) return
    opened.set(docId, openNote(n))
    setFailed(null)
    refresh()
  }
  /** Back to the list, with what was written saved. */
  const close = async () => {
    if (!(await save())) return
    opened.delete(docId)
    refresh()
  }
  const discard = () => {
    const o = opened.get(docId)
    if (!o) return
    setFailed(null)
    if (o.id === 'new') opened.delete(docId)
    else opened.set(docId, { ...o, key: ++count, text: o.saved, caret: {}, history: newHistory() })
    refresh()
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

  const page = useRef<LivePage | null>(null)
  const shown = !!o
  useEffect(() => {
    if (!shown) return
    return openNoteTarget({
      insert: block => {
        const o = opened.get(docId)
        if (!o) return false
        if (page.current) page.current.insert(block)
        else o.text = insertBlock(o.text, o.text.length, block).text
        return true
      },
    })
  }, [shown, docId])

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
    const dirty = changed(o)
    const name = o.id === 'new' ? t('New note') : t('Edit note')
    const body = (
      <>
        <div className="note-bar">
          {!big && (
            <button type="button" className="ico" onClick={() => void close()} title={t('Back to the notes')} aria-label={t('Back to the notes')}><Glyph name="back" /></button>
          )}
          <span className="note-bar-name">{big ? docTitle : o.id === 'new' ? t('New note') : (notes.find(n => n.id === o.id)?.dateModified?.slice(0, 10) ?? '')}</span>
          {dirty && (
            <>
              <button type="button" className="ico" onClick={discard} title={t('Discard changes')} aria-label={t('Discard changes')}><Glyph name="undo" /></button>
              <button type="button" className="ico" disabled={!o.text.trim() || saving} onClick={() => void save()} title={saving ? t('Saving…') : `${t('Save')} (⌘S)`} aria-label={saving ? t('Saving…') : t('Save')}>
                <Glyph name="check" busy={saving} />
              </button>
            </>
          )}
          <button type="button" className="ico" onClick={() => size(!big)} title={big ? t('Back to the sidebar') : t('Write in a large view')} aria-label={big ? t('Back to the sidebar') : t('Write in a large view')}>
            <Glyph name={big ? 'shrink' : 'fit'} />
          </button>
        </div>
        {(failed ?? error) && <div className="ann-error" role="alert">{failed ?? error}</div>}
        <div className="note-page">
          <LiveMarkdown
            key={`${o.key}:${big}`}
            value={o.text}
            caret={o.caret}
            history={o.history}
            page={page}
            placeholder={t('Write in Markdown…')}
            onChange={text => {
              const was = changed(o)
              o.text = text
              if (was !== changed(o)) refresh()
            }}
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

  return (
    <section className="notes-panel" aria-label="Note">
      <div className="ann-ide-bar">
        <button type="button" className="ann-add-btn ico" onClick={() => void show(null)} title={t('New note')} aria-label={t('New note')}><Glyph name="plus" /></button>
        {onOrganize && (
          <button type="button" className="ann-add-btn ico" onClick={onOrganize} title={t('Organize highlights into a structured study note with AI')} aria-label={t('AI organize')}><Glyph name="wand" /></button>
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
      {error && <div className="ann-error" role="alert">{error}</div>}
      <div className="ann-list note-list">
        {notes.map(n => {
          const { title, rest } = brief(n.markdown)
          return (
            <article key={n.id} className="note-card" data-note={n.id} onClick={() => void show(n)}>
              <button type="button" className="note-card-title">{title || t('Empty note')}</button>
              {rest && <p className="note-card-rest">{rest}</p>}
              <div className="note-card-head">
                <span
                  className={`ann-state ${n.syncState}`}
                  title={n.syncState === 'synced' ? t('Synced with Zotero') : n.syncState === 'local' ? t('Saved locally') : t('Pending sync to Zotero')}
                />
                <span className="note-card-meta">{n.dateModified ? n.dateModified.slice(0, 10) : t('Local')}</span>
                <button
                  type="button"
                  className="ann-card-icon-btn danger"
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
        {notes.length === 0 && <div className="ann-empty">{t('No notes yet. Write one here, and it is kept with the paper in Zotero.')}</div>}
      </div>
    </section>
  )
}
