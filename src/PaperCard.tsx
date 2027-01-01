import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { api, errorText, type Annotation, type Doc, type Lang, type Neighbour, type PaperNote, type Placed, type UpdateAnnotationInput } from './api'
import { cardChecks } from './aids'
import { Grow, sideLabel } from './Evidence'
import { Glyph } from './Glyph'
import { Making, Note } from './GuidePanel'
import { ChevronDownIcon } from './Icons'
import { t, useT } from './i18n'
import { cardIsEmpty, emptyCard, isCard, newQuestion, readCard, writeCard, type CardText } from './research'
import { changeEntry, evidenceOfCard, evidenceOfMark, loadResearch, openPlace, openResearch, overviewSoon, research, saveEntry, useResearch } from './researchStore'
import { RoleBadge, RolePicker } from './RolePicker'
import { roleOf, rolePatch } from './roles'

type Save = (noteId: string | null, markdown: string, docId: string, was: string | null) => Promise<PaperNote>

/** The Card among the notes of a paper: the newest one. A second one, kept by a sync, stays in the list of notes. */
export const cardNote = (notes: PaperNote[]): PaperNote | undefined => notes.filter(n => isCard(n.markdown)).sort((a, b) => b.dateModified.localeCompare(a.dateModified))[0]

/** A Card being written. It outlives the panel, as another tab may be opened over it before it is saved. */
type Draft = { text: CardText; id: string | null; listed: string | null; saved: string; timer: number; running: Promise<void> | null; failed: string | null; tell: () => void; save: Save }
const drafts = new Map<string, Draft>()
const PAUSE = 800

async function store(docId: string) {
  const d = drafts.get(docId)
  if (!d) return
  window.clearTimeout(d.timer)
  while (d.running) await d.running
  const text = writeCard(d.text)
  if (text === d.saved || cardIsEmpty(d.text)) return
  d.running = d
    .save(d.id, text, docId, d.listed)
    .then(
      n => {
        d.id = n.id
        d.listed = n.markdown
        d.saved = text
        d.failed = null
        overviewSoon()
      },
      e => {
        d.failed = errorText(e)
        d.timer = window.setTimeout(() => void store(docId), 5000)
      }
    )
    .finally(() => {
      d.running = null
    })
  await d.running
  d.tell()
}
/** What is being written is not kept: the Card is deleted. */
function forget(docId: string) {
  window.clearTimeout(drafts.get(docId)?.timer)
  drafts.delete(docId)
}
const storeAll = () => [...drafts.keys()].forEach(id => void store(id))
window.addEventListener('blur', storeAll)
window.addEventListener('pagehide', storeAll)

/** The text of the paper's Card, and a way to change it that saves by itself. */
function useCard(docId: string, notes: PaperNote[], save: Save) {
  const [, redraw] = useState(0)
  const tell = useCallback(() => redraw(n => n + 1), [])
  const note = cardNote(notes)
  let d = drafts.get(docId)
  if (!d) {
    const text = note ? readCard(note.markdown) : emptyCard()
    // As it would be written here: a Card that was laid out otherwise in Zotero is no change of it.
    drafts.set(docId, (d = { text, id: note?.id ?? null, listed: note?.markdown ?? null, saved: writeCard(text), timer: 0, running: null, failed: null, tell, save }))
  }
  d.tell = tell
  d.save = save
  // It was changed in Zotero or in another window, or deleted, and nothing is being written here.
  const now = note?.markdown ?? null
  useEffect(() => {
    const d = drafts.get(docId)
    if (!d || d.running || now === d.listed || writeCard(d.text) !== d.saved) return
    drafts.delete(docId)
    tell()
  }, [docId, now, tell])
  useEffect(() => () => void store(docId), [docId])
  const change = (part: Partial<CardText>) => {
    const d = drafts.get(docId)!
    d.text = { ...d.text, ...part }
    window.clearTimeout(d.timer)
    d.timer = window.setTimeout(() => void store(docId), PAUSE)
    tell()
  }
  return { text: d.text, failed: d.failed, change, made: !!note || !cardIsEmpty(d.text) }
}

const LINES = ['claim', 'doubt', 'forMe'] as const
const LABEL = { claim: 'Claim', doubt: 'Doubt', forMe: 'For me' } as const

/**
 * Three lines on a paper once it is read: what it showed, what is hard to believe, and what is in it for the reader. They are
 * written first and checked against the paper after; the AI says where a line is off, and never writes one.
 */
