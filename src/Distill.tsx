import { namedIn, Shown } from './Shown'
import { useEffect, useRef, useState } from 'react'
import { distilled } from './aids'
import type { AidSpot, Distill, Doc, Lang } from './api'
import { change, compare, loadDistill, saveDistill, stopCompare, useDistill } from './distillStore'
import { Glyph } from './Glyph'
import { Making, Note } from './GuidePanel'
import { t, useT } from './i18n'
import { LiveMarkdown } from './LiveMarkdown'
import { newHistory, type LivePage } from './liveEditor'
import { insertBlock } from './markdownLines'
import { openNoteTarget } from './noteTarget'

const KINDS: Record<Distill['comments'][number]['kind'], string> = { wrong: 'Look again', missing: 'Missing', yours: 'Only you saw this' }

/** Where something is said, to go and read it. */
function Places({ at, place, evidence = '', onJump }: { at: AidSpot | null; place: string; evidence?: string; onJump: (target: string) => void }) {
  return (
    <>
      {at && (
        <button type="button" className="dst-place" onClick={() => onJump(`sentence:${at.key}`)} title={at.text}>
          {place || t('In the paper')}
        </button>
      )}
      {evidence && (
        <button type="button" className="dst-place" onClick={() => onJump(`ref:${evidence}`)} title={t('Go to {place}', { place: evidence })}>
          {evidence}
        </button>
      )}
    </>
  )
}

/**
 * Distill: the reader writes what of the paper is to last, in their own words. The AI has written its own and it stays hidden,
 * until the reader asks for it to be held against theirs.
 */
