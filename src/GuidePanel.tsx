import { Glyph } from './Glyph'
import { useEffect, useRef } from 'react'
import type { Doc, Lang } from './api'
import { GUIDE_KINDS, guides, setGuideMarks, shownPoints, stepGuide, toggleKind, useGuideMarks, useHiddenKinds } from './aids'
import { ChevronDownIcon, RefreshMiniIcon } from './Icons'
import { t, useT } from './i18n'
import { inline, tex } from './render'

/** A note with its `$…$` math drawn. */
export function Note({ text, className }: { text: string; className?: string }) {
  const math: string[] = []
  // What is in backticks is code, dollar signs and all.
  const marked = text.replace(/`[^`\n]*`|\$([^$\n]{1,200})\$/g, (all, m?: string) => (m === undefined ? all : `⟦M${math.push(m) - 1}⟧`))
  return <span className={className} dangerouslySetInnerHTML={{ __html: inline(marked, math) }} />
}

/** A symbol written as bare TeX (`\pi_\theta`) is drawn as math too. */
const Term = ({ text }: { text: string }) =>
  !text.includes('$') && /[\\_^]/.test(text) ? <span className="gd-term" dangerouslySetInnerHTML={{ __html: tex(text, false) }} /> : <Note className="gd-term" text={text} />

/** Waiting for the AI, with what it is doing and a way to stop it. */
export function Making({ text, onStop }: { text: string; onStop: () => void }) {
  return (
    <div className="gd-making" role="status">
      <span className="working-spin" aria-hidden="true" />
      <span>{text}</span>
      <button type="button" className="tr-easy ico" onClick={onStop} title={t('Stop')} aria-label={t('Stop')}><Glyph name="stop" /></button>
    </div>
  )
}

/**
 * Auto Highlight beside the paper: its key sentences by role with the table or figure that backs
 * each, and its symbols and abbreviations. Everything goes to the sentence it comes from.
 */
export function GuidePanel({ doc, lang, onJump }: { doc: Doc; lang: Lang; onJump: (target: string) => void }) {
  useT()
  const { data: guide, loaded, making, error, at } = guides.use(doc.id, lang)
  const marks = useGuideMarks()
  const hidden = useHiddenKinds()
  const list = useRef<HTMLOListElement>(null)
  useEffect(() => {
    if (at !== null) list.current?.children[at]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [at])
  const make = () => void guides.make(doc.id, lang)
  const stop = () => guides.stop(doc.id, lang)

  if (!guide) {
    if (!loaded && !making) return <div className="gd-panel" />
    return (
      <div className="gd-panel">
        {making ? (
          <Making text={t('Reading the paper…')} onStop={stop} />
        ) : (
          <div className="gd-empty">
            <h3>{t('Start with the key sentences of the paper')}</h3>
            <p>{t('The AI reads the whole paper once, then marks its problem, key idea, method, results and limitations right in the text, with the table or figure behind each result and what every symbol means.')}</p>
            {error && <p className="gd-error">{error}</p>}
            <button type="button" className="ui-btn primary" onClick={make}>
              {t('Start Auto Highlight')}
            </button>
          </div>
        )}
      </div>
    )
  }

  const points = shownPoints(guide, hidden)
  const step = (by: 1 | -1) => {
    const to = stepGuide(doc.id, lang, by)
    if (to) onJump(to)
  }
  return (
    <div className="gd-panel">
      {guide.gist && (
        <p className="gd-gist" title={t('In short')}>
          <Note text={guide.gist} />
        </p>
      )}
      <div className="gd-bar">
        <div className="gd-kinds" role="group" aria-label={t('Key sentences')}>
          {GUIDE_KINDS.map(k => ({ ...k, n: guide.points.filter(p => p.kind === k.id).length }))
            .filter(k => k.n)
            .map(k => (
              <button
                key={k.id}
                type="button"
                className={`gd-kind k-${k.id}${hidden.has(k.id) ? ' off' : ''}`}
                aria-pressed={!hidden.has(k.id)}
                title={t(k.label)}
                aria-label={`${t(k.label)} ${k.n}`}
                onClick={() => {
                  guides.patch(doc.id, lang, { at: null })
                  toggleKind(k.id)
                }}
              >
                {k.n}
              </button>
            ))}
        </div>
        <span className="gd-steps">
          <button type="button" className="ann-card-icon-btn gd-up" disabled={!points.length || at === 0} onClick={() => step(-1)} title={t('Previous key sentence')} aria-label={t('Previous key sentence')}>
            <ChevronDownIcon size={13} />
          </button>
          <span className="gd-count">{at === null ? points.length : `${at + 1} / ${points.length}`}</span>
          <button type="button" className="ann-card-icon-btn" disabled={!points.length || at === points.length - 1} onClick={() => step(1)} title={t('Next key sentence')} aria-label={t('Next key sentence')}>
            <ChevronDownIcon size={13} />
          </button>
        </span>
        <button type="button" className={`ann-card-icon-btn${marks ? ' on' : ''}`} aria-pressed={marks} onClick={() => setGuideMarks(!marks)} title={t('Mark in the paper')} aria-label={t('Mark in the paper')}>
          <Glyph name="marker" size={14} />
        </button>
        <button type="button" className="ann-card-icon-btn" disabled={!!making} onClick={make} title={t('Run Auto Highlight again')} aria-label={t('Run Auto Highlight again')}>
          <RefreshMiniIcon size={13} />
        </button>
      </div>
      {making && <Making text={t('Reading the paper…')} onStop={stop} />}
      {error && <p className="gd-error">{error}</p>}
      <ol className="pn-card gd-points" ref={list}>
        {points.map((p, n) => (
          <li key={p.at.key} className={`k-${p.kind}${at === n ? ' on' : ''}`}>
            <div>
              <button
                type="button"
                className="gd-point"
                onClick={() => {
                  guides.patch(doc.id, lang, { at: n })
                  onJump(`sentence:${p.at.key}`)
                }}
              >
                <small>{t(GUIDE_KINDS.find(k => k.id === p.kind)?.label ?? '')}</small>
                <Note text={p.note} />
              </button>
              {p.evidence && (
                <button type="button" className="gd-evidence" onClick={() => onJump(`ref:${p.evidence}`)} title={t('Go to {place}', { place: p.evidence })}>
                  {p.evidence}
                </button>
              )}
            </div>
          </li>
        ))}
      </ol>
      {guide.terms.length > 0 && (
        <section>
          <h3>{t('Symbols and abbreviations')}</h3>
          <dl className="gd-terms">
            {guide.terms.map((x, i) => (
              <div key={i}>
                <dt>
                  <Term text={x.term} />
                </dt>
                <dd>
                  {x.at ? (
                    <button type="button" onClick={() => onJump(`sentence:${x.at!.key}`)} title={t('Go to where it is defined')}>
                      <Note text={x.meaning} />
                    </button>
                  ) : (
                    <Note text={x.meaning} />
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </div>
  )
}