export function PaperCard({ doc, lang, notes, annotations, onSave, onDelete, onUpdateMark, onJump }: {
  doc: Doc
  lang: Lang
  notes: PaperNote[]
  annotations: Annotation[]
  onSave: Save
  onDelete: (noteId: string) => Promise<void>
  onUpdateMark: (id: string, patch: UpdateAnnotationInput) => Promise<void>
  onJump: (target: string) => void
}) {
  useT()
  const { text, failed, change, made } = useCard(doc.id, notes, onSave)
  const [openCard, setOpenCard] = useState(false)
  const [marksShown, setMarksShown] = useState(false)
  const [sure, setSure] = useState(false)
  const note = cardNote(notes)
  const shown = made || openCard
  const hint = {
    claim: t('What did it really show? In your own words'),
    doubt: t('What is its weakest evidence?'),
    forMe: t('What will you take from it?'),
  }
  const marks = useMemo(() => annotations.filter(a => a.annotationType !== 'ink' && (a.text || a.comment)), [annotations])

  if (!shown) {
    return (
      <button type="button" className="card-start" onClick={() => setOpenCard(true)}>
        <b>Card</b>
        <span>{t('Once you have read it: three lines from memory')}</span>
        <Glyph name="plus" size={13} />
      </button>
    )
  }
  return (
    <section className="paper-card" aria-label="Card">
      <header className="paper-card-head">
        <b>Card</b>
        {failed && <span className="gd-error" role="alert">{t('Not saved')}</span>}
        {note && (
          <button
            type="button"
            className={`ann-card-icon-btn danger${sure ? ' sure' : ''}`}
            onBlur={() => setSure(false)}
            onClick={() => {
              if (!sure) return setSure(true)
              setSure(false)
              setOpenCard(false)
              forget(doc.id)
              void onDelete(note.id).then(overviewSoon)
            }}
            title={t('Delete')}
            aria-label={t('Delete')}
          >
            <Glyph name="trash" size={13} />
            {sure && <span>{t('Delete?')}</span>}
          </button>
        )}
      </header>
      {LINES.map((k, i) => (
        <label key={k} className={`card-line l-${k}`}>
          <span>{LABEL[k]}</span>
          <Grow value={text[k]} onChange={v => change({ [k]: v })} label={LABEL[k]} placeholder={hint[k]} autoFocus={openCard && !made && i === 0} />
        </label>
      ))}
      {marks.length > 0 && (
        <div className="card-marks">
          <button type="button" className="card-fold" aria-expanded={marksShown} onClick={() => setMarksShown(v => !v)}>
            <ChevronDownIcon size={12} />
            {t('Your marks in this paper')}
            <span className="ol-count">{marks.length}</span>
          </button>
          {marksShown && (
            <ul>
              {marks.map(a => (
                <li key={a.id}>
                  <button type="button" className="card-mark" onClick={() => onJump(a.id)} title={t('Jump to passage')}>
                    {roleOf(a) && <RoleBadge role={roleOf(a)!} />}
                    {a.comment && <span className="card-mark-why">{a.comment}</span>}
                    {a.text && <q lang="en">{a.text}</q>}
                  </button>
                  {!roleOf(a) && <RolePicker role={null} onPick={r => void onUpdateMark(a.id, rolePatch(a, r))} />}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <CardCheckPart doc={doc} lang={lang} text={text} annotations={annotations} onJump={onJump} />
    </section>
  )
}

type Links = { request: string | null; found: Placed[] | null; pieces: string[]; questions: string[]; marks: (Annotation | null)[]; done: Set<number>; error: string | null }

/** What the paper says to the Card, and which open Questions it bears on. */
function CardCheckPart({ doc, lang, text, annotations, onJump }: { doc: Doc; lang: Lang; text: CardText; annotations: Annotation[]; onJump: (target: string) => void }) {
  const { data: check, making, error } = cardChecks.use(doc.id, lang)
  const { entries } = useResearch()
  const [links, setLinks] = useState<Links | null>(null)
  const [asked, setAsked] = useState(false)
  const current = useRef(doc.id)
  current.current = doc.id
  useEffect(() => void cardChecks.load(doc.id, lang), [doc, lang])
  useEffect(() => {
    setLinks(null)
    setAsked(false)
  }, [doc.id])
  const lines = { claim: text.claim.trim(), doubt: text.doubt.trim(), forMe: text.forMe.trim() }
  const empty = cardIsEmpty(text)
  const stale = !!check && LINES.some(k => check.card[k].trim() !== lines[k])

  /** Lets the AI look at the open Questions too, with what was written and marked on this paper. */
  const place = async () => {
    const open = research().entries.filter(e => e.item.kind === 'question' && e.item.status === 'Open').slice(0, 12)
    if (!open.length) return
    const marks = annotations.filter(a => roleOf(a) || a.comment.trim()).slice(0, 30)
    const own = LINES.filter(k => lines[k])
    const pieces = [...own.map(k => `${LABEL[k]}: ${lines[k]}`), ...marks.map(a => [roleOf(a) && `[${roleOf(a)}]`, a.text.slice(0, 500), a.comment && `(Note: ${a.comment})`].filter(Boolean).join(' '))]
    const request = `place-${Date.now().toString(36)}`
    const base: Links = { request, found: null, pieces, questions: open.map(e => e.id), marks: [...own.map(() => null), ...marks], done: new Set(), error: null }
    setLinks(base)
    const docId = doc.id
    try {
      const found = await api.researchPlace(doc.title, open.map(e => e.item.title), pieces.map(text => ({ text })), lang, request)
      if (current.current === docId) setLinks(l => (l?.request === request ? { ...base, request: null, found } : l))
    } catch (e) {
      if (current.current === docId) setLinks(l => (l?.request === request ? { ...base, request: null, error: errorText(e) } : l))
    }
  }
  const run = () => {
    setAsked(true)
    void cardChecks.make(doc.id, lang, lines)
    void place()
  }
  const add = async (at: number) => {
    const p = links?.found?.[at]
    const id = p && links.questions[p.question]
    if (!p || !id) return
    const mark = links.marks[p.piece]
    const src = mark && { docId: doc.id, id: mark.id, role: roleOf(mark), text: mark.text, comment: mark.comment, page: mark.pageLabel, date: mark.dateModified }
    const piece = src ? evidenceOfMark(src, p.side, p.why) : evidenceOfCard(doc.id, doc.title, p.why, p.side)
    await changeEntry(id, i => (i.kind === 'question' ? { ...i, evidence: [...i.evidence, piece] } : i))
    setLinks(l => l && { ...l, done: new Set(l.done).add(at) })
  }
  const [questionMade, setQuestionMade] = useState<string | null>(null)
  useEffect(() => setQuestionMade(null), [check?.question])

  return (
    <div className="card-check">
      {making ? (
        <Making text={t('Checking with the paper…')} onStop={() => cardChecks.stop(doc.id, lang)} />
      ) : (
        <button type="button" className={`ui-btn${check && !stale ? '' : ' primary'}`} disabled={empty} onClick={run} title={t('The AI says where a line is off. It does not write them for you')}>
          {check ? t('Check again') : t('Check with the paper')}
        </button>
      )}
      {error && <p className="gd-error" role="alert">{error}</p>}
      {check && !making && (
        <>
          <ul className={`card-findings${stale ? ' stale' : ''}`} title={stale ? t('The Card was changed since') : undefined}>
            {check.findings.map((f, i) => (
              <li key={i} className={`v-${f.verdict}`}>
                <Glyph name={f.verdict === 'right' ? 'check' : f.verdict === 'wrong' ? 'close' : 'info'} size={13} />
                <div>
                  <small>{LABEL[f.line]} · {f.verdict === 'right' ? t('holds') : f.verdict === 'wrong' ? t('the paper says otherwise') : t('left out')}</small>
                  {f.at ? (
                    <button type="button" className="gd-point" onClick={() => onJump(`sentence:${f.at!.key}`)} title={t('Jump to passage')}><Note text={f.note} /></button>
                  ) : (
                    <Note text={f.note} />
                  )}
                  {f.evidence && <button type="button" className="gd-evidence" onClick={() => onJump(`ref:${f.evidence}`)} title={t('Go to {place}', { place: f.evidence })}>{f.evidence}</button>}
                </div>
              </li>
            ))}
          </ul>
          {check.question && (
            <div className="card-question">
              <Note text={check.question} />
              {questionMade ? (
                <button type="button" className="notice-link" onClick={() => openResearch(questionMade)}>{t('Open')}</button>
              ) : (
                <button type="button" className="notice-link" onClick={() => void saveEntry(null, newQuestion(check.question, lines.doubt ? [evidenceOfCard(doc.id, doc.title, lines.doubt, 'Gap')] : [])).then(e => setQuestionMade(e.id))}>
                  {t('Keep as a Question')}
                </button>
              )}
            </div>
          )}
        </>
      )}
      {links?.request && <p className="card-quiet" role="status">{t('Looking at your Questions…')}</p>}
      {links?.error && <p className="gd-error" role="alert">{links.error}</p>}
      {links?.found && links.found.length > 0 && (
        <ul className="card-links" aria-label={t('Questions it bears on')}>
          {links.found.map((p, i) => {
            const q = entries.find(e => e.id === links.questions[p.question])
            return (
              q && (
                <li key={i}>
                  <button type="button" className="card-link-q" onClick={() => openResearch(q.id)}>{q.item.title}</button>
                  <span><b>{sideLabel(p.side)}</b> <Note text={p.why} /></span>
                  <button type="button" className="ui-btn" disabled={links.done.has(i)} onClick={() => void add(i)}>{links.done.has(i) ? t('Added') : t('Add')}</button>
                </li>
              )
            )
          })}
        </ul>
      )}
      {asked && links?.found?.length === 0 && !making && <p className="card-quiet">{t('It bears on none of your open Questions')}</p>}
    </div>
  )
}

// ---- Whether the Note tab has something to show, for the button that opens the panel ----
let calling = false
const callers = new Set<() => void>()
export function setNoteCalls(on: boolean) {
  if (calling === on) return
  calling = on
  callers.forEach(f => f())
}
export const useNoteCalls = () =>
  useSyncExternalStore(
    f => {
      callers.add(f)
      return () => void callers.delete(f)
    },
    () => calling
  )

/** What was written on other papers that cite this one or are cited by it: it comes back when it matters. */
export function usePaperReturns(docId: string | null) {
  const { overview, cards } = useResearch()
  const [near, setNear] = useState<{ docId: string; list: Neighbour[] } | null>(null)
  useEffect(() => loadResearch(), [])
  const others = useMemo(() => overview.sources.map(s => s.docId).filter(id => id !== docId), [overview.sources, docId])
  const key = others.join('|')
  useEffect(() => {
    if (!docId || !key) return setNear(null)
    let here = true
    api.researchNeighbours(docId, key.split('|')).then(list => here && setNear({ docId, list }), () => {})
    return () => {
      here = false
    }
  }, [docId, key])
  return useMemo(() => {
    if (!docId || near?.docId !== docId) return []
    return near.list
      .map(n => ({
        ...n,
        title: overview.sources.find(s => s.docId === n.docId)?.title ?? '',
        card: cards.find(c => c.docId === n.docId)?.text ?? null,
        marks: overview.marks.filter(m => m.docId === n.docId && (m.role === 'Doubt' || m.role === 'Idea' || (!m.role && m.comment))),
      }))
      .filter(n => n.card || n.marks.length)
  }, [docId, near, overview, cards])
}

export function PaperReturns({ list }: { list: ReturnType<typeof usePaperReturns> }) {
  useT()
  const [all, setAll] = useState(false)
  if (!list.length) return null
  const shown = all ? list : list.slice(0, 3)
  return (
    <section className="returns" aria-label="Return">
      <h3>Return<span>{t('What you left in papers this one is tied to')}</span></h3>
      <ul>
        {shown.map(r => (
          <li key={r.docId}>
            <button type="button" className="returns-paper" onClick={() => openPlace({ docId: r.docId, title: r.title })}>{r.title}</button>
            <small>{r.cited ? t('Cited here') : t('Cites this paper')}</small>
            {r.card?.claim && <p><b>Claim</b> {r.card.claim}</p>}
            {r.card?.doubt && <p><b>Doubt</b> {r.card.doubt}</p>}
            {r.marks.slice(0, r.card ? 1 : 2).map(m => (
              <button key={m.id} type="button" className="card-mark" onClick={() => openPlace({ docId: r.docId, title: r.title, mark: m.id })} title={t('Go to the place in the paper')}>
                {m.role && <RoleBadge role={m.role} />}
                {m.comment ? <span className="card-mark-why">{m.comment}</span> : <q lang="en">{m.text}</q>}
              </button>
            ))}
          </li>
        ))}
      </ul>
      {list.length > shown.length && <button type="button" className="notice-link" onClick={() => setAll(true)}>{t('Show all {n}', { n: list.length })}</button>}
    </section>
  )
}