export function DistillPanel({ doc, lang, onJump }: { doc: Doc; lang: Lang; onJump: (target: string) => void }) {
  useT()
  const { distill, loaded, dirty, failed, comparing, error } = useDistill(doc.id)
  const ai = distilled.use(doc.id, lang)
  const page = useRef<LivePage | null>(null)
  const caret = useRef<number | undefined>(undefined)
  const [history] = useState(newHistory)
  const [showHints, setShowHints] = useState(false)
  useEffect(() => {
    void loadDistill(doc.id)
    return () => void saveDistill(doc.id)
  }, [doc.id])
  useEffect(() => {
    if (!ai.loaded) void distilled.load(doc.id, lang)
  }, [doc.id, lang, ai.loaded])
  // It was written in another window, or read from the disk after the page was there.
  useEffect(() => {
    if (loaded) page.current?.adopt(distill.text)
  }, [loaded, distill.text])
  // A note like the others: while it is open, what is picked in the paper goes into it.
  const text = useRef('')
  text.current = distill.text
  useEffect(() => {
    if (!loaded) return
    return openNoteTarget({
      insert: block => {
        if (page.current) page.current.insert(block)
        else change(doc.id, { text: insertBlock(text.current, text.current.length, block).text, updatedAt: Date.now() })
        return true
      },
    })
  }, [loaded, doc.id])
  if (!loaded) return <section className="dst">{error && <p className="ann-error" role="alert">{error}</p>}</section>

  const written = !!distill.text.trim()
  const compared = !!distill.compared
  const hints = ai.data?.hints ?? []
  const shownHints = hints.slice(0, distill.hints)
  const make = () => {
    // Other hints come with it.
    if (distill.hints) change(doc.id, { hints: 0 })
    void distilled.make(doc.id, lang)
  }
  const problem = error ?? ai.error
  return (
    <section className="dst" aria-label="Distill">
      {ai.making ? (
        <Making text={t('The AI is writing its own version…')} onStop={() => (comparing ? stopCompare(doc.id, lang) : distilled.stop(doc.id, lang))} />
      ) : ai.data ? (
        !compared && (
          <div className="dst-ai">
            <Glyph name="lock" size={14} />
            <span>{t('The AI version is ready and hidden')}</span>
            <button type="button" className="ann-card-icon-btn" onClick={make} disabled={!!comparing} title={t('Write it again')} aria-label={t('Write it again')}><Glyph name="refresh" size={13} /></button>
          </div>
        )
      ) : (
        ai.loaded && (
          <button type="button" className="dst-ai start" onClick={make}>
            <Glyph name="spark" size={14} />
            <span>{t('Have the AI write its own version first')}</span>
          </button>
        )
      )}
      {problem && <p className="ann-error" role="alert">{problem}</p>}
      <div className="dst-scroll">
        <div className="dst-page" onClick={e => e.target === e.currentTarget && page.current?.place(distill.text.length)}>
          <LiveMarkdown
            key={doc.id}
            value={distill.text}
            caret={caret}
            history={history}
            page={page}
            placeholder={t('What you understood, in your own words, so that you never have to open this paper again')}
            onChange={text => change(doc.id, { text, updatedAt: Date.now() })}
            onSubmit={() => void saveDistill(doc.id)}
          />
        </div>

        {showHints && shownHints.length > 0 && (
          <ol className="dst-hints">
            {shownHints.map((h, n) => (
              <li key={n}>
                <Note text={h.text} /> <Places at={h.at} place={h.place} onJump={onJump} />
              </li>
            ))}
          </ol>
        )}

        {compared && (
          <div className="dst-comments">
            {!distill.comments.length && !comparing && <p className="dst-none">{t('Nothing to correct or add.')}</p>}
            {distill.comments.map((c, n) => (
              <article key={n} className={`dst-comment ${c.kind}${c.done ? ' done' : ''}`}>
                <header>
                  <b>{t(KINDS[c.kind])}</b>
                  <Places at={c.at} place={c.place} evidence={c.evidence} onJump={onJump} />
                  <button
                    type="button"
                    className={`ann-card-icon-btn${c.done ? ' on' : ''}`}
                    aria-pressed={c.done}
                    onClick={() => change(doc.id, { comments: distill.comments.map((x, i) => (i === n ? { ...x, done: !x.done } : x)) })}
                    title={t('Done')}
                    aria-label={t('Done')}
                  >
                    <Glyph name="check" size={13} />
                  </button>
                </header>
                {!c.done && c.quote && <blockquote>{c.quote}</blockquote>}
                {!c.done && <p><Note text={c.text} /></p>}
                {!c.done && <Shown doc={doc} labels={namedIn(`${c.evidence} ${c.place}`, 1)} onJump={onJump} />}
              </article>
            ))}
            {ai.data && (
              <details className="dst-other">
                <summary>{t('The AI version')}</summary>
                {ai.data.gist && <p className="dst-gist"><Note text={ai.data.gist} /></p>}
                {ai.data.parts.map((p, i) => (
                  <section key={i}>
                    <h3>{p.title}</h3>
                    <ul>
                      {p.lines.map((l, n) => (
                        <li key={n}>
                          <Note text={l.text} /> <Places at={l.at} place={l.place} evidence={l.evidence} onJump={onJump} />
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
                <button type="button" className="tr-easy" onClick={make} disabled={!!ai.making}>{t('Write it again')}</button>
              </details>
            )}
          </div>
        )}
      </div>
      <footer className="dst-foot">
        {hints.length > 0 && (
          <button
            type="button"
            className={`tr-easy${showHints && shownHints.length ? ' on' : ''}`}
            onClick={() => {
              // The first click brings back those already seen; after that, one more each time.
              if (!showHints && distill.hints) return setShowHints(true)
              if (distill.hints >= hints.length) return setShowHints(false)
              setShowHints(true)
              change(doc.id, { hints: distill.hints + 1 })
            }}
          >
            <Glyph name="bulb" size={14} /> {t('Hint')} {distill.hints}/{hints.length}
          </button>
        )}
        <span className="dst-state" role="status">{failed ? t('Not saved') : dirty ? t('Saving…') : written ? t('Saved') : ''}</span>
        {comparing && !ai.making ? (
          <button type="button" className="ui-btn" onClick={() => stopCompare(doc.id, lang)}><Glyph name="stop" busy /> {t('Stop')}</button>
        ) : (
          <button type="button" className="ui-btn primary" disabled={!written || !!comparing || distill.text === distill.compared} onClick={() => void compare(doc.id, lang)}>
            {compared ? t('Compare again') : t('Compare with the AI')}
          </button>
        )}
      </footer>
    </section>
  )
}
