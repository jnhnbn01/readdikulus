import { useEffect, useRef } from 'react'
import { api } from './api'
import { LivePage, type EditHistory } from './liveEditor'

const openLink = (url: string) => void api.openExternalUrl(url).catch(() => {})

/** Markdown written where it is read: it stays rendered, and only what the text cursor touches shows its marks. */
export function LiveMarkdown({ value, onChange, onSubmit, caret, placeholder, history, page: held }: {
  /** The text to start with; from then on the editor holds it and tells `onChange`. */
  value: string
  onChange: (text: string) => void
  /** ⌘Enter or ⌘S. */
  onSubmit: () => void
  /** Where the text cursor is put at the start, if anywhere; told where it was at the end. */
  caret: { current?: number }
  placeholder: string
  history: EditHistory
  /** Holds the editor while it is there. */
  page: { current: LivePage | null }
}) {
  const box = useRef<HTMLDivElement>(null)
  const told = useRef({ onChange, onSubmit })
  told.current = { onChange, onSubmit }
  useEffect(() => {
    const page = new LivePage(box.current!, value, {
      onChange: text => told.current.onChange(text),
      onSubmit: () => told.current.onSubmit(),
      onLink: openLink,
      history,
    })
    held.current = page
    if (caret.current !== undefined) page.place(caret.current)
    return () => {
      caret.current = page.caret
      page.destroy()
      if (held.current === page) held.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return <div className="rich-md live-md" ref={box} contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label={placeholder} data-placeholder={placeholder} spellCheck={false} />
}
