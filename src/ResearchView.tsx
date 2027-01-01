import { useEffect, useMemo, useRef, useState } from 'react'
import { api, errorText, type Hit, type Lang, type NearestWork, type ResearchGap, type ResearchMark } from './api'
import { EvidenceList, Grow, sideLabel } from './Evidence'
import { Glyph } from './Glyph'
import { Making } from './GuidePanel'
import { ExternalIcon } from './Icons'
import { t, tError, useT } from './i18n'
import { dropNew, hitsFor, lookForNew, useNewPapers } from './newPapers'
import { IDEA_STATUSES, newIdea, newQuestion, SIDES, writeItem, type Evidence, type Idea, type IdeaStatus, type Item, type Question, type Side } from './research'
import { deleteEntry, evidenceOfCard, evidenceOfMark, loadResearch, looseMarks, openEvidence, pickEntry, readOverview, saveEntry, sendResearch, useResearch, type Entry, type PaperCard } from './researchStore'
import { RoleBadge } from './RolePicker'
import { ROLES, type Role } from './roles'

const statusLabel = (s: Item['status']) => ({ Open: t('Open question'), Answered: t('Answered'), Seed: 'Seed', Active: t('In progress'), Parked: t('Parked'), Dropped: t('Dropped') })[s]
const request = (what: string) => `${what}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
const quiet = (i: Item) => i.status === 'Answered' || i.status === 'Dropped'

/** Questions that go over many papers, and the Ideas that come of them. */
export function ResearchView({ lang, onOpenHit, onSurvey }: { lang: Lang; onOpenHit: (hit: Hit) => void; /** Looks for papers on it in AI Survey. */ onSurvey: (text: string) => void }) {
  useT()
  const s = useResearch()
  useNewPapers()
  useEffect(() => {
    loadResearch()
    void readOverview().catch(() => {})
    // What was changed in Zotero meanwhile.
    sendResearch(0)
    void lookForNew()
  }, [])
  const questions = s.entries.filter(e => e.item.kind === 'question').sort((a, b) => Number(quiet(a.item)) - Number(quiet(b.item)))
  const ideas = s.entries.filter(e => e.item.kind === 'idea').sort((a, b) => order(a) - order(b))
  const loose = useMemo(() => looseMarks(s), [s.entries, s.overview])
  const entry = s.entries.find(e => e.id === s.open) ?? null
  const make = (item: Item) => void saveEntry(null, item).then(e => pickEntry(e.id))

  return (
    <section className="workspace-view research-view">
      <aside className="rs-list" aria-label="Research">
        <Group title="Questions" count={questions.length} add={t('New Question')} onAdd={() => make(newQuestion(t('New Question')))} hint={t('What do you want to find out over many papers? Keep about ten.')}>
          {questions.map(e => <Row key={e.id} entry={e} on={e.id === s.open} />)}
        </Group>
        <Group title="Ideas" count={ideas.length} add={t('New Idea')} onAdd={() => make(newIdea(t('New Idea')))} hint={t('What could you do next? Park one that has to wait, with what it waits for.')}>
          {ideas.map(e => <Row key={e.id} entry={e} on={e.id === s.open} />)}
        </Group>
        {loose.length > 0 && (
          <Group title={t('Marks without a place')} count={loose.length}>
            {loose.slice(0, 30).map(m => <LooseMark key={m.id} mark={m} entry={entry} onMake={make} />)}
          </Group>
        )}
      </aside>
      <div className="rs-main">
        {s.error && <div className="error inline" role="alert">{s.error}</div>}
        {entry ? (
          <Editor key={entry.id} entry={entry} lang={lang} onOpenHit={onOpenHit} onSurvey={onSurvey} />
        ) : (
          s.loaded && (
            <div className="rs-empty">
              <h2>{t('From what you read to what you do next')}</h2>
              <ol>
                <li><b>Mark</b>{t('While reading, mark what is Key, what you Doubt, what you can Use, and what gives you an Idea.')}</li>
                <li><b>Card</b>{t('After reading, write three lines from memory in the Note tab, and check them with the paper.')}</li>
                <li><b>Question</b>{t('Here, gather what many papers say to one question, and see what stays open.')}</li>
                <li><b>Idea</b>{t('Turn what stays open into an idea: what comes closest, the smallest experiment, and what it waits for.')}</li>
              </ol>
            </div>
          )
        )}
      </div>
    </section>
  )
}
const order = (e: Entry) => ['Active', 'Seed', 'Parked', 'Dropped'].indexOf(e.item.status)

function Group({ title, count, add, onAdd, hint, children }: { title: string; count: number; add?: string; onAdd?: () => void; hint?: string; children: React.ReactNode }) {
  return (
    <section className="rs-group">
      <header>
        <h3>{title}</h3>
        <span className="ol-count">{count}</span>
        {onAdd && <button type="button" className="ann-card-icon-btn" onClick={onAdd} title={add} aria-label={add}><Glyph name="plus" size={14} /></button>}
      </header>
      {count ? children : <p className="rs-hint">{hint}</p>}
    </section>
  )
}

function Row({ entry, on }: { entry: Entry; on: boolean }) {
  const { item, note } = entry
  const fresh = hitsFor(entry.id).length
  const from = item.kind === 'question' ? item.evidence : item.from
  return (
    <button type="button" className={`rs-row${on ? ' on' : ''}${quiet(item) ? ' quiet' : ''}`} aria-pressed={on} onClick={() => pickEntry(entry.id)}>
      <span className="rs-row-title">{item.title}</span>
      <span className="rs-row-meta">
        {(item.kind === 'idea' || item.status === 'Answered') && <span className={`rs-status st-${item.status.toLowerCase()}`}>{statusLabel(item.status)}</span>}
        {from.length > 0 && <span>{t('{n} pieces', { n: from.length })}</span>}
        {fresh > 0 && <span className="rs-new">{t('{n} new papers', { n: fresh })}</span>}
        {note.problem && <span className="ann-state problem" title={tError(note.problem)} />}
      </span>
    </button>
  )
}

/** A Doubt or an Idea marked in a paper that nothing was made of yet. */
function LooseMark({ mark, entry, onMake }: { mark: ResearchMark; entry: Entry | null; onMake: (item: Item) => void }) {
  const piece = evidenceOfMark(mark)
  const words = mark.comment || mark.text
  const title = words.length > 90 ? `${words.slice(0, 90)}…` : words
  return (
    <div className="rs-loose">
      <button type="button" className="card-mark" onClick={() => openEvidence(piece)} title={piece.paper}>
        {mark.role && <RoleBadge role={mark.role} />}
        {mark.comment ? <span className="card-mark-why">{mark.comment}</span> : <q lang="en">{mark.text}</q>}
      </button>
      <span className="rs-loose-acts">
        {mark.role === 'Idea' ? (
          <button type="button" className="notice-link" onClick={() => onMake(newIdea(title, [{ ...piece, side: null }]))}>{t('Make an Idea')}</button>
        ) : (
          <button type="button" className="notice-link" onClick={() => onMake(newQuestion(title, [piece]))}>{t('Make a Question')}</button>
        )}
        {entry && <button type="button" className="notice-link" onClick={() => void saveEntry(entry.id, withPiece(entry.item, piece), entry.note.markdown)}>{t('Add to the open one')}</button>}
      </span>
    </div>
  )
}
const withPiece = (i: Item, e: Evidence): Item => (i.kind === 'question' ? { ...i, evidence: [...i.evidence, e] } : { ...i, from: [...i.from, { ...e, side: null }] })

const PAUSE = 700
/** One Question or Idea. It saves by itself; what came from Zotero or another window is taken over when nothing is being written. */
function Editor({ entry, lang, onOpenHit, onSurvey }: { entry: Entry; lang: Lang; onOpenHit: (hit: Hit) => void; onSurvey: (text: string) => void }) {
  const [item, setItem] = useState(entry.item)
  const [failed, setFailed] = useState<string | null>(null)
  const [sure, setSure] = useState(false)
  const live = useRef({ item, was: entry.note.markdown, dirty: false, timer: 0, running: null as Promise<void> | null })
  live.current.item = item
  const store = async () => {
    const l = live.current
    window.clearTimeout(l.timer)
    while (l.running) await l.running
    if (!l.dirty) return
    l.dirty = false
    l.running = saveEntry(entry.id, l.item.title.trim() ? l.item : { ...l.item, title: entry.item.title }, l.was)
      .then(
        e => {
          l.was = e.note.markdown
          setFailed(null)
        },
        e => {
          l.dirty = true
          setFailed(errorText(e))
          l.timer = window.setTimeout(() => void store(), 5000)
        }
      )
      .finally(() => {
        l.running = null
      })
    await l.running
  }
  const change = (next: Item) => {
    const l = live.current
    l.dirty = true
    l.item = next
    setItem(next)
    window.clearTimeout(l.timer)
    l.timer = window.setTimeout(() => void store(), PAUSE)
  }
  useEffect(() => {
    const l = live.current
    if (l.dirty || l.running || entry.note.markdown === l.was) return
    l.was = entry.note.markdown
    setItem(entry.item)
  }, [entry])
  const remove = () => {
    // What was typed last is not saved after all, or it would be there again.
    window.clearTimeout(live.current.timer)
    live.current.dirty = false
    void deleteEntry(entry.id).catch(e => setFailed(errorText(e)))
  }
  const storeRef = useRef(store)
  storeRef.current = store
  useEffect(() => {
    const save = () => void storeRef.current()
    window.addEventListener('blur', save)
    window.addEventListener('pagehide', save)
    return () => {
      window.removeEventListener('blur', save)
      window.removeEventListener('pagehide', save)
      save()
    }
  }, [])
  const terms = useTerms(entry.id, item, t => change({ ...live.current.item, terms: t }))
  useEffect(() => {
    if (!sure) return
    const timer = window.setTimeout(() => setSure(false), 3000)
    return () => window.clearTimeout(timer)
  }, [sure])

  return (
    <article className={`rs-item is-${item.kind}`}>
      <header className="rs-item-head">
        <span className="rs-kind">{item.kind === 'question' ? 'Question' : 'Idea'}</span>
        <div className="rs-statuses" role="group" aria-label={t('Status')}>
          {(item.kind === 'question' ? (['Open', 'Answered'] as const) : IDEA_STATUSES).map(st => (
            <button key={st} type="button" className={item.status === st ? 'on' : ''} aria-pressed={item.status === st} onClick={() => change({ ...item, status: st } as Item)}>{statusLabel(st)}</button>
          ))}
        </div>
        {failed && <span className="gd-error" role="alert" title={failed}>{t('Not saved')}</span>}
        <button type="button" className={`ann-card-icon-btn danger rs-del${sure ? ' sure' : ''}`} onClick={() => (sure ? remove() : setSure(true))} title={t('Delete')} aria-label={t('Delete')}>
          <Glyph name="trash" size={13} />
          {sure && <span>{t('Delete?')}</span>}
        </button>
      </header>
      <Grow className="rs-title" value={item.title} onChange={title => change({ ...item, title })} label={t('Title')} oneLine autoFocus={item.title === t('New Question') || item.title === t('New Idea')} />
      <NewPapers id={entry.id} onOpenHit={onOpenHit} onKeep={h => change(withPiece(item, { side: 'Method', text: '', quote: '', paper: h.title, url: `https://arxiv.org/abs/${h.id}` }))} />
      {item.kind === 'question' ? <QuestionBody item={item} lang={lang} change={change} /> : <IdeaBody item={item} lang={lang} change={change} onOpenHit={onOpenHit} />}
      <section className="rs-sec rs-terms">
        <h3>
          {t('Key terms')}
          <button type="button" className={`ann-card-icon-btn${terms.busy ? ' spinning' : ''}`} disabled={terms.busy} onClick={terms.find} title={t('Have the AI find them anew')} aria-label={t('Have the AI find them anew')}><Glyph name="refresh" size={12} /></button>
          <button type="button" className="notice-link" onClick={() => onSurvey(item.title)}>{t('Search in AI Survey')}</button>
        </h3>
        <TermsField value={item.terms} onChange={terms => change({ ...item, terms })} />
        {terms.error && <p className="gd-error" role="alert">{terms.error}</p>}
      </section>
    </article>
  )
}

