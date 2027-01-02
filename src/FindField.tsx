import { t } from './i18n'
import { shortcut } from './platform'

const Line = ({ d, size = 14 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
    <path d={d} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

/** The bar of ⌘F, over the text and over the PDF. `none`: there is nothing to go to. */
export function FindField({ input, query, setQuery, count, none, step, onClose, className = '' }: {
  input: React.Ref<HTMLInputElement>
  query: string
  setQuery: (query: string) => void
  count: string
  none: boolean
  step: (by: 1 | -1) => void
  onClose: () => void
  className?: string
}) {
  return (
    <div className={`find-dock${className}`}>
      <div className="find" role="search">
        <input
          ref={input}
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            // WebKit sends the key that ends an IME composition with keyCode 229 and isComposing already false.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter') {
              e.preventDefault()
              step(e.shiftKey ? -1 : 1)
            } else if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              onClose()
            }
          }}
          placeholder={t('Find in paper')}
          aria-label={t('Find in paper')}
          spellCheck={false}
        />
        <span className="count" aria-live="polite">{count}</span>
        <button onClick={() => step(-1)} disabled={none} title={t('Previous match ({key})', { key: shortcut('G', true) })} aria-label={t('Previous match')}><Line d="M4 10l4-4 4 4" /></button>
        <button onClick={() => step(1)} disabled={none} title={t('Next match ({key})', { key: shortcut('G') })} aria-label={t('Next match')}><Line d="M4 6l4 4 4-4" /></button>
        <button onClick={onClose} title={t('Close (Esc)')} aria-label={t('Close find')}><Line d="M4 4l8 8M12 4l-8 8" size={12} /></button>
      </div>
    </div>
  )
}
