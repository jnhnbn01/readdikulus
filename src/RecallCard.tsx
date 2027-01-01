import { useEffect, useState } from 'react'
import { t, useT } from './i18n'
import { dueCard, nextRecall, type Recall } from './research'
import { loadResearch, openPlace, useResearch } from './researchStore'

// One Card a day, so that what was read is thought of again before it is gone.
type Kept = { /** The day the last one was answered or put off. */ day: string; seen: Record<string, Recall> }
const KEY = 'readdikulus.recall.v1'
const today = () => new Date().toDateString()
const read = (): Kept => {
  try {
    const k = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Kept | null
    if (k && typeof k.seen === 'object' && k.seen) return k
  } catch {
    /* Starts anew. */
  }
  return { day: '', seen: {} }
}

export function RecallCard() {
  useT()
  const { cards } = useResearch()
  const [kept, setKept] = useState(read)
  const [shown, setShown] = useState(false)
  useEffect(() => loadResearch(), [])
  const card = kept.day === today() ? null : dueCard(cards, kept.seen, Date.now())
  if (!card) return null
  const save = (next: Kept) => {
    setKept(next)
    try {
      localStorage.setItem(KEY, JSON.stringify(next))
    } catch {
      /* ignore */
    }
  }
  const answer = (knew: boolean) => save({ day: today(), seen: { ...kept.seen, [card.docId]: nextRecall(kept.seen[card.docId], knew, Date.now()) } })
  return (
    <section className="recall" aria-label={t('A Card to recall')}>
      <div className="recall-head">
        <small>{t('A Card to recall')}</small>
        <button type="button" className="returns-paper" onClick={() => openPlace({ docId: card.docId, title: card.title })}>{card.title}</button>
      </div>
      {shown ? (
        <>
          <dl>
            {([['Claim', card.text.claim], ['Doubt', card.text.doubt], ['For me', card.text.forMe]] as const).map(([name, text]) => text && (
              <div key={name}><dt>{name}</dt><dd>{text}</dd></div>
            ))}
          </dl>
          <div className="recall-acts">
            <button type="button" className="ui-btn" onClick={() => answer(false)}>{t('I had forgotten')}</button>
            <button type="button" className="ui-btn primary" onClick={() => answer(true)}>{t('I remembered')}</button>
          </div>
        </>
      ) : (
        <div className="recall-acts">
          <span>{t('What did it show, and what did you doubt?')}</span>
          <button type="button" className="ui-btn" onClick={() => setShown(true)}>{t('Show')}</button>
          <button type="button" className="notice-link" onClick={() => save({ ...kept, day: today() })}>{t('Not today')}</button>
        </div>
      )}
    </section>
  )
}
