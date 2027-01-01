import { Glyph } from './Glyph'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Annotation, UpdateAnnotationInput } from './api'
import { annotationTypeLabel } from './Annotations'
import { colorsFor } from './markColors'
import { CloseIcon } from './Icons'
import { t, useT } from './i18n'
import { TagInput } from './TagInput'
import { RolePicker } from './RolePicker'
import { plainTags, roleOf, rolePatch, withRole } from './roles'

/** `ids`: the annotations under the clicked point, the innermost first. */
export type AnnPop = { ids: string[]; activeId: string; x: number; y: number; above: boolean }

/** Where the card for the annotations at `r` goes: above them, or below when there is no room. */
export function annPopAt(ids: string[], r: DOMRect): AnnPop | null {
  const uniq = Array.from(new Set(ids.filter(Boolean)))
  if (!uniq.length) return null
  const vw = document.documentElement.clientWidth
  const half = 170
  const x = Math.round(Math.min(Math.max(r.left + r.width / 2, half + 12), Math.max(half + 12, vw - half - 12)))
  const above = r.top > 250
  return { ids: uniq, activeId: uniq[0]!, x, y: Math.round(above ? r.top - 10 : r.bottom + 10), above }
}

/** The note being written in the card. It is kept when the card closes, or once it is left (`onLeave`). */
function NoteEditor({ note, focus, onSave, onDone, onLeave }: { note: Annotation; focus: boolean; onSave: (id: string, comment: string) => void; onDone: () => void; onLeave?: () => void }) {
  const [text, setText] = useState(note.comment)
  const first = useRef(note.comment)
  const now = useRef({ text, note, onSave })
  now.current = { text, note, onSave }
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = box.current
    if (focus && el) {
      el.focus({ preventScroll: true })
      el.setSelectionRange(el.value.length, el.value.length)
    }
    return () => {
      const { text, note, onSave } = now.current
      // Only what was typed here: a sync may have brought a newer note meanwhile.
      if (text.trim() !== first.current.trim()) onSave(note.id, text.trim())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <textarea
      ref={box}
      className="ann-pop-write"
      rows={4}
      value={text}
      placeholder={t('Add a comment or note…')}
      aria-label={t('Annotation note')}
      onChange={e => setText(e.target.value)}
      onBlur={onLeave}
      onKeyDown={e => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
          e.preventDefault()
          onDone()
        }
      }}
    />
  )
}

/** The tags being changed in the card: each change is saved, and kept here so that quick picks add up. */
function TagsEditor({ note, onSave }: { note: Annotation; onSave: (id: string, tags: string[]) => void }) {
  const [tags, setTags] = useState(() => plainTags(note.tags))
  return (
    <TagInput
      autoFocus
      value={tags}
      onChange={next => {
        setTags(next)
        onSave(note.id, withRole(next, roleOf(note)))
      }}
    />
  )
}

