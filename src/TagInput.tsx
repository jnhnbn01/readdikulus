import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { CloseIcon } from './Icons'
import { t, useT } from './i18n'

let known: string[] = []
const listeners = new Set<() => void>()
/** The tags already in use, in the order `TagInput` suggests them. */
export function setKnownTags(tags: string[]) {
  if (tags.length === known.length && tags.every((x, i) => x === known[i])) return
  known = tags
  listeners.forEach(f => f())
}
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}
const SHOWN = 80

/** `lists` merged by how often each tag occurs, ignoring case. */
export function rankTags(lists: Iterable<string[]>): string[] {
  const count = new Map<string, { tag: string; n: number }>()
  for (const list of lists) {
    for (const raw of list) {
      const tag = raw.trim()
      if (!tag) continue
      const entry = count.get(tag.toLowerCase())
      if (entry) entry.n++
      else count.set(tag.toLowerCase(), { tag, n: 1 })
    }
  }
  return [...count.values()].sort((a, b) => b.n - a.n || a.tag.localeCompare(b.tag)).map(x => x.tag)
}

/** `tags` and then the new ones of `more` (a list, or typed with commas between), each once. */
export function withTags(tags: string[], more: string[] | string): string[] {
  const out = [...tags]
  const seen = new Set(tags.map(x => x.toLowerCase()))
  for (const raw of typeof more === 'string' ? more.split(',') : more) {
    const tag = raw.trim()
    if (!tag || seen.has(tag.toLowerCase())) continue
    seen.add(tag.toLowerCase())
    out.push(tag)
  }
  return out
}

/** Tags as chips. While it is being used, the tags already in use are listed below to pick from. */
export function TagInput({ id, autoFocus, value, onChange }: { id?: string; autoFocus?: boolean; value: string[]; onChange: (tags: string[]) => void }) {
  useT()
  const all = useSyncExternalStore(subscribe, () => known)
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState(-1)
  const field = useRef<HTMLInputElement>(null)
  // A tag still being typed when the field goes away (its popup closed) counts too.
  const now = useRef({ text, value, onChange })
  now.current = { text, value, onChange }
  useEffect(
    () => () => {
      const { text, value, onChange } = now.current
      const next = withTags(value, text)
      if (next.length !== value.length) onChange(next)
    },
    []
  )
  const query = text.trim().toLowerCase()
  const options = useMemo(() => {
    if (!open) return []
    const taken = new Set(value.map(x => x.toLowerCase()))
    const free = all.filter(x => !taken.has(x.toLowerCase()) && x.toLowerCase().includes(query))
    // Ones that start with what is typed come first; the rest keep their order.
    return (query ? [...free.filter(x => x.toLowerCase().startsWith(query)), ...free.filter(x => !x.toLowerCase().startsWith(query))] : free).slice(0, SHOWN)
  }, [all, open, query, value])
  const add = (raw: string) => {
    const next = withTags(value, raw)
    if (next.length !== value.length) onChange(next)
    setText('')
    setAt(-1)
  }
  return (
    <div className="tag-input">
      <div className="ze-tags-box" onClick={() => field.current?.focus()}>
        {value.map(tag => (
          <span key={tag} className="ze-tag-chip" title={tag}>
            <span>{tag}</span>
            <button type="button" onClick={() => onChange(value.filter(x => x !== tag))} aria-label={t('Remove')}>
              <CloseIcon size={12} />
            </button>
          </span>
        ))}
        <input
          ref={field}
          id={id}
          autoFocus={autoFocus}
          value={text}
          onChange={e => {
            setText(e.target.value)
            setAt(-1)
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            setOpen(false)
            if (text.trim()) add(text)
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault()
              add(options[at] ?? text)
            } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && options.length) {
              e.preventDefault()
              setAt(i => (e.key === 'ArrowDown' ? (i + 1) % options.length : i <= 0 ? options.length - 1 : i - 1))
            } else if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1))
          }}
          placeholder={value.length ? '' : t('Add tag and press Enter…')}
          aria-label={t('Tags')}
          spellCheck={false}
        />
      </div>
      {options.length > 0 && (
        // Pressing one must not take the focus, which would close the list first.
        <div className="tag-options" role="listbox" aria-label={t('Tags')} onMouseDown={e => e.preventDefault()}>
          {options.map((tag, i) => (
            <button
              key={tag}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={i === at}
              className={i === at ? 'on' : ''}
              ref={i === at ? el => el?.scrollIntoView({ block: 'nearest' }) : undefined}
              onClick={() => add(tag)}
            >
              {tag}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
