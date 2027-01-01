import { FirstPage } from './FirstPage'
import { Glyph } from './Glyph'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, errorText, type CompareRequestPaper, type Lang } from './api'
import { newRequest, StopIcon } from './Assistant'
import { copyToClipboard } from './citations'
import { t, useT } from './i18n'
import { SendIcon } from './PromptHarness'
import { RichMarkdown } from './RichMarkdown'

type Msg = { role: 'user' | 'assistant' | 'error'; text: string }

/** Multi-paper AI comparison survey dialog for 2–6 selected library papers. */
export function CompareDialog({
  papers,
  lang,
  onClose,
}: {
  papers: CompareRequestPaper[]
  lang: Lang
  onClose: () => void
}) {
  useT()
  const [messages, setMessages] = useState<Msg[]>([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  /** The question being answered, so it can be stopped; null once it was. */
  const request = useRef<string | null>(null)
  const stop = useCallback(() => {
    if (request.current) void api.askStop(request.current).catch(() => {})
    request.current = null
    setStreaming(false)
    // Nothing was written yet: no empty answer stays behind.
    setMessages(prev => (prev.at(-1)?.role === 'assistant' && !prev.at(-1)!.text ? prev.slice(0, -1) : prev))
  }, [])
  useEffect(() => () => void (request.current && api.askStop(request.current).catch(() => {})), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight })
  }, [messages])

  const send = async (q: string) => {
    const clean = q.trim()
    if (!clean || streaming) return
    const history = messages
      .filter((m): m is { role: 'user' | 'assistant'; text: string } => m.role !== 'error')
      .map(m => ({ role: m.role, text: m.text }))
    setMessages(prev => [...prev, { role: 'user', text: clean }, { role: 'assistant', text: '' }])
    setInput('')
    setStreaming(true)
    const req = newRequest()
    request.current = req
    try {
      const res = await api.comparePapers(papers, clean, history, lang, delta => {
        if (request.current !== req) return
        setMessages(prev => {
          const next = [...prev]
          const last = next[next.length - 1]
          if (last && last.role === 'assistant') {
            next[next.length - 1] = { role: 'assistant', text: last.text + delta }
          }
          return next
        })
      }, req)
      if (request.current !== req) return
      setMessages(prev => {
        const next = [...prev]
        const last = next[next.length - 1]
        if (last && last.role === 'assistant') {
          next[next.length - 1] = { role: 'assistant', text: res.reply }
        }
        return next
      })
    } catch (e) {
      if (request.current !== req) return
      setMessages(prev => {
        const next = prev.filter((_, i) => i !== prev.length - 1 || prev[i]!.text.length > 0)
        return [...next, { role: 'error', text: errorText(e) }]
      })
    } finally {
      if (request.current === req) {
        request.current = null
        setStreaming(false)
      }
    }
  }

  const presets = [
    t('Compare methodology, datasets, key results, and limitations'),
    t('How do these papers relate and differ in core ideas?'),
    t('Synthesize key takeaways based on my highlights and notes'),
  ]

  const exportAllMarkdown = async () => {
    const md = [
      `# Multi-Paper Comparison (${papers.length} papers)`,
      '',
      ...papers.map((p, i) => `${i + 1}. **${p.title}**${p.year ? ` (${p.year})` : ''}`),
      '',
      ...messages
        .filter(m => m.role !== 'error')
        .map(m => (m.role === 'user' ? `## Q: ${m.text}\n` : `${m.text}\n`)),
    ].join('\n')
    await api.saveTextFile('paper-comparison.md', md, 'md')
  }

  return (
    <div className="modal-back" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="modal compare-dialog" role="dialog" aria-modal="true" aria-labelledby="compare-title">
        <div className="modal-head">
          <h2 id="compare-title">{t('Compare {n} papers with AI', { n: papers.length })}</h2>
          <div className="compare-head-tools">
            {messages.some(m => m.role === 'assistant' && m.text) && (
              <button type="button" className="link ico" onClick={() => void exportAllMarkdown()} title={t('Save .md')} aria-label={t('Save .md')}><Glyph name="download" /></button>
            )}
            <button className="modal-close" onClick={onClose} aria-label={t('Close')}>
              <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </div>
        <div className="compare-chips">
          {papers.map((p, i) => (
            <span key={p.id} className="compare-chip" title={p.title}>
              <b>{i + 1}</b>
              <FirstPage docId={p.id} />
              <span>{p.title}</span>
              {p.year && <small>{p.year}</small>}
            </span>
          ))}
        </div>

        <div className="compare-body" ref={scrollRef}>
          {messages.length === 0 ? (
            <div className="compare-presets">
              {presets.map(p => (
                <button key={p} type="button" className="compare-preset-btn" onClick={() => void send(p)}>
                  {p}
                </button>
              ))}
            </div>
          ) : (
            messages.map((m, i) => (
              <div key={i} className={`compare-msg ${m.role}`}>
                <div className="compare-bubble">
                  {m.role === 'assistant' ? (
                    m.text ? <RichMarkdown text={m.text} /> : streaming ? <span className="typing">{t('Reading the papers')}<span className="dots" /></span> : ''
                  ) : (
                    m.text
                  )}
                </div>
                {m.role === 'assistant' && m.text && !streaming && (
                  <button
                    type="button"
                    className="link compare-copy ico"
                    onClick={() => {
                      void copyToClipboard(m.text)
                      setCopiedIdx(i)
                      window.setTimeout(() => setCopiedIdx(c => (c === i ? null : c)), 1200)
                    }} title={copiedIdx === i ? t('Copied') : t('Copy')} aria-label={copiedIdx === i ? t('Copied') : t('Copy')}><Glyph name={copiedIdx === i ? 'check' : 'copy'} /></button>
                )}
              </div>
            ))
          )}
        </div>

        <form
          className="compare-form asst-input"
          onSubmit={e => {
            e.preventDefault()
            void send(input)
          }}
        >
          <textarea
            rows={1}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void send(input)
              }
            }}
            placeholder={t('Ask a comparison question across these papers…')}
            disabled={streaming}
          />
          {streaming ? (
            <button key="stop" type="button" onClick={stop} aria-label={t('Stop')} title={t('Stop')}>
              <StopIcon />
            </button>
          ) : (
            <button key="send" type="submit" disabled={!input.trim()} aria-label={t('Send')} title={t('Send')}>
              <SendIcon />
            </button>
          )}
        </form>
      </div>
    </div>
  )
}