function Section({ title, hint, value, onChange }: { title: string; hint: string; value: string; onChange: (text: string) => void }) {
  return (
    <section className="rs-sec">
      <h3>{title}</h3>
      <Grow value={value} onChange={onChange} label={title} placeholder={hint} />
    </section>
  )
}

/** In English, as new papers are told by them. Typed freely, and read when it is left. */
function TermsField({ value, onChange }: { value: string[]; onChange: (terms: string[]) => void }) {
  const [text, setText] = useState<string | null>(null)
  return (
    <Grow
      oneLine
      value={text ?? value.join(', ')}
      onChange={setText}
      label={t('Key terms')}
      placeholder={t('English words, with commas. New arXiv papers are found by them')}
      onLeave={() => {
        if (text !== null) onChange([...new Set(text.split(',').map(s => s.trim().toLowerCase()).filter(Boolean))])
        setText(null)
      }}
    />
  )
}

const askedFor = new Set<string>()
/** The first terms come by themselves, once the title says something. */
function useTerms(id: string, item: Item, onFound: (terms: string[]) => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const text = item.kind === 'question' ? item.title : [item.title, item.hypothesis, item.wake].filter(Boolean).join('\n')
  const found = useRef(onFound)
  found.current = onFound
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  const find = async (byHand: boolean) => {
    askedFor.add(id)
    setBusy(true)
    setError(null)
    try {
      const terms = await api.researchTerms(text)
      if (here.current && terms.length) found.current(terms)
    } catch (e) {
      // Nobody asked for the first ones.
      if (here.current && byHand) setError(errorText(e))
    }
    if (here.current) setBusy(false)
  }
  const named = item.title !== t('New Question') && item.title !== t('New Idea') && item.title.length > 7
  useEffect(() => {
    if (!named || item.terms.length || askedFor.has(id)) return
    const timer = window.setTimeout(() => void find(false), 3500)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, text, named, item.terms.length])
  return { busy, error, find: () => void find(true) }
}

