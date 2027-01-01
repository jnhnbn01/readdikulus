import { t } from './i18n'
import { fitsWhich, useNewPapers } from './newPapers'
import { openResearch } from './researchStore'

/** Says which open Question or Idea a listed paper fits. */
export function FitsBadge({ title, summary }: { title: string; summary: string }) {
  useNewPapers()
  const list = fitsWhich(title, summary).slice(0, 2)
  if (!list.length) return null
  return (
    <span className="fits">
      {list.map(({ entry, terms }) => (
        <button key={entry.id} type="button" className="fits-badge" onClick={() => openResearch(entry.id)} title={t('Has: {terms}', { terms: terms.join(', ') })}>
          <b>{entry.item.kind === 'question' ? 'Question' : 'Idea'}</b>
          {entry.item.title}
        </button>
      ))}
    </span>
  )
}
