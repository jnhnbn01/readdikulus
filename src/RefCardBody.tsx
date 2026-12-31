import type { RefCard } from './api'
import { t } from './i18n'

/** What is known of a cited paper; the entry as it is printed until then, or when nothing is. */
export function RefCardBody({ card, text, saved = false }: { card: RefCard | null | undefined; text: string; saved?: boolean }) {
  if (!card) return <div className="hp-text">{text}</div>
  const where = [card.venue, card.year, card.citedBy > 0 ? t('Cited by {n}', { n: card.citedBy.toLocaleString() }) : ''].filter(Boolean).join(' · ')
  return (
    <div className="hp-card">
      <h4>{card.title}</h4>
      {card.authors.length > 0 && <p>{card.authors.length > 4 ? t('{names} and {n} more', { names: card.authors.slice(0, 3).join(', '), n: card.authors.length - 3 }) : card.authors.join(', ')}</p>}
      <p className="hp-where">
        {where}
        {saved && <span className="hp-saved">{t('In Zotero')}</span>}
      </p>
      {card.summary && <div className="hp-abstract">{card.summary}</div>}
    </div>
  )
}