function QuestionBody({ item, lang, change }: { item: Question; lang: Lang; change: (i: Item) => void }) {
  const [gaps, setGaps] = useState<{ request: string | null; list: ResearchGap[] | null; of: Evidence[]; error: string | null }>({ request: null, list: null, of: [], error: null })
  const find = async () => {
    const r = request('gaps')
    setGaps({ request: r, list: null, of: item.evidence, error: null })
    const pieces = item.evidence.map(e => ({ text: [e.text, e.quote && `"${e.quote}"`].filter(Boolean).join(' '), paper: e.paper, side: e.side ?? '' }))
    try {
      const list = await api.researchGaps(item.title, item.answer, pieces, lang, r)
      setGaps(g => (g.request === r ? { ...g, request: null, list } : g))
    } catch (e) {
      setGaps(g => (g.request === r ? { ...g, request: null, error: errorText(e) } : g))
    }
  }
  const stop = () => {
    if (gaps.request) void api.askStop(gaps.request).catch(() => {})
    setGaps(g => ({ ...g, request: null }))
  }
  const toIdea = (g: ResearchGap) => {
    const title = g.text.length > 80 ? `${g.text.slice(0, 80)}…` : g.text
    const from: Evidence[] = [{ side: null, text: `Question: ${item.title}`, quote: '', paper: '', url: '' }, ...g.from.map(i => gaps.of[i]).filter(e => e !== undefined).map(e => ({ ...e, side: null }))]
    void saveEntry(null, newIdea(title, from, g.text)).then(e => pickEntry(e.id))
  }
  return (
    <>
      <Section title={t('What you think now')} hint={t('Your answer so far, even a guess. It may change')} value={item.answer} onChange={answer => change({ ...item, answer })} />
      <section className="rs-sec">
        <h3>{t('Evidence')}{item.evidence.length > 0 && <span className="ol-count">{item.evidence.length}</span>}</h3>
        <EvidenceList list={item.evidence} sides onChange={evidence => change({ ...item, evidence })} />
        <PickPieces sides onPick={e => change({ ...item, evidence: [...item.evidence, e] })} has={item.evidence} />
      </section>
      {(item.evidence.length > 1 || gaps.list) && (
        <section className="rs-sec">
          <h3>{t('What stays open')}</h3>
          {gaps.request ? <Making text={t('Comparing your evidence…')} onStop={stop} /> : <button type="button" className="ui-btn" onClick={() => void find()} title={t('The AI looks only at the evidence above')}>{gaps.list ? t('Look again') : t('Find what stays open')}</button>}
          {gaps.error && <p className="gd-error" role="alert">{gaps.error}</p>}
          {gaps.list?.length === 0 && <p className="card-quiet">{t('Nothing stands out yet. More evidence from other papers may show it')}</p>}
          {gaps.list && gaps.list.length > 0 && (
            <ul className="rs-gaps">
              {gaps.list.map((g, i) => (
                <li key={i}>
                  <p>{g.text}</p>
                  <small>{[...new Set(g.from.map(n => gaps.of[n]?.paper).filter(Boolean))].join(' · ')}</small>
                  <button type="button" className="notice-link" onClick={() => toIdea(g)}>{t('Make an Idea')}</button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  )
}

function IdeaBody({ item, lang, change, onOpenHit }: { item: Idea; lang: Lang; change: (i: Item) => void; onOpenHit: (hit: Hit) => void }) {
  const [near, setNear] = useState<{ request: string | null; found: NearestWork | null; error: string | null }>({ request: null, found: null, error: null })
  const now = useRef(item)
  now.current = item
  const find = async () => {
    const r = request('nearest')
    setNear({ request: r, found: null, error: null })
    try {
      const found = await api.researchNearest([item.title, item.hypothesis].filter(Boolean).join('\n'), item.terms, lang, r)
      let mine = false
      setNear(n => {
        mine = n.request === r
        return mine ? { request: null, found, error: null } : n
      })
      if (found.near.length) {
        const fresh = found.near.map(n => ({ title: n.hit.title, url: `https://arxiv.org/abs/${n.hit.id}`, text: n.difference }))
        // Those found before stay, with what may have been written on them.
        change({ ...now.current, nearest: [...now.current.nearest, ...fresh.filter(f => !now.current.nearest.some(n => n.url === f.url))] })
      }
    } catch (e) {
      setNear(n => (n.request === r ? { request: null, found: null, error: errorText(e) } : n))
    }
  }
  const stop = () => {
    if (near.request) void api.askStop(near.request).catch(() => {})
    setNear(n => ({ ...n, request: null }))
  }
  const openNear = (n: Idea['nearest'][number]) => {
    const id = /arxiv\.org\/abs\/(.+)$/.exec(n.url)?.[1]
    if (id) onOpenHit({ id, title: n.title, authors: [], summary: '', published: '', category: '' })
    else void api.openExternalUrl(n.url).catch(() => {})
  }
  return (
    <>
      {item.status === 'Parked' && (
        <div className="rs-parked">
          <Section title={t('Parked because')} hint={t('What is missing now: data, compute, time?')} value={item.why} onChange={why => change({ ...item, why })} />
          <Section title={t('Wake when')} hint={t('What would have to come out for this to become possible?')} value={item.wake} onChange={wake => change({ ...item, wake })} />
        </div>
      )}
      <Section title={t('Hypothesis')} hint={t('If …, then … . What do you expect to see?')} value={item.hypothesis} onChange={hypothesis => change({ ...item, hypothesis })} />
      <section className="rs-sec">
        <h3>{t('Where it comes from')}</h3>
        <EvidenceList list={item.from} sides={false} onChange={from => change({ ...item, from })} />
        <PickPieces sides={false} onPick={e => change({ ...item, from: [...item.from, { ...e, side: null }] })} has={item.from} />
      </section>
      <section className="rs-sec">
        <h3>{t('Closest work')}</h3>
        {item.nearest.length > 0 && (
          <ul className="rs-near">
            {item.nearest.map((n, i) => (
              <li key={n.url}>
                <button type="button" className="returns-paper" lang="en" onClick={() => openNear(n)}>{n.title}</button>
                <Grow value={n.text} onChange={text => change({ ...item, nearest: item.nearest.map((x, at) => (at === i ? { ...x, text } : x)) })} label={t('What it leaves open')} placeholder={t('What it leaves open')} />
                <button type="button" className="ann-card-icon-btn danger" onClick={() => change({ ...item, nearest: item.nearest.filter((_, at) => at !== i) })} title={t('Remove')} aria-label={t('Remove')}><Glyph name="close" size={12} /></button>
              </li>
            ))}
          </ul>
        )}
        {near.request ? <Making text={t('Looking for the closest papers on arXiv…')} onStop={stop} /> : <button type="button" className="ui-btn" disabled={!item.title.trim()} onClick={() => void find()} title={t('Searches arXiv with words from this idea')}>{item.nearest.length ? t('Look again') : t('Find the closest papers')}</button>}
        {near.error && <p className="gd-error" role="alert">{near.error}</p>}
        {near.found && <p className="card-quiet">{near.found.near.length ? t('Picked from {n} papers on arXiv. Others may exist that the search did not find', { n: near.found.looked }) : t('None of {n} papers found on arXiv comes close. That does not prove it is new', { n: near.found.looked })}</p>}
      </section>
      <Section title={t('Smallest experiment')} hint={t('The least that would tell you whether it holds: data, baseline, measure')} value={item.experiment} onChange={experiment => change({ ...item, experiment })} />
      <Section title={t('Drop it if')} hint={t('Which result would make you stop?')} value={item.dropIf} onChange={dropIf => change({ ...item, dropIf })} />
    </>
  )
}

/** Papers that came out since and have its terms. */
function NewPapers({ id, onOpenHit, onKeep }: { id: string; onOpenHit: (hit: Hit) => void; onKeep: (hit: Hit) => void }) {
  useNewPapers()
  const hits = hitsFor(id)
  if (!hits.length) return null
  return (
    <section className="rs-sec rs-fresh">
      <h3>{t('New papers that fit')}<span className="ol-count">{hits.length}</span></h3>
      <ul>
        {hits.map(h => (
          <li key={h.hit.id}>
            <button type="button" className="returns-paper" lang="en" onClick={() => onOpenHit(h.hit)}>{h.hit.title}</button>
            <small>{h.hit.published} · {h.terms.join(', ')}</small>
            <span className="rs-loose-acts">
              <button type="button" className="notice-link" onClick={() => { onKeep(h.hit); dropNew(h.hit.id, id) }}>{t('Add')}</button>
              <button type="button" className="notice-link" onClick={() => void api.openArxivPage(h.hit.id).catch(() => {})}>arXiv <ExternalIcon /></button>
              <button type="button" className="notice-link" onClick={() => dropNew(h.hit.id, id)}>{t('Not this one')}</button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

const SIDE_FOR: Record<Role, Side> = { Key: 'For', Doubt: 'Gap', Use: 'Method', Idea: 'Gap' }
type Choice = { key: string; role: Role | null; title: string; words: string; make: () => Evidence }
/** Adds marks and Cards of any paper. */
function PickPieces({ onPick, has, sides }: { onPick: (e: Evidence) => void; has: Evidence[]; sides: boolean }) {
  const { overview, cards } = useResearch()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [role, setRole] = useState<Role | null>(null)
  const choices = useMemo(() => {
    if (!open) return []
    const title = new Map(overview.sources.map(s => [s.docId, s.title]))
    const ofCard = (c: PaperCard): Choice[] =>
      ([['Claim', c.text.claim, 'For', 'Key'], ['Doubt', c.text.doubt, 'Gap', 'Doubt'], ['For me', c.text.forMe, 'Method', 'Use']] as const)
        .filter(([, words]) => words.trim())
        .map(([name, words, side, role]) => ({ key: `${c.docId}:${name}`, role, title: c.title, words: `Card · ${name}: ${words}`, make: () => evidenceOfCard(c.docId, c.title, words, side) }))
    const all: Choice[] = [
      ...cards.flatMap(ofCard),
      ...overview.marks.map(m => ({ key: m.id, role: m.role, title: title.get(m.docId) ?? '', words: [m.comment, m.text].filter(Boolean).join(' — '), make: () => evidenceOfMark(m, m.role ? SIDE_FOR[m.role] : 'For') })),
    ]
    const q = query.trim().toLowerCase()
    const used = (c: Choice) => {
      const e = c.make()
      return has.some(h => h.url === e.url && h.quote === e.quote && (h.quote || h.text === e.text))
    }
    return all.filter(c => (!role || c.role === role) && (!q || `${c.words} ${c.title}`.toLowerCase().includes(q)) && !used(c)).slice(0, 40)
  }, [open, query, role, overview, cards, has])
  if (!open) return <button type="button" className="notice-link rs-add" onClick={() => setOpen(true)}>{t('Add from your marks and Cards')}</button>
  return (
    <div className="rs-pick">
      <div className="rs-pick-bar">
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder={t('Filter')} aria-label={t('Filter')} autoFocus onKeyDown={e => e.key === 'Escape' && setOpen(false)} />
        {ROLES.map(r => <button key={r} type="button" className={`rs-pick-role${role === r ? ' on' : ''}`} aria-pressed={role === r} onClick={() => setRole(x => (x === r ? null : r))}>{r}</button>)}
        <button type="button" className="ann-card-icon-btn" onClick={() => setOpen(false)} title={t('Close')} aria-label={t('Close')}><Glyph name="close" size={12} /></button>
      </div>
      <ul>
        {choices.map(c => (
          <li key={c.key}>
            <button type="button" onClick={() => onPick(c.make())}>
              {c.role && <RoleBadge role={c.role} />}
              <span>{c.words}</span>
              <small>{c.title}{sides && c.role ? ` · ${sideLabel(SIDE_FOR[c.role])}` : ''}</small>
            </button>
          </li>
        ))}
        {!choices.length && <li className="card-quiet">{t('No marks with a role or a comment, and no Cards, match')}</li>}
      </ul>
    </div>
  )
}