/** Card on a clicked highlight: its note, colour, kind, and a way to delete it or open it in the sidebar. */
export function AnnotationPopup({
  pop,
  setPop,
  annotations,
  scroller,
  onUpdate,
  onDelete,
  onOpenSidebar,
  fresh = false,
  textBox,
}: {
  pop: AnnPop | null
  setPop: React.Dispatch<React.SetStateAction<AnnPop | null>>
  annotations: Annotation[]
  /** What scrolls under the card; it closes when that moves. */
  scroller: () => HTMLElement | null | undefined
  onUpdate?: (id: string, patch: UpdateAnnotationInput) => Promise<void> | void
  onDelete?: (id: string) => Promise<void> | void
  onOpenSidebar?: (id: string) => void
  /** Not saved yet: it has no tags to edit. */
  fresh?: boolean
  /** On the PDF's pages, where a text box is written in where it stands and its letters can be resized. */
  textBox?: { writeIn: (id: string) => void; letters: (id: string, dir: 1 | -1) => void }
}) {
  useT()
  const [deleting, setDeleting] = useState(false)
  /** What is being changed in the card, by the annotation it belongs to. */
  const [editing, setEditing] = useState<{ id: string; part: 'note' | 'tags' } | null>(null)
  /** A note being deleted: closing its card must not save it. */
  const discarded = useRef('')
  const card = useRef<HTMLDivElement>(null)
  const shown = useMemo(() => {
    if (!pop) return []
    // An upload to Zotero gives an annotation a new id; the old one still names it.
    return pop.ids.map(id => annotations.find(a => a.id === id || a.localId === id)).filter((a): a is Annotation => !!a)
  }, [pop, annotations])
  const active = pop ? (shown.find(a => a.id === pop.activeId || a.localId === pop.activeId) ?? shown[0] ?? null) : null
  useEffect(() => {
    if (!pop) setEditing(null)
  }, [pop])
  useEffect(() => {
    if (pop && !active) setPop(null)
  }, [pop, active, setPop])

  const removeActive = useCallback(async () => {
    if (!active || deleting) return
    setDeleting(true)
    discarded.current = active.id
    try {
      await onDelete?.(active.id)
      setPop(prev => {
        const rest = (prev?.ids ?? []).filter(id => id !== active.id && id !== active.localId)
        return prev && rest.length ? { ...prev, ids: rest, activeId: rest[0]! } : null
      })
    } finally {
      setDeleting(false)
    }
  }, [active, deleting, onDelete, setPop])

  useEffect(() => {
    if (!pop) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (card.current?.contains(target)) return
      if (target?.closest('[data-ann-id], [data-ann-badge]')) return
      setPop(null)
    }
    const onKey = (e: KeyboardEvent) => {
      // Escape that only ends composing Korean, Japanese or Chinese text is not for the card.
      if (e.isComposing) return
      if (e.key === 'Escape') {
        setPop(null)
        return
      }
      if ((e.key === 'Backspace' || e.key === 'Delete') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const el = document.activeElement as HTMLElement | null
        if (el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA' || el?.isContentEditable) return
        e.preventDefault()
        void removeActive()
      }
    }
    const main = scroller()
    const onScroll = () => setPop(null)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    main?.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
      main?.removeEventListener('scroll', onScroll)
    }
  }, [pop, removeActive, scroller, setPop])

  if (!pop || !active) return null
  const own = active.localId ?? active.id
  const onPage = active.annotationType === 'text' && active.position?.rects?.length ? textBox : undefined
  /** Its memo is what it is for, so it can be written right away. */
  const memo = active.annotationType === 'note' || active.annotationType === 'image'
  const part = editing?.id === own ? editing.part : null
  return (
    <div
      ref={card}
      className={`ann-pop${pop.above ? ' above' : ' below'}`}
      style={{ left: pop.x, top: pop.y, '--ann-color': active.color } as React.CSSProperties}
      role="dialog"
      aria-label={t('Annotation details')}
      onClick={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()}
    >
      <div className="ann-pop-head">
        <span className="ann-pop-dot" aria-hidden="true" />
        <span className="ann-pop-kind">{annotationTypeLabel(active.annotationType)}</span>
        {active.pageLabel && <span className="ann-pop-page">p. {active.pageLabel}</span>}
        {shown.length > 1 && (
          <div className="ann-pop-layers" role="tablist" aria-label={t('Overlapping annotations')}>
            {shown.map(item => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={item.id === active.id}
                className={`ann-pop-layer${item.id === active.id ? ' on' : ''}`}
                style={{ '--ann-color': item.color } as React.CSSProperties}
                title={annotationTypeLabel(item.annotationType)}
                onClick={() => setPop(prev => (prev ? { ...prev, activeId: item.id } : null))}
              >
                {{ highlight: 'H', underline: 'U', note: 'N', text: 'T', image: 'A', ink: 'I' }[item.annotationType]}
              </button>
            ))}
          </div>
        )}
        <div className="ann-pop-acts">
          {onUpdate && !fresh && (
            <button
              type="button"
              className={`ico${part === 'tags' ? ' on' : ''}`}
              onClick={() => setEditing(e => (e?.part === 'tags' ? null : { id: own, part: 'tags' }))}
              title={active.tags.length ? t('Edit tags') : t('Add tags')}
              aria-label={active.tags.length ? t('Edit tags') : t('Add tags')}
            >
              <Glyph name="tag" />
            </button>
          )}
          {onOpenSidebar && (
            <button type="button" className="ico" onClick={() => onOpenSidebar(active.id)} title={t('Open in sidebar')} aria-label={t('Open in sidebar')}>
              <Glyph name="sidebarLeft" />
            </button>
          )}
          <button type="button" className="ico danger" disabled={deleting} onClick={() => void removeActive()} title={t('Delete (⌫)')} aria-label={t('Delete')}>
            <Glyph name="trash" busy={deleting} />
          </button>
          <button type="button" className="ico" onClick={() => setPop(null)} title={t('Close')} aria-label={t('Close')}>
            <CloseIcon size={12} />
          </button>
        </div>
      </div>
      {onUpdate && (
        <div className="ann-pop-style">
          {(active.annotationType === 'highlight' || active.annotationType === 'underline') && (
            <div className="ann-type-switch" role="group" aria-label={t('Annotation style')}>
              <button
                type="button"
                className={`ico${active.annotationType === 'highlight' ? ' on' : ''}`}
                onClick={() =>
                  active.annotationType !== 'highlight' &&
                  void onUpdate(active.id, { annotationType: 'highlight' })
                } title={t('Highlight')} aria-label={t('Highlight')}><Glyph name="marker" /></button>
              <button
                type="button"
                className={`ico${active.annotationType === 'underline' ? ' on' : ''}`}
                onClick={() =>
                  active.annotationType !== 'underline' &&
                  void onUpdate(active.id, { annotationType: 'underline' })
                } title={t('Underline')} aria-label={t('Underline')}><Glyph name="underline" /></button>
            </div>
          )}
          {onPage && (
            <div className="ann-pop-letters" role="group" aria-label={t('Letter size')}>
              <button type="button" className="ico" onClick={() => onPage.letters(active.id, -1)} title={t('Smaller letters')} aria-label={t('Smaller letters')}>
                <span style={{ fontSize: 11 }}>A</span>
              </button>
              <button type="button" className="ico" onClick={() => onPage.letters(active.id, 1)} title={t('Larger letters')} aria-label={t('Larger letters')}>
                <span style={{ fontSize: 15 }}>A</span>
              </button>
            </div>
          )}
          <div className="ann-pop-swatches">
            {colorsFor(active.annotationType).map(c => (
              <button
                key={c.hex}
                type="button"
                className={`ann-swatch${active.color.toLowerCase() === c.hex ? ' on' : ''}`}
                style={{ background: c.hex }}
                title={t(c.name)}
                aria-label={t(c.name)}
                onClick={() =>
                  active.color.toLowerCase() !== c.hex &&
                  void onUpdate(active.id, { color: c.hex })
                }
              />
            ))}
          </div>
        </div>
      )}
      {onUpdate && !fresh && active.annotationType !== 'text' && <RolePicker role={roleOf(active)} onPick={role => void onUpdate(active.id, rolePatch(active, role))} />}
      {active.text && <blockquote className="ann-pop-quote">{active.text}</blockquote>}
      {onUpdate && (memo || part === 'note') ? (
        <NoteEditor
          key={own}
          note={active}
          focus={part === 'note' || !active.comment}
          onSave={(id, comment) => id !== discarded.current && void onUpdate(id, { comment })}
          onDone={() => setPop(null)}
          onLeave={memo ? undefined : () => setEditing(e => (e?.part === 'note' ? null : e))}
        />
      ) : onUpdate ? (
        <button type="button" className={`ann-pop-note ann-pop-edit${active.comment ? '' : ' empty'}`} title={t('Edit')} onClick={() => (onPage ? onPage.writeIn(active.id) : setEditing({ id: own, part: 'note' }))}>
          {active.comment || t('Add a comment or note…')}
        </button>
      ) : (
        <div className={`ann-pop-note${active.comment ? '' : ' empty'}`}>{active.comment || t('No note added')}</div>
      )}
      {onUpdate && part === 'tags' ? (
        <TagsEditor key={own} note={active} onSave={(id, tags) => id !== discarded.current && void onUpdate(id, { tags })} />
      ) : (
        plainTags(active.tags).length > 0 && (
          <div className="ann-pop-tags">
            {plainTags(active.tags).map(tag => (
              <span key={tag} className="ann-tag">
                #{tag}
              </span>
            ))}
          </div>
        )
      )}
    </div>
  )
}
